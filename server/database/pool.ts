import { Pool, types, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { parsePgDateOidValue } from '../utils/postgresDate';

// Preserve PostgreSQL DATE (OID 1082) strictly as YYYY-MM-DD calendar strings without UTC conversion.
// TIMESTAMPTZ (OID 1184) remains completely separate.
const PG_DATE_OID = 1082;
types.setTypeParser(PG_DATE_OID, parsePgDateOidValue);

export interface Queryable {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
}

export interface DatabaseClientLike extends Queryable {
  release(destroyOrErr?: boolean | Error): void;
}

export interface DatabaseConnection extends Queryable {
  isConfigured(): boolean;
  connectClient(): Promise<DatabaseClientLike>;
  ping(): Promise<{ ok: true } | { ok: false; reason: 'unconfigured' | 'unreachable' | 'error' }>;
  close(): Promise<void>;
}

export type DatabaseErrorCategory =
  | 'DATABASE_UNCONFIGURED'
  | 'CONNECTION_REFUSED'
  | 'AUTH_FAILED'
  | 'TIMEOUT'
  | 'CONSTRAINT_VIOLATION'
  | 'QUERY_FAILED';

export class DatabaseConnectionError extends Error {
  readonly category: DatabaseErrorCategory;
  readonly pgCode?: string;

  constructor(category: DatabaseErrorCategory, message: string, pgCode?: string) {
    super(message);
    this.name = 'DatabaseConnectionError';
    this.category = category;
    this.pgCode = pgCode;
  }
}

export function classifyDatabaseError(err: unknown): DatabaseConnectionError {
  if (err instanceof DatabaseConnectionError) {
    return err;
  }
  const obj = err as { code?: unknown; message?: unknown } | null;
  const code = typeof obj?.code === 'string' ? obj.code : undefined;
  const msg = typeof obj?.message === 'string' ? obj.message.toLowerCase() : '';

  if (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EHOSTUNREACH' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    msg.includes('econnrefused') ||
    msg.includes('econnreset') ||
    msg.includes('epipe') ||
    msg.includes('broken pipe') ||
    msg.includes('connection terminated')
  ) {
    return new DatabaseConnectionError(
      'CONNECTION_REFUSED',
      'Unable to reach PostgreSQL server.',
      code
    );
  }
  if (code === '28P01' || code === '28000' || msg.includes('password authentication')) {
    return new DatabaseConnectionError(
      'AUTH_FAILED',
      'PostgreSQL authentication failed.',
      code
    );
  }
  if (code === 'ETIMEDOUT' || msg.includes('timeout')) {
    return new DatabaseConnectionError(
      'TIMEOUT',
      'PostgreSQL connection or query timed out.',
      code
    );
  }
  if (code && /^(22|23)/.test(code)) {
    return new DatabaseConnectionError(
      'CONSTRAINT_VIOLATION',
      'PostgreSQL rejected record due to data or integrity constraint.',
      code
    );
  }

  return new DatabaseConnectionError(
    'QUERY_FAILED',
    'PostgreSQL operation failed.',
    code
  );
}

const UNCERTAIN_COMMIT_CODES = new Set([
  'EPIPE',
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETUNREACH',
  'EAI_AGAIN',
  'ERR_SOCKET_CLOSED',
  '08007', // PostgreSQL: transaction_resolution_unknown
  '40003', // PostgreSQL: statement_completion_unknown
  '57P01', // PostgreSQL: admin_shutdown
  '57P02', // PostgreSQL: crash_shutdown
  '57P03', // PostgreSQL: cannot_connect_now
]);

const CONFIRMED_ABORT_EXACT_CODES = new Set([
  '40000', // transaction_rollback
  '40001', // serialization_failure
  '40002', // transaction_integrity_constraint_violation
  '40P01', // deadlock_detected
]);

const CONFIRMED_ABORT_CLASS_REGEX = /^(22|23|25|42|44|P0)[0-9A-Z]{3}$/;

/**
 * Conservative COMMIT failure classification (FT-049):
 * Returns `true` (uncertain outcome) for EPIPE, ECONNRESET, ETIMEDOUT, SQLSTATE 08007,
 * SQLSTATE 40003, all class-08 connection exceptions, unknown/missing error codes, or
 * transport failures. Returns `false` ONLY for known deterministic PostgreSQL abort
 * SQLSTATE codes such as 40001 and 23505.
 */
export function isUncertainCommitError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return true;
  }

  const obj = err as { code?: unknown; pgCode?: unknown };
  const rawCode =
    typeof obj.pgCode === 'string'
      ? obj.pgCode.trim().toUpperCase()
      : typeof obj.code === 'string'
        ? obj.code.trim().toUpperCase()
        : undefined;

  if (!rawCode) {
    return true;
  }

  if (UNCERTAIN_COMMIT_CODES.has(rawCode) || rawCode.startsWith('08')) {
    return true;
  }

  if (
    CONFIRMED_ABORT_EXACT_CODES.has(rawCode) ||
    CONFIRMED_ABORT_CLASS_REGEX.test(rawCode)
  ) {
    return false;
  }

  return true;
}

export function extractCommandTag(res: QueryResult | undefined | null): string {
  return res && typeof res.command === 'string' ? res.command.trim().toUpperCase() : '';
}

/**
 * FT-079 / G3-D.2: Verify PostgreSQL explicitly acknowledged BEGIN with command tag "BEGIN".
 */
export function verifyBeginAcknowledgment(
  res: QueryResult | undefined | null
): { ok: true } | { ok: false; tag: string; isRollbackTag: boolean } {
  const tag = extractCommandTag(res);
  if (tag === 'BEGIN') {
    return { ok: true };
  }
  return {
    ok: false,
    tag,
    isRollbackTag: tag === 'ROLLBACK',
  };
}

/**
 * FT-074 / G3-D.2: Classify PostgreSQL COMMIT response command tag conservatively.
 * Only "COMMIT" confirms persistence; "ROLLBACK" confirms abort; anything else is uncertain.
 */
export function classifyCommitAcknowledgment(
  res: QueryResult | undefined | null
):
  | { status: 'confirmed_commit' }
  | { status: 'confirmed_rollback' }
  | { status: 'uncertain'; tag: string } {
  const tag = extractCommandTag(res);
  if (tag === 'COMMIT') {
    return { status: 'confirmed_commit' };
  }
  if (tag === 'ROLLBACK') {
    return { status: 'confirmed_rollback' };
  }
  return { status: 'uncertain', tag };
}

/**
 * FT-080: Execute ROLLBACK and verify PostgreSQL explicitly returned command tag "ROLLBACK".
 * Missing, empty, or mismatched tags are treated as failed rollbacks.
 */
export async function executeVerifiedRollback(
  client: Queryable
): Promise<{ rolledBack: true } | { rolledBack: false; errorMessage: string }> {
  try {
    const res = await client.query('ROLLBACK');
    const tag = extractCommandTag(res);
    if (tag !== 'ROLLBACK') {
      return {
        rolledBack: false,
        errorMessage: `ROLLBACK returned unconfirmed or malformed command tag ("${tag || '(missing)'}").`,
      };
    }
    return { rolledBack: true };
  } catch (rbErr) {
    return {
      rolledBack: false,
      errorMessage: rbErr instanceof Error ? rbErr.message : 'Secondary ROLLBACK failed.',
    };
  }
}

export function createDatabasePool(databaseUrl: string | null): DatabaseConnection {
  if (!databaseUrl) {
    return {
      isConfigured: () => false,
      query: async () => {
        throw new DatabaseConnectionError(
          'DATABASE_UNCONFIGURED',
          'DATABASE_URL is not configured.'
        );
      },
      connectClient: async () => {
        throw new DatabaseConnectionError(
          'DATABASE_UNCONFIGURED',
          'DATABASE_URL is not configured.'
        );
      },
      ping: async () => ({ ok: false, reason: 'unconfigured' }),
      close: async () => undefined,
    };
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 10000,
  });

  pool.on('error', () => {
    // Prevent unhandled idle-client error events from crashing the process;
    // subsequent operations will report explicit sanitized readiness/connection failures.
  });

  return {
    isConfigured: () => true,
    query: async <T extends QueryResultRow = QueryResultRow>(
      text: string,
      params?: unknown[]
    ): Promise<QueryResult<T>> => {
      try {
        return await pool.query<T>(text, params);
      } catch (err) {
        throw classifyDatabaseError(err);
      }
    },
    connectClient: async (): Promise<DatabaseClientLike> => {
      let client: PoolClient;
      try {
        client = await pool.connect();
      } catch (err) {
        throw classifyDatabaseError(err);
      }
      return {
        query: async <T extends QueryResultRow = QueryResultRow>(
          text: string,
          params?: unknown[]
        ): Promise<QueryResult<T>> => {
          try {
            return await client.query<T>(text, params);
          } catch (err) {
            throw classifyDatabaseError(err);
          }
        },
        release: (destroyOrErr?: boolean | Error) => {
          client.release(destroyOrErr);
        },
      };
    },
    ping: async () => {
      try {
        await pool.query('SELECT 1 AS ok');
        return { ok: true };
      } catch (err) {
        const classified = classifyDatabaseError(err);
        return {
          ok: false,
          reason: classified.category === 'CONNECTION_REFUSED' || classified.category === 'TIMEOUT'
            ? 'unreachable'
            : 'error',
        };
      }
    },
    close: async () => {
      await pool.end();
    },
  };
}
