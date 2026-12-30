import express, { type Express } from 'express';
import type { DatabaseConnection } from './database/pool';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { createHealthRouter } from './routes/healthRoutes';
import { createBusinessReadRouter } from './routes/businessReadRoutes';
import { createLocalAuthRouter } from './routes/authRoutes';
import type { LocalAuthHttpOptions } from './security/authHttpConfig';

export interface ServerAppOptions {
  db: DatabaseConnection;
  migrationsDir?: string;
  localAuth?: LocalAuthHttpOptions;
  businessRead?: boolean;
}

/**
 * Creates the Express application.
 * Health routes always available; local authentication is explicit opt-in. Business reads require separate explicit opt-in.
 */
export function createServerApp(options: ServerAppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  if (options.localAuth) app.use('/api/v1/auth', createLocalAuthRouter(options.db, options.localAuth));
  if (options.businessRead) {
    if (!options.localAuth) throw new Error('Business reads require local authentication');
    app.use('/api/v1/business', createBusinessReadRouter(options.db, options.localAuth));
  }
  app.use(express.json({ limit: '256kb' }));

  app.use('/api/v1', createHealthRouter(options.db, options.migrationsDir));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
