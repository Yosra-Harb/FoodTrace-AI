import { Router, type NextFunction, type Request, type Response } from 'express';
import type { DatabaseConnection } from '../database/pool';
import { getReadinessStatus, getServerHealth } from '../services/healthService';

export function createHealthRouter(
  db: DatabaseConnection,
  migrationsDir?: string
): Router {
  const router = Router();

  router.get('/health', (_req: Request, res: Response) => {
    res.status(200).json(getServerHealth());
  });

  router.get('/ready', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const readiness = await getReadinessStatus(db, migrationsDir);
      res.status(readiness.httpStatus).json(readiness.body);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
