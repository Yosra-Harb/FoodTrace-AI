import 'dotenv/config';
import http from 'node:http';
import { loadServerConfig, redactDatabaseUrl } from './config/env';
import { createDatabasePool } from './database/pool';
import { createServerApp } from './app';
import { loadLocalAuthHttpOptions } from './security/authHttpConfig';

async function bootstrap(): Promise<void> {
  const config = loadServerConfig();
  const localAuth = loadLocalAuthHttpOptions(process.env, config.host, config.port, config.nodeEnv, !!config.databaseUrl);
  const flag = process.env.FP_BUSINESS_READ_ENABLED;
  if (flag !== undefined && flag !== 'true' && flag !== 'false') throw new Error('Invalid business read flag');
  if (flag === 'true' && !localAuth) throw new Error('Business reads require local authentication');
  const db = createDatabasePool(config.databaseUrl);
  const app = createServerApp({ db, localAuth, businessRead: flag === 'true' });
  const server = http.createServer(app);

  server.listen(config.port, config.host, () => {
    console.info(
      `FoodTrace AI backend listening on http://${config.host}:${config.port} (db: ${redactDatabaseUrl(
        config.databaseUrl
      )})`
    );
  });

  const shutdown = async (signal: string) => {
    console.info(`Received ${signal}; shutting down backend server...`);
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

bootstrap().catch((err) => {
  const message = err instanceof Error ? err.message : 'Failed to start backend server.';
  console.error(`Backend startup failed: ${message}`);
  process.exit(1);
});
