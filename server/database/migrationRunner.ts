import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyCommitAcknowledgment,
  classifyDatabaseError,
  executeVerifiedRollback,
  isUncertainCommitError,
  verifyBeginAcknowledgment,
  type DatabaseConnection,
  type Queryable,
} from './pool';

export const MIGRATION_ADVISORY_LOCK_NS = 706169;
export const MIGRATION_ADVISORY_LOCK_ID = 1001;

export interface MigrationDefinition {
  version: string;
  name: string;
  filename: string;
  sql: string;
  checksum: string;
}

export interface MigrationRunResult {
  ok: true;
  outcomeStatus: 'confirmed_success';
  appliedVersions: string[];
  alreadyAppliedVersions: string[];
  totalAvailable: number;
}

export interface MigrationStatus {
  upToDate: boolean;
  totalAvailable: number;
  appliedVersions: string[];
  pendingVersions: string[];
  checksumMismatches: string[];
  unsupportedAppliedVersions: string[];
  invalidHistory: boolean;
}

export type MigrationErrorCode =
  | 'DATABASE_UNAVAILABLE'
  | 'INVALID_MIGRATIONS_DIR'
  | 'DUPLICATE_MIGRATION_VERSION'
  | 'UNSUPPORTED_DATABASE_VERSION'
  | 'MIGRATION_CHECKSUM_MISMATCH'
  | 'INVALID_MIGRATION_HISTORY'
  | 'ADVISORY_LOCK_FAILED'
  | 'ADVISORY_UNLOCK_FAILED'
  | 'MIGRATION_EXECUTION_FAILED'
  | 'MIGRATION_COMMIT_UNCERTAIN';

export type MigrationOutcomeStatus = 'confirmed_failure' | 'uncertain_commit_outcome';

export interface MigrationErrorOptions {
  version?: string;
  outcomeStatus?: MigrationOutcomeStatus;
  rolledBack?: boolean;
  rollbackError?: string;
  reconciliationRequired?: boolean;
  canAutoRetry?: boolean;
  originalError?: unknown;
}

export class MigrationError extends Error {
  readonly code: MigrationErrorCode;
  readonly version?: string;
  readonly outcomeStatus: MigrationOutcomeStatus;
  readonly rolledBack: boolean;
  readonly rollbackError?: string;
  readonly reconciliationRequired: boolean;
  readonly canAutoRetry: boolean;
  readonly originalError?: unknown;

  constructor(
    code: MigrationErrorCode,
    message: string,
    versionOrOptions?: string | MigrationErrorOptions
  ) {
    const opts: MigrationErrorOptions =
      typeof versionOrOptions === 'string'
        ? { version: versionOrOptions }
        : versionOrOptions ?? {};

    super(message, opts.originalError !== undefined ? { cause: opts.originalError } : undefined);
    this.name = 'MigrationError';
    this.code = code;

    this.version = opts.version;
    this.outcomeStatus = opts.outcomeStatus ?? 'confirmed_failure';
    this.rolledBack = opts.rolledBack ?? false;
    this.rollbackError = opts.rollbackError;
    this.reconciliationRequired = opts.reconciliationRequired ?? false;
    this.canAutoRetry = opts.canAutoRetry ?? !this.reconciliationRequired;
    this.originalError = opts.originalError;
  }
}

export function getDefaultMigrationsDir(): string {
  return path.resolve(process.cwd(), 'server', 'migrations');
}

function parseMigrationParts(filename: string): {
  version: string;
  numericVersion: bigint;
  name: string;
} {
  const dotIdx = filename.lastIndexOf('.');
  const baseName = dotIdx > 0 ? filename.slice(0, dotIdx) : filename;
  const underscoreIdx = baseName.indexOf('_');
  const version = underscoreIdx > 0 ? baseName.slice(0, underscoreIdx) : baseName;
  const name = underscoreIdx > 0 ? baseName.slice(underscoreIdx + 1) : baseName;
  return {
    version,
    numericVersion: BigInt(version),
    name,
  };
}

export function loadMigrationDefinitions(
  migrationsDir: string = getDefaultMigrationsDir()
): MigrationDefinition[] {
  const baseDir = path.resolve(migrationsDir);
  if (!fs.existsSync(baseDir) || !fs.statSync(baseDir).isDirectory()) {
    throw new MigrationError(
      'INVALID_MIGRATIONS_DIR',
      'Migrations directory does not exist.'
    );
  }

  const parsedEntries = fs
    .readdirSync(baseDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^\d+_[A-Za-z0-9_]+\.sql$/.test(entry.name))
    .map((entry) => ({
      filename: entry.name,
      ...parseMigrationParts(entry.name),
    }))
    // FT-053: Exact BigInt numeric ordering (e.g. 001 -> 2 -> 10) rather than lexicographic filename order.
    .sort((a, b) => {
      if (a.numericVersion < b.numericVersion) return -1;
      if (a.numericVersion > b.numericVersion) return 1;
      return a.filename.localeCompare(b.filename);
    });

  const seenExactVersions = new Map<string, string>();
  const seenNumericVersions = new Map<string, string>();

  return parsedEntries.map(({ filename, version, numericVersion, name }) => {
    const resolvedPath = path.resolve(baseDir, filename);
    if (!resolvedPath.startsWith(baseDir + path.sep)) {
      throw new MigrationError(
        'INVALID_MIGRATIONS_DIR',
        `Unsafe migration file path rejected: ${filename}`
      );
    }
    const sql = fs.readFileSync(resolvedPath, 'utf8');
    const checksum = crypto.createHash('sha256').update(sql, 'utf8').digest('hex');

    const numericKey = numericVersion.toString();
    const conflictExact = seenExactVersions.get(version);
    const conflictNumeric = seenNumericVersions.get(numericKey);
    if (conflictExact || conflictNumeric) {
      throw new MigrationError(
        'DUPLICATE_MIGRATION_VERSION',
        `Duplicate migration version identifier "${version}" (${filename} conflicts with ${
          conflictExact ?? conflictNumeric
        }).`,
        { version, outcomeStatus: 'confirmed_failure', rolledBack: false }
      );
    }
    seenExactVersions.set(version, filename);
    seenNumericVersions.set(numericKey, filename);

    return {
      version,
      name,
      filename,
      sql,
      checksum,
    };
  });
}

const CREATE_SCHEMA_MIGRATIONS_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

export async function runMigrations(
  db: Pick<DatabaseConnection, 'isConfigured' | 'connectClient'>,
  migrationsDir: string = getDefaultMigrationsDir()
): Promise<MigrationRunResult> {
  if (!db.isConfigured()) {
    throw new MigrationError(
      'DATABASE_UNAVAILABLE',
      'Cannot run migrations because DATABASE_URL is not configured.',
      { outcomeStatus: 'confirmed_failure', rolledBack: false }
    );
  }

  const definitions = loadMigrationDefinitions(migrationsDir);
  const definitionMap = new Map<string, MigrationDefinition>(
    definitions.map((d) => [d.version, d])
  );
  const numericDefinitionMap = new Map<string, MigrationDefinition>(
    definitions.map((d) => [BigInt(d.version).toString(), d])
  );

  let client;
  try {
    client = await db.connectClient();
  } catch (err) {
    const classified = classifyDatabaseError(err);
    throw new MigrationError(
      'DATABASE_UNAVAILABLE',
      `PostgreSQL is unavailable for migration: ${classified.message}`,
      { outcomeStatus: 'confirmed_failure', rolledBack: false }
    );
  }

  const appliedVersions: string[] = [];
  const alreadyAppliedVersions: string[] = [];
  let advisoryLockAcquired = false;
  let destroyClientOnRelease = false;
  let primaryError: unknown = null;

  try {
    // FT-054: Acquire PostgreSQL session advisory lock on the SAME dedicated session used for migrations.
    // If lock acquisition fails or its outcome cannot be confirmed, destroy the connection immediately
    // rather than returning it to the pool, and execute zero migration SQL.
    try {
      await client.query('SELECT pg_advisory_lock($1, $2)', [
        MIGRATION_ADVISORY_LOCK_NS,
        MIGRATION_ADVISORY_LOCK_ID,
      ]);
      advisoryLockAcquired = true;
    } catch (lockErr) {
      destroyClientOnRelease = true;
      advisoryLockAcquired = false;
      const uncertain = isUncertainCommitError(lockErr);
      const classified = classifyDatabaseError(lockErr);
      throw new MigrationError(
        'ADVISORY_LOCK_FAILED',
        `Failed to acquire PostgreSQL migration advisory lock (${classified.message}); connection destroyed without executing migrations.`,
        {
          outcomeStatus: 'confirmed_failure',
          rolledBack: false,
          canAutoRetry: !uncertain,
        }
      );
    }

    await client.query(CREATE_SCHEMA_MIGRATIONS_SQL);

    const existingRes = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM schema_migrations ORDER BY version ASC'
    );

    // FT-052: Complete preflight validation of ALL applied versions, ALL recorded checksums,
    // and migration history consistency BEFORE executing any pending migration.
    const existingMap = new Map<string, string>();
    const seenAppliedNumeric = new Map<string, string>();

    for (const row of existingRes.rows) {
      // FT-056: Never normalize/trim historical version identifiers; reject whitespace or malformed values.
      if (typeof row.version !== 'string' || !/^\d+$/.test(row.version)) {
        throw new MigrationError(
          'INVALID_MIGRATION_HISTORY',
          `Invalid applied migration version identifier "${String(row.version)}" found in schema_migrations; aborting without applying pending migrations.`,
          { outcomeStatus: 'confirmed_failure', rolledBack: false }
        );
      }
      const versionStr = row.version;

      const numericKey = BigInt(versionStr).toString();
      const priorNumericVersion = seenAppliedNumeric.get(numericKey);
      if (priorNumericVersion && priorNumericVersion !== versionStr) {
        throw new MigrationError(
          'INVALID_MIGRATION_HISTORY',
          `Conflicting numeric migration history ("${priorNumericVersion}" and "${versionStr}") in schema_migrations; aborting before running migrations.`,
          { version: versionStr, outcomeStatus: 'confirmed_failure', rolledBack: false }
        );
      }
      seenAppliedNumeric.set(numericKey, versionStr);

      const def = definitionMap.get(versionStr);
      if (!def) {
        const altDef = numericDefinitionMap.get(numericKey);
        if (altDef) {
          throw new MigrationError(
            'INVALID_MIGRATION_HISTORY',
            `Applied migration version "${versionStr}" conflicts with local migration identifier "${altDef.version}" (${altDef.filename}); aborting without altering database state.`,
            { version: versionStr, outcomeStatus: 'confirmed_failure', rolledBack: false }
          );
        }
        throw new MigrationError(
          'UNSUPPORTED_DATABASE_VERSION',
          `Database schema contains unsupported or future applied migration version "${versionStr}" not recognized by this server version.`,
          { version: versionStr, outcomeStatus: 'confirmed_failure', rolledBack: false }
        );
      }

      const recordedChecksum = typeof row.checksum === 'string' ? row.checksum : '';
      if (!recordedChecksum || recordedChecksum !== def.checksum) {
        throw new MigrationError(
          'MIGRATION_CHECKSUM_MISMATCH',
          `Applied migration ${def.version} (${def.filename}) has a modified or invalid checksum; aborting before executing any pending migrations.`,
          { version: def.version, outcomeStatus: 'confirmed_failure', rolledBack: false }
        );
      }

      existingMap.set(versionStr, recordedChecksum);
    }

    // Detect out-of-order migration history gaps (e.g., an earlier migration pending while a later one is already applied).
    let firstPendingVersion: string | null = null;
    for (const migration of definitions) {
      if (existingMap.has(migration.version)) {
        if (firstPendingVersion !== null) {
          throw new MigrationError(
            'INVALID_MIGRATION_HISTORY',
            `Invalid migration history: later migration ${migration.version} (${migration.filename}) is already applied while earlier migration ${firstPendingVersion} is missing; aborting without executing pending migrations.`,
            { version: migration.version, outcomeStatus: 'confirmed_failure', rolledBack: false }
          );
        }
      } else if (firstPendingVersion === null) {
        firstPendingVersion = migration.version;
      }
    }

    for (const migration of definitions) {
      if (existingMap.has(migration.version)) {
        alreadyAppliedVersions.push(migration.version);
        continue;
      }

      // FT-054 & G3-D.2: Require confirmed BEGIN command tag before executing any migration SQL.
      try {
        const beginRes = await client.query('BEGIN');
        const beginCheck = verifyBeginAcknowledgment(beginRes);
        if (!beginCheck.ok) {
          destroyClientOnRelease = true;
          throw new MigrationError(
            'MIGRATION_EXECUTION_FAILED',
            `Migration ${migration.version} (${migration.filename}) failed to acknowledge BEGIN: expected command tag "BEGIN" but received "${beginCheck.tag || '(missing)'}".`,
            {
              version: migration.version,
              outcomeStatus: 'confirmed_failure',
              rolledBack: false,
              reconciliationRequired: false,
              canAutoRetry: false,
              originalError: beginRes,
            }
          );
        }
      } catch (beginErr) {
        destroyClientOnRelease = true;
        if (beginErr instanceof MigrationError) {
          throw beginErr;
        }
        const classified = classifyDatabaseError(beginErr);
        const uncertain = isUncertainCommitError(beginErr);
        throw new MigrationError(
          'MIGRATION_EXECUTION_FAILED',
          `Migration ${migration.version} (${migration.filename}) failed to acknowledge BEGIN: ${classified.message}`,
          {
            version: migration.version,
            outcomeStatus: 'confirmed_failure',
            rolledBack: false,
            reconciliationRequired: uncertain,
            canAutoRetry: !uncertain,
            originalError: beginErr,
          }
        );
      }

      let migrationWriteAttempted = false;
      try {
        migrationWriteAttempted = true;
        await client.query(migration.sql);
        await client.query(
          'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
          [migration.version, migration.name, migration.checksum]
        );
      } catch (err) {
        let rollbackSucceeded = false;
        let rollbackErrMessage: string | undefined;
        if (migrationWriteAttempted) {
          const rb = await executeVerifiedRollback(client);
          rollbackSucceeded = rb.rolledBack;
          if (!rb.rolledBack) {
            destroyClientOnRelease = true;
            rollbackErrMessage = rb.errorMessage;
          }
        }
        const classified = classifyDatabaseError(err);
        if (rollbackSucceeded) {
          throw new MigrationError(
            'MIGRATION_EXECUTION_FAILED',
            `Migration ${migration.version} (${migration.filename}) failed and was rolled back: ${classified.message}`,
            {
              version: migration.version,
              outcomeStatus: 'confirmed_failure',
              rolledBack: true,
              originalError: err,
            }
          );
        }
        throw new MigrationError(
          'MIGRATION_EXECUTION_FAILED',
          `Migration ${migration.version} (${migration.filename}) failed and ROLLBACK FAILED (rollback did not succeed; manual database inspection required): ${classified.message}`,
          {
            version: migration.version,
            outcomeStatus: 'confirmed_failure',
            rolledBack: false,
            rollbackError: rollbackErrMessage,
            reconciliationRequired: true,
            canAutoRetry: false,
            originalError: err,
          }
        );
      }

      let commitRes;
      try {
        commitRes = await client.query('COMMIT');
      } catch (commitErr) {
        if (isUncertainCommitError(commitErr)) {
          destroyClientOnRelease = true;
          throw new MigrationError(
            'MIGRATION_COMMIT_UNCERTAIN',
            `Migration ${migration.version} (${migration.filename}) COMMIT outcome is unknown (connection or acknowledgment lost). Reconcile database schema state before retrying; do not automatically retry.`,
            {
              version: migration.version,
              outcomeStatus: 'uncertain_commit_outcome',
              rolledBack: false,
              reconciliationRequired: true,
              canAutoRetry: false,
              originalError: commitErr,
            }
          );
        }

        // Deterministic PostgreSQL abort during COMMIT (e.g., 40001 / 23505)
        const rb = await executeVerifiedRollback(client);
        const rollbackSucceeded = rb.rolledBack;
        let rollbackErrMessage: string | undefined;
        if (!rb.rolledBack) {
          destroyClientOnRelease = true;
          rollbackErrMessage = rb.errorMessage;
        }
        const classified = classifyDatabaseError(commitErr);
        throw new MigrationError(
          'MIGRATION_EXECUTION_FAILED',
          rollbackSucceeded
            ? `Migration ${migration.version} (${migration.filename}) COMMIT was aborted and rolled back: ${classified.message}`
            : `Migration ${migration.version} (${migration.filename}) COMMIT was aborted (${classified.pgCode ?? classified.category}) and ROLLBACK FAILED: ${classified.message}`,
          {
            version: migration.version,
            outcomeStatus: 'confirmed_failure',
            rolledBack: rollbackSucceeded,
            rollbackError: rollbackErrMessage,
            reconciliationRequired: !rollbackSucceeded,
            canAutoRetry: rollbackSucceeded,
            originalError: commitErr,
          }
        );
      }

      const commitCheck = classifyCommitAcknowledgment(commitRes);
      if (commitCheck.status === 'confirmed_commit') {
        appliedVersions.push(migration.version);
      } else if (commitCheck.status === 'confirmed_rollback') {
        throw new MigrationError(
          'MIGRATION_EXECUTION_FAILED',
          `Migration ${migration.version} (${migration.filename}) did not persist: PostgreSQL returned command tag "ROLLBACK" for COMMIT.`,
          {
            version: migration.version,
            outcomeStatus: 'confirmed_failure',
            rolledBack: true,
            reconciliationRequired: false,
            canAutoRetry: false,
            originalError: commitRes,
          }
        );
      } else {
        destroyClientOnRelease = true;
        throw new MigrationError(
          'MIGRATION_COMMIT_UNCERTAIN',
          `Migration ${migration.version} (${migration.filename}) COMMIT returned an unconfirmed or malformed command tag ("${commitCheck.tag || '(missing)'}"). Reconcile database schema state before retrying; do not automatically retry.`,
          {
            version: migration.version,
            outcomeStatus: 'uncertain_commit_outcome',
            rolledBack: false,
            reconciliationRequired: true,
            canAutoRetry: false,
            originalError: commitRes,
          }
        );
      }
    }

    return {
      ok: true,
      outcomeStatus: 'confirmed_success',
      appliedVersions,
      alreadyAppliedVersions,
      totalAvailable: definitions.length,
    };
  } catch (err) {
    if (err instanceof MigrationError) {
      primaryError = err;
      throw err;
    }
    const classified = classifyDatabaseError(err);
    if (
      classified.category === 'CONNECTION_REFUSED' ||
      classified.category === 'TIMEOUT' ||
      isUncertainCommitError(err)
    ) {
      destroyClientOnRelease = true;
    }
    const wrapped = new MigrationError(
      classified.category === 'CONNECTION_REFUSED' || classified.category === 'TIMEOUT'
        ? 'DATABASE_UNAVAILABLE'
        : 'MIGRATION_EXECUTION_FAILED',
      classified.message,
      { outcomeStatus: 'confirmed_failure', rolledBack: false, originalError: err }
    );
    primaryError = wrapped;
    throw wrapped;
  } finally {
    let unlockVerificationError: MigrationError | null = null;
    if (advisoryLockAcquired && !destroyClientOnRelease) {
      try {
        const unlockRes = await client.query<{ pg_advisory_unlock?: unknown }>(
          'SELECT pg_advisory_unlock($1, $2)',
          [MIGRATION_ADVISORY_LOCK_NS, MIGRATION_ADVISORY_LOCK_ID]
        );
        // FT-055: Accept advisory unlock success ONLY for exactly 1 row with pg_advisory_unlock === true.
        const isConfirmedUnlock =
          Array.isArray(unlockRes.rows) &&
          unlockRes.rows.length === 1 &&
          unlockRes.rows[0] !== null &&
          typeof unlockRes.rows[0] === 'object' &&
          unlockRes.rows[0].pg_advisory_unlock === true;

        if (!isConfirmedUnlock) {
          destroyClientOnRelease = true;
          unlockVerificationError = new MigrationError(
            'ADVISORY_UNLOCK_FAILED',
            'PostgreSQL advisory unlock result was missing, malformed, or unconfirmed; session connection destroyed instead of returning to pool.',
            {
              outcomeStatus: 'confirmed_failure',
              rolledBack: false,
              reconciliationRequired: true,
              canAutoRetry: false,
            }
          );
        }
      } catch (unlockErr) {
        destroyClientOnRelease = true;
        const classified = classifyDatabaseError(unlockErr);
        unlockVerificationError = new MigrationError(
          'ADVISORY_UNLOCK_FAILED',
          `Failed to verify PostgreSQL migration advisory unlock (${classified.message}); session connection destroyed.`,
          {
            outcomeStatus: 'confirmed_failure',
            rolledBack: false,
            reconciliationRequired: true,
            canAutoRetry: false,
            originalError: unlockErr,
          }
        );
      }
    }
    client.release(destroyClientOnRelease);
    if (!primaryError && unlockVerificationError) {
      throw unlockVerificationError;
    }
  }
}

export async function getMigrationStatus(
  queryable: Queryable,
  migrationsDir: string = getDefaultMigrationsDir()
): Promise<MigrationStatus> {
  const definitions = loadMigrationDefinitions(migrationsDir);
  const definitionSet = new Set(definitions.map((d) => d.version));
  const numericDefSet = new Set(definitions.map((d) => BigInt(d.version).toString()));

  const tableRes = await queryable.query<{ exists: string | null }>(
    "SELECT to_regclass('schema_migrations') AS exists"
  );
  if (!tableRes.rows[0]?.exists) {
    return {
      upToDate: definitions.length === 0,
      totalAvailable: definitions.length,
      appliedVersions: [],
      pendingVersions: definitions.map((d) => d.version),
      checksumMismatches: [],
      unsupportedAppliedVersions: [],
      invalidHistory: false,
    };
  }

  const appliedRes = await queryable.query<{ version: string; checksum: string }>(
    'SELECT version, checksum FROM schema_migrations ORDER BY version ASC'
  );
  const appliedMap = new Map<string, string>();
  const unsupportedAppliedVersions: string[] = [];
  const seenAppliedNumeric = new Set<string>();
  let invalidHistory = false;

  for (const row of appliedRes.rows) {
    // FT-056: Reject whitespace or non-digit historical versions without trimming.
    if (typeof row.version !== 'string' || !/^\d+$/.test(row.version)) {
      invalidHistory = true;
      continue;
    }
    const versionStr = row.version;
    const numericKey = BigInt(versionStr).toString();
    if (seenAppliedNumeric.has(numericKey)) {
      invalidHistory = true;
    }
    seenAppliedNumeric.add(numericKey);

    appliedMap.set(versionStr, row.checksum);
    if (!definitionSet.has(versionStr)) {
      if (numericDefSet.has(numericKey)) {
        invalidHistory = true;
      } else {
        unsupportedAppliedVersions.push(versionStr);
      }
    }
  }

  const appliedVersions: string[] = [];
  const pendingVersions: string[] = [];
  const checksumMismatches: string[] = [];
  let sawPending = false;

  for (const def of definitions) {
    const checksum = appliedMap.get(def.version);
    if (checksum === undefined) {
      sawPending = true;
      pendingVersions.push(def.version);
    } else {
      if (sawPending) {
        invalidHistory = true;
      }
      appliedVersions.push(def.version);
      if (!checksum || checksum !== def.checksum) {
        checksumMismatches.push(def.version);
      }
    }
  }

  return {
    upToDate:
      pendingVersions.length === 0 &&
      checksumMismatches.length === 0 &&
      unsupportedAppliedVersions.length === 0 &&
      !invalidHistory,
    totalAvailable: definitions.length,
    appliedVersions,
    pendingVersions,
    checksumMismatches,
    unsupportedAppliedVersions,
    invalidHistory,
  };
}
