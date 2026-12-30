import { getMigrationStatus } from '../database/migrationRunner';
import type { DatabaseConnection } from '../database/pool';

export interface HealthPayload {
  status: 'ok';
  service: 'foodtrace-api';
  phase: 'G3-A';
  timestamp: string;
}

export interface ReadinessPayload {
  status: 'ready' | 'not_ready';
  database: 'connected' | 'unconfigured' | 'unreachable' | 'error';
  migrations:
    | 'up_to_date'
    | 'pending'
    | 'checksum_mismatch'
    | 'unsupported_version'
    | 'invalid_history'
    | 'unknown';
  appliedMigrations?: string[];
  pendingMigrations?: string[];
  unsupportedMigrations?: string[];
  timestamp: string;
}

export interface ReadinessCheckResult {
  httpStatus: 200 | 503;
  body: ReadinessPayload;
}

export function getServerHealth(): HealthPayload {
  return {
    status: 'ok',
    service: 'foodtrace-api',
    phase: 'G3-A',
    timestamp: new Date().toISOString(),
  };
}

export async function getReadinessStatus(
  db: DatabaseConnection,
  migrationsDir?: string
): Promise<ReadinessCheckResult> {
  const timestamp = new Date().toISOString();

  if (!db.isConfigured()) {
    return {
      httpStatus: 503,
      body: {
        status: 'not_ready',
        database: 'unconfigured',
        migrations: 'unknown',
        timestamp,
      },
    };
  }

  const ping = await db.ping();
  if (!ping.ok) {
    return {
      httpStatus: 503,
      body: {
        status: 'not_ready',
        database: ping.reason,
        migrations: 'unknown',
        timestamp,
      },
    };
  }

  try {
    const migStatus = await getMigrationStatus(db, migrationsDir);
    if (!migStatus.upToDate) {
      const migrationState =
        migStatus.unsupportedAppliedVersions.length > 0
          ? 'unsupported_version'
          : migStatus.checksumMismatches.length > 0
            ? 'checksum_mismatch'
            : migStatus.invalidHistory
              ? 'invalid_history'
              : 'pending';
      return {
        httpStatus: 503,
        body: {
          status: 'not_ready',
          database: 'connected',
          migrations: migrationState,
          pendingMigrations: migStatus.pendingVersions,
          ...(migStatus.unsupportedAppliedVersions.length > 0
            ? { unsupportedMigrations: migStatus.unsupportedAppliedVersions }
            : {}),
          timestamp,
        },
      };
    }

    return {
      httpStatus: 200,
      body: {
        status: 'ready',
        database: 'connected',
        migrations: 'up_to_date',
        appliedMigrations: migStatus.appliedVersions,
        timestamp,
      },
    };
  } catch {
    return {
      httpStatus: 503,
      body: {
        status: 'not_ready',
        database: 'error',
        migrations: 'unknown',
        timestamp,
      },
    };
  }
}
