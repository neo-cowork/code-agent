import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { RunRegistry } from '../../host/runtime/runRegistry';
import { forgetBackgroundRunInvocation, withBackgroundRunInvocation } from '../../host/session/backgroundSettlementHold';
import { getBackgroundTaskManager } from '../../host/session/backgroundTaskManager';
import { formatError } from '../helpers/utils';
import type { WebRouteLogger } from './routeTypes';

interface BackgroundRouterDeps {
  logger: WebRouteLogger;
}

const invocationIdSchema = z.string().uuid();

function readInvocationId(body: { backgroundInvocationId?: unknown }): string | undefined {
  const parsed = invocationIdSchema.safeParse(body.backgroundInvocationId);
  return parsed.success ? parsed.data : undefined;
}

/** Keep the transport's per-attempt ID out of the agent's run body. */
export function trackBackgroundRunInvocation(registry: RunRegistry): RequestHandler {
  return function rememberBackgroundRunInvocation(req, res, next) {
    if (req.method !== 'POST' || req.path !== '/') return next();
    const sessionId = readSessionId(req.body);
    if (!sessionId) return next();
    const { backgroundInvocationId, ...body } = req.body as Record<string, unknown>;
    if (backgroundInvocationId === undefined) return next();
    req.body = body;
    const invocationId = readInvocationId({ backgroundInvocationId });
    if (!invocationId) return next();
    withBackgroundRunInvocation(sessionId, invocationId, (finish) => {
      res.once('finish', () => {
        finish();
        forgetBackgroundRunInvocation(registry, sessionId, invocationId);
      });
      next();
    });
  };
}

function readSessionId(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const sessionId = (body as { sessionId?: unknown }).sessionId;
  return typeof sessionId === 'string' && sessionId.trim().length > 0
    ? sessionId.trim()
    : null;
}

export function createBackgroundRouter(deps: BackgroundRouterDeps): Router {
  const router = Router();
  const { logger } = deps;

  router.get('/background/tasks', (_req: Request, res: Response) => {
    const manager = getBackgroundTaskManager();
    res.json({ success: true, data: manager.getAllTasks() });
  });

  router.post('/background/move-to-background', async (req: Request, res: Response) => {
    const sessionId = readSessionId(req.body);
    if (!sessionId) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_BODY', message: 'sessionId is required.' },
      });
      return;
    }

    try {
      const move = () => getBackgroundTaskManager().moveToBackground(sessionId);
      const invocationId = readInvocationId(req.body);
      const moved = await (invocationId ? withBackgroundRunInvocation(sessionId, invocationId, move) : move());
      if (!moved) {
        res.status(404).json({
          success: false,
          error: { code: 'SESSION_NOT_FOUND', message: `Session ${sessionId} was not found.` },
        });
        return;
      }
      res.json({ success: true, data: { sessionId } });
    } catch (error) {
      logger.error('Failed to move session to background:', error);
      res.status(500).json({
        success: false,
        error: { code: 'BACKGROUND_MOVE_FAILED', message: formatError(error) },
      });
    }
  });

  router.post('/background/move-to-foreground', (req: Request, res: Response) => {
    const sessionId = readSessionId(req.body);
    if (!sessionId) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_BODY', message: 'sessionId is required.' },
      });
      return;
    }

    const task = getBackgroundTaskManager().moveToForeground(sessionId);
    if (!task) {
      res.status(404).json({
        success: false,
        error: { code: 'BACKGROUND_TASK_NOT_FOUND', message: `Session ${sessionId} is not in background.` },
      });
      return;
    }
    res.json({ success: true, data: task });
  });

  // 清除已结束的后台条目（终态行手动清除；running 态 409，不在后台 404）
  router.post('/background/dismiss-terminal', (req: Request, res: Response) => {
    const sessionId = readSessionId(req.body);
    if (!sessionId) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_BODY', message: 'sessionId is required.' },
      });
      return;
    }

    const manager = getBackgroundTaskManager();
    if (!manager.isInBackground(sessionId)) {
      res.status(404).json({
        success: false,
        error: { code: 'BACKGROUND_TASK_NOT_FOUND', message: `Session ${sessionId} is not in background.` },
      });
      return;
    }
    if (!manager.dismissTerminal(sessionId)) {
      res.status(409).json({
        success: false,
        error: { code: 'BACKGROUND_TASK_NOT_TERMINAL', message: `Session ${sessionId} is still running; stop it before clearing.` },
      });
      return;
    }
    res.json({ success: true, data: { sessionId } });
  });

  return router;
}
