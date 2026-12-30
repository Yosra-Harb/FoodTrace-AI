import 'dotenv/config';
import { loadServerConfig, redactDatabaseUrl } from '../config/env';
import { createDatabasePool } from './pool';
import { runMigrations } from './migrationRunner';

async function main(): Promise<void> {
  const config = loadServerConfig({ requireDatabaseUrl: true });
  const db = createDatabasePool(config.databaseUrl);
  try {
    console.info(`Running migrations against ${redactDatabaseUrl(config.databaseUrl)}...`);
    const result = await runMigrations(db);
    console.info(
      JSON.stringify(
        {
          status: 'ok',
          appliedVersions: result.appliedVersions,
          alreadyAppliedVersions: result.alreadyAppliedVersions,
          totalAvailable: result.totalAvailable,
        },
        null,
        2
      )
    );
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : 'Migration failed.';
  console.error(`Migration runner error: ${message}`);
  process.exitCode = 1;
});
