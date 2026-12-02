export type QueueRunHandler = (runId: string) => Promise<void>;

export const DEFAULT_PIPELINE_CONCURRENCY = 5;

export interface PipelineQueueOptions {
  /** Maximum number of concurrent run workers (defaults to 1). */
  concurrency?: number;
}

export interface QueueSnapshot {
  activeRunId: string | null;
  queuedRunIds: string[];
}

/**
 * Single-concurrency FIFO mutex for serializing critical sections without polling.
 */
export class AsyncMutex {
  private locked = false;
  private readonly waiters: Array<() => void> = [];

  async runExclusive<T>(fn: () => T | Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (!this.locked) {
      this.locked = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) {
      next();
    } else {
      this.locked = false;
    }
  }
}

/**
 * Bounded-concurrency FIFO queue ensuring deterministic run scheduling and deduplication.
 * Defaults to concurrency = 1 for backwards compatibility; supports concurrent execution when configured.
 */
export class PipelineQueue {
  private readonly pending: string[] = [];
  private readonly knownIds = new Set<string>();
  private readonly activeRunIds = new Set<string>();
  private readonly concurrency: number;
  private activeWorkers = 0;
  private pumpScheduled = false;
  private closed = false;
  private readonly idleWaiters: Array<() => void> = [];
  private readonly executeRun: QueueRunHandler;

  constructor(executeRun: QueueRunHandler, options: PipelineQueueOptions = {}) {
    this.executeRun = executeRun;
    const requested = options.concurrency ?? 1;
    this.concurrency = Number.isFinite(requested)
      ? Math.max(1, Math.floor(requested))
      : 1;
  }

  /**
   * Enqueue a run ID if not closed and not already active or queued. Returns false otherwise.
   */
  enqueue(runId: string): boolean {
    if (this.closed || this.hasRun(runId)) {
      return false;
    }
    this.knownIds.add(runId);
    this.pending.push(runId);
    this.schedulePump();
    return true;
  }

  /**
   * Stop accepting new enqueues during server shutdown while allowing active/pending work to drain.
   */
  close(): void {
    this.closed = true;
  }

  /**
   * Alias for close() for callers explicitly shutting down job intake.
   */
  rejectNewEnqueues(): void {
    this.close();
  }

  isClosed(): boolean {
    return this.closed;
  }

  hasRun(runId: string): boolean {
    return this.activeRunIds.has(runId) || this.knownIds.has(runId);
  }

  hasPendingOrActive(): boolean {
    return (
      this.activeRunIds.size > 0 ||
      this.pending.length > 0 ||
      this.activeWorkers > 0 ||
      this.pumpScheduled
    );
  }

  getSnapshot(): QueueSnapshot {
    const firstActive = this.activeRunIds.values().next().value;
    return {
      activeRunId: firstActive ?? null,
      queuedRunIds: [...this.pending],
    };
  }

  /**
   * Wait for all active and pending runs to finish, optionally bounded by timeoutMs.
   * Returns true if the queue drained cleanly, or false if timeoutMs elapsed first.
   */
  waitForIdle(timeoutMs?: number): Promise<boolean> {
    if (!this.hasPendingOrActive()) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;

      const finish = (drained: boolean): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        resolve(drained);
      };

      const onIdle = (): void => {
        finish(true);
      };

      this.idleWaiters.push(onIdle);

      if (timeoutMs !== undefined && Number.isFinite(timeoutMs)) {
        const clampedMs = Math.max(0, Math.floor(timeoutMs));
        timer = setTimeout(() => {
          const idx = this.idleWaiters.indexOf(onIdle);
          if (idx !== -1) {
            this.idleWaiters.splice(idx, 1);
          }
          finish(false);
        }, clampedMs);
        timer.unref();
      }
    });
  }

  private schedulePump(): void {
    if (this.pumpScheduled || this.activeWorkers >= this.concurrency) {
      return;
    }
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      this.spawnWorkers();
    });
  }

  private notifyIdleIfEmpty(): void {
    if (!this.hasPendingOrActive()) {
      const waiters = this.idleWaiters.splice(0);
      for (const resolve of waiters) {
        resolve();
      }
    }
  }

  private spawnWorkers(): void {
    while (this.activeWorkers < this.concurrency && this.pending.length > 0) {
      this.activeWorkers += 1;
      void this.runWorker();
    }
    this.notifyIdleIfEmpty();
  }

  private async runWorker(): Promise<void> {
    try {
      while (this.pending.length > 0) {
        const nextId = this.pending.shift();
        if (!nextId) {
          continue;
        }
        this.knownIds.delete(nextId);
        this.activeRunIds.add(nextId);

        try {
          await this.executeRun(nextId);
        } catch (err) {
          console.error(
            `[volt] Unhandled pipeline runner error for run ${nextId}: ${err instanceof Error ? err.message : 'unknown error'}`,
          );
        } finally {
          this.activeRunIds.delete(nextId);
        }
      }
    } finally {
      this.activeWorkers -= 1;
      if (this.pending.length > 0) {
        this.schedulePump();
      } else {
        this.notifyIdleIfEmpty();
      }
    }
  }
}
