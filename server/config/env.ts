import { z } from 'zod';

export interface ServerConfig {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  port: number;
  databaseUrl: string | null;
}

export class ServerConfigError extends Error {
  readonly code: 'INVALID_SERVER_CONFIG' | 'MISSING_DATABASE_URL';

  constructor(code: 'INVALID_SERVER_CONFIG' | 'MISSING_DATABASE_URL', message: string) {
    super(message);
    this.name = 'ServerConfigError';
    this.code = code;
  }
}

export function redactDatabaseUrl(rawUrl: string | null | undefined): string {
  if (!rawUrl || !rawUrl.trim()) return '[unconfigured]';
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.username || parsed.password) {
      parsed.username = '***';
      parsed.password = '***';
    }
    return parsed.toString();
  } catch {
    return '[invalid-database-url]';
  }
}

export function isValidPostgresConnectionString(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
      return false;
    }
    if (!parsed.hostname) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

const RawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).optional(),
  SERVER_HOST: z.string().trim().min(1).optional(),
  SERVER_PORT: z.string().trim().optional(),
  DATABASE_URL: z.string().optional(),
});

export interface LoadServerConfigOptions {
  requireDatabaseUrl?: boolean;
}

export function parseServerConfig(
  env: Record<string, string | undefined>,
  options?: LoadServerConfigOptions
): ServerConfig {
  const normalizedInput = {
    NODE_ENV:
      env.NODE_ENV && ['development', 'test', 'production'].includes(env.NODE_ENV)
        ? (env.NODE_ENV as 'development' | 'test' | 'production')
        : undefined,
    SERVER_HOST: env.SERVER_HOST && env.SERVER_HOST.trim() !== '' ? env.SERVER_HOST.trim() : undefined,
    SERVER_PORT: env.SERVER_PORT,
    DATABASE_URL: env.DATABASE_URL,
  };

  const parsed = RawEnvSchema.safeParse(normalizedInput);
  if (!parsed.success) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      `Invalid server environment configuration: ${parsed.error.issues[0]?.message ?? 'unknown error'}`
    );
  }

  let port = 3001;
  if (parsed.data.SERVER_PORT !== undefined && parsed.data.SERVER_PORT !== '') {
    if (!/^\d+$/.test(parsed.data.SERVER_PORT)) {
      throw new ServerConfigError(
        'INVALID_SERVER_CONFIG',
        'SERVER_PORT must be a valid integer between 1 and 65535.'
      );
    }
    const numericPort = Number(parsed.data.SERVER_PORT);
    if (!Number.isSafeInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
      throw new ServerConfigError(
        'INVALID_SERVER_CONFIG',
        'SERVER_PORT must be between 1 and 65535.'
      );
    }
    port = numericPort;
  }

  const host = parsed.data.SERVER_HOST ?? '127.0.0.1';

  const rawDbUrl = parsed.data.DATABASE_URL?.trim() ?? '';
  let databaseUrl: string | null = null;
  if (rawDbUrl !== '') {
    if (!isValidPostgresConnectionString(rawDbUrl)) {
      throw new ServerConfigError(
        'INVALID_SERVER_CONFIG',
        'DATABASE_URL must be a valid postgres:// or postgresql:// connection URI.'
      );
    }
    databaseUrl = rawDbUrl;
  }

  if (options?.requireDatabaseUrl && !databaseUrl) {
    throw new ServerConfigError(
      'MISSING_DATABASE_URL',
      'DATABASE_URL environment variable is required for database operations.'
    );
  }

  return {
    nodeEnv: parsed.data.NODE_ENV ?? 'development',
    host,
    port,
    databaseUrl,
  };
}

export function loadServerConfig(options?: LoadServerConfigOptions): ServerConfig {
  return parseServerConfig(process.env, options);
}

const DISALLOWED_TEST_DB_NAMES = new Set([
  'postgres',
  'template0',
  'template1',
  'foodtrace',
  'foodtrace_ai',
]);

const DISALLOWED_TEST_DB_USERS = new Set([
  'postgres',
  'root',
  'admin',
  'sa',
  'superuser',
  'rdsadmin',
  'cloudsqlsuperuser',
  'supabase_admin',
  'azure_pg_admin',
]);

const UNSAFE_TEST_DB_QUERY_PARAMS = new Set([
  'options',
  'host',
  'hostaddr',
  'port',
  'dbname',
  'database',
  'user',
  'password',
  'service',
  'servicefile',
  'passfile',
  'pgpassfile',
  'sslkey',
  'target_session_attrs',
  'replication',
]);

const ENV_TARGET_NAME_PATTERN = /(^|[_-])(dev|development|prod|production|staging|live)([_-]|$)/i;

export function normalizePostgresHostAlias(hostname: string): string {
  const cleaned = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (
    cleaned === 'localhost' ||
    cleaned === '127.0.0.1' ||
    cleaned === '::1' ||
    cleaned === '0:0:0:0:0:0:0:1'
  ) {
    return 'localhost';
  }
  return cleaned;
}

function extractUriAuthority(rawUri: string): string {
  const schemeEnd = rawUri.indexOf('://');
  if (schemeEnd === -1) return '';
  const afterScheme = rawUri.slice(schemeEnd + 3);
  const terminatorIdx = afterScheme.search(/[/?#]/);
  return terminatorIdx === -1 ? afterScheme : afterScheme.slice(0, terminatorIdx);
}

export function assertSafeTestDatabaseUrl(
  testDatabaseUrl: string | undefined,
  developmentDatabaseUrl?: string
): string {
  const trimmedTestUrl = testDatabaseUrl?.trim() ?? '';
  if (!trimmedTestUrl) {
    throw new ServerConfigError(
      'MISSING_DATABASE_URL',
      'TEST_DATABASE_URL environment variable is required for PostgreSQL integration tests (DATABASE_URL fallback is disabled).'
    );
  }
  if (!isValidPostgresConnectionString(trimmedTestUrl)) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      'TEST_DATABASE_URL must be a valid postgres:// or postgresql:// connection URI.'
    );
  }

  const rawAuthority = extractUriAuthority(trimmedTestUrl);
  if (rawAuthority.includes(',')) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      'TEST_DATABASE_URL cannot use multi-host comma-separated authorities.'
    );
  }

  const parsedTest = new URL(trimmedTestUrl);
  if (parsedTest.hash) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      'TEST_DATABASE_URL cannot contain a URI fragment (#).'
    );
  }

  for (const key of parsedTest.searchParams.keys()) {
    const normalizedParam = key.trim().toLowerCase();
    if (UNSAFE_TEST_DB_QUERY_PARAMS.has(normalizedParam)) {
      throw new ServerConfigError(
        'INVALID_SERVER_CONFIG',
        `TEST_DATABASE_URL cannot specify unsafe connection override parameter "${key}".`
      );
    }
  }

  const rawPath = parsedTest.pathname.replace(/^\/+/, '');
  if (!rawPath || rawPath.includes('/')) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      'TEST_DATABASE_URL must specify a single dedicated test database name in the URI path.'
    );
  }

  const dbName = decodeURIComponent(rawPath).trim().toLowerCase();
  if (!dbName || DISALLOWED_TEST_DB_NAMES.has(dbName)) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      `TEST_DATABASE_URL target database "${dbName || '(empty)'}" is disallowed for integration tests.`
    );
  }
  if (ENV_TARGET_NAME_PATTERN.test(dbName)) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      `TEST_DATABASE_URL cannot target a development, staging, or production database ("${dbName}").`
    );
  }
  if (!/test/i.test(dbName)) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      `TEST_DATABASE_URL target database "${dbName}" must explicitly be a dedicated test database (name containing "test").`
    );
  }

  const testUser = decodeURIComponent(parsedTest.username || '').trim();
  const testPassword = decodeURIComponent(parsedTest.password || '').trim();
  if (!testUser || !testPassword) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      'TEST_DATABASE_URL must include dedicated non-superuser username and password credentials.'
    );
  }

  const normalizedTestUser = testUser.toLowerCase();
  if (DISALLOWED_TEST_DB_USERS.has(normalizedTestUser)) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      `TEST_DATABASE_URL cannot use shared or superuser PostgreSQL role "${testUser}". Create a dedicated least-privilege test role.`
    );
  }
  if (ENV_TARGET_NAME_PATTERN.test(normalizedTestUser)) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      `TEST_DATABASE_URL cannot use a development, staging, or production database user ("${testUser}").`
    );
  }

  const trimmedDevUrl = developmentDatabaseUrl?.trim() ?? '';
  if (trimmedDevUrl && isValidPostgresConnectionString(trimmedDevUrl)) {
    const parsedDev = new URL(trimmedDevUrl);
    const devDbName = decodeURIComponent(parsedDev.pathname.replace(/^\/+/, '')).trim().toLowerCase();
    const testPort = parsedTest.port || '5432';
    const devPort = parsedDev.port || '5432';
    if (
      normalizePostgresHostAlias(parsedTest.hostname) ===
        normalizePostgresHostAlias(parsedDev.hostname) &&
      testPort === devPort &&
      dbName === devDbName
    ) {
      throw new ServerConfigError(
        'INVALID_SERVER_CONFIG',
        `TEST_DATABASE_URL cannot point to the same database ("${dbName}") as DATABASE_URL.`
      );
    }

    const devUser = decodeURIComponent(parsedDev.username || '').trim().toLowerCase();
    if (devUser && normalizedTestUser === devUser) {
      throw new ServerConfigError(
        'INVALID_SERVER_CONFIG',
        `TEST_DATABASE_URL cannot reuse the DATABASE_URL role ("${testUser}"). Use dedicated test credentials.`
      );
    }
  }

  return trimmedTestUrl;
}

export interface ConnectedDatabaseIdentity {
  databaseName: string | null | undefined;
  currentUser: string | null | undefined;
  sessionUser?: string | null | undefined;
  isSuperuser?: string | boolean | null | undefined;
}

export function verifyConnectedTestDatabaseIdentity(
  identity: ConnectedDatabaseIdentity,
  safeTestDatabaseUrl: string,
  developmentDatabaseUrl?: string
): void {
  const validatedUrl = assertSafeTestDatabaseUrl(safeTestDatabaseUrl, developmentDatabaseUrl);
  const parsedTest = new URL(validatedUrl);
  const expectedDb = decodeURIComponent(parsedTest.pathname.replace(/^\/+/, '')).trim().toLowerCase();
  const expectedUser = decodeURIComponent(parsedTest.username || '').trim().toLowerCase();

  const actualDb = (identity.databaseName ?? '').trim().toLowerCase();
  const actualCurrentUser = (identity.currentUser ?? '').trim().toLowerCase();
  const actualSessionUser = (identity.sessionUser ?? '').trim().toLowerCase();

  if (!actualDb || actualDb !== expectedDb) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      `Connected PostgreSQL database "${actualDb || '(empty)'}" does not match expected test database "${expectedDb}".`
    );
  }
  if (
    DISALLOWED_TEST_DB_NAMES.has(actualDb) ||
    ENV_TARGET_NAME_PATTERN.test(actualDb) ||
    !/test/i.test(actualDb)
  ) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      `Connected PostgreSQL database "${actualDb}" is unsafe for integration tests.`
    );
  }

  if (!actualCurrentUser || actualCurrentUser !== expectedUser) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      `Connected PostgreSQL current_user "${actualCurrentUser || '(empty)'}" does not match dedicated TEST_DATABASE_URL user "${expectedUser}".`
    );
  }
  if (
    DISALLOWED_TEST_DB_USERS.has(actualCurrentUser) ||
    ENV_TARGET_NAME_PATTERN.test(actualCurrentUser)
  ) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      `Connected PostgreSQL role "${actualCurrentUser}" is disallowed for integration tests.`
    );
  }

  if (!actualSessionUser) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      'Connected PostgreSQL session_user is missing or empty; integration tests require explicit session_user confirmation.'
    );
  }
  if (
    actualSessionUser !== expectedUser ||
    DISALLOWED_TEST_DB_USERS.has(actualSessionUser) ||
    ENV_TARGET_NAME_PATTERN.test(actualSessionUser)
  ) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      `Connected PostgreSQL session_user "${actualSessionUser}" does not match dedicated non-superuser test credentials "${expectedUser}".`
    );
  }

  let confirmedNonSuperuser = false;
  if (typeof identity.isSuperuser === 'boolean') {
    confirmedNonSuperuser = identity.isSuperuser === false;
  } else if (typeof identity.isSuperuser === 'string') {
    const normalizedSuperFlag = identity.isSuperuser.trim().toLowerCase();
    confirmedNonSuperuser = ['off', 'false', 'f', '0', 'no'].includes(normalizedSuperFlag);
  }
  if (!confirmedNonSuperuser) {
    throw new ServerConfigError(
      'INVALID_SERVER_CONFIG',
      `Connected PostgreSQL role "${actualCurrentUser}" could not be confirmed as non-superuser (is_superuser="${String(identity.isSuperuser ?? '(missing)')}"). Integration tests require explicit non-superuser confirmation.`
    );
  }

  const trimmedDevUrl = developmentDatabaseUrl?.trim() ?? '';
  if (trimmedDevUrl && isValidPostgresConnectionString(trimmedDevUrl)) {
    const parsedDev = new URL(trimmedDevUrl);
    const devDbName = decodeURIComponent(parsedDev.pathname.replace(/^\/+/, '')).trim().toLowerCase();
    const devUser = decodeURIComponent(parsedDev.username || '').trim().toLowerCase();
    if (devDbName && actualDb === devDbName) {
      throw new ServerConfigError(
        'INVALID_SERVER_CONFIG',
        `Connected PostgreSQL database "${actualDb}" matches development DATABASE_URL database.`
      );
    }
    if (devUser && (actualCurrentUser === devUser || actualSessionUser === devUser)) {
      throw new ServerConfigError(
        'INVALID_SERVER_CONFIG',
        `Connected PostgreSQL role "${actualCurrentUser}" matches DATABASE_URL role.`
      );
    }
  }
}

