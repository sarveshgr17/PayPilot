import { Router } from 'express';
import { SmokeSseEventSchema, type SmokeSseEvent } from '@paypilot/shared';

const SMOKE_STEPS: ReadonlyArray<{
  step: number;
  type: SmokeSseEvent['type'];
  message: string;
}> = [
  { step: 1, type: 'smoke_started', message: 'SSE stream initialized' },
  { step: 2, type: 'smoke_progress', message: 'Event replay and deterministic ID check' },
  { step: 3, type: 'smoke_progress', message: 'Proxy buffering disabled and heartbeat active' },
  { step: 4, type: 'smoke_completed', message: 'SSE smoke stream completed' },
];

export const SSE_HEARTBEAT_INTERVAL_MS = 15_000;

export interface SmokeSseOptions {
  heartbeatIntervalMs?: number;
}

function parseLastEventId(rawHeader: string | undefined): number {
  if (!rawHeader) return 0;
  const parsed = Number.parseInt(rawHeader.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return parsed;
}

function parseIntervalMs(rawQuery: unknown): number {
  if (typeof rawQuery !== 'string') return 120;
  const parsed = Number.parseInt(rawQuery, 10);
  if (!Number.isFinite(parsed)) return 120;
  return Math.max(0, Math.min(500, parsed));
}

function writeSmokeEvent(
  res: import('express').Response,
  stepInfo: (typeof SMOKE_STEPS)[number],
): void {
  const payload = SmokeSseEventSchema.parse({
    id: String(stepInfo.step),
    step: stepInfo.step,
    type: stepInfo.type,
    message: stepInfo.message,
    timestamp: new Date().toISOString(),
  });

  res.write(`id: ${payload.id}\n`);
  res.write(`event: ${payload.type}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

export function createSmokeSseRouter(options: SmokeSseOptions = {}): Router {
  const router = Router();
  const heartbeatIntervalMs =
    options.heartbeatIntervalMs ?? SSE_HEARTBEAT_INTERVAL_MS;

  router.get('/smoke/sse', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const lastEventId = parseLastEventId(req.header('last-event-id'));
    const intervalMs = parseIntervalMs(req.query.intervalMs);
    const pendingSteps = SMOKE_STEPS.filter((item) => item.step > lastEventId);

    if (pendingSteps.length === 0) {
      res.end();
      return;
    }

    let closed = false;
    let index = 0;
    let stepTimer: NodeJS.Timeout | null = null;

    const heartbeatTimer = setInterval(() => {
      if (!closed && !res.writableEnded) {
        res.write(': ping\n\n');
      }
    }, heartbeatIntervalMs);

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeatTimer);
      if (stepTimer) {
        clearTimeout(stepTimer);
        stepTimer = null;
      }
    };

    req.on('close', cleanup);

    const emitNext = (): void => {
      if (closed || res.writableEnded) return;
      const nextStep = pendingSteps[index];
      if (!nextStep) {
        cleanup();
        res.end();
        return;
      }

      writeSmokeEvent(res, nextStep);
      index += 1;

      if (index >= pendingSteps.length) {
        cleanup();
        res.end();
        return;
      }

      stepTimer = setTimeout(emitNext, intervalMs);
    };

    emitNext();
  });

  return router;
}
