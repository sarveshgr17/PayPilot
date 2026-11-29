export type QueueRunHandler = (runId: string) => Promise<void>;

export interface QueueSnapshot {
  activeRunId: string | null;
  queuedRunIds: string[];
}

/**
 * Global single-concurrency FIFO queue ensuring deterministic sequential ledger execution.
 */
export class PipelineQueue {
  private readonly pending: string[] = [];
  private readonly knownIds = new Set<string>();
  private activeRunId: string | null = null;
  private draining = false;
  private drainScheduled = false;
  private idleWaiters: Array<() => void> = [];
  private readonly executeRun: QueueRunHandler;

  constructor(executeRun: QueueRunHandler) {
    this.executeRun = executeRun;
  }

  /**
   * Enqueue a run ID if not already active or queued. Returns false on duplicate enqueue.
   */
  enqueue(runId: string): boolean {
    if (this.activeRunId === runId || this.knownIds.has(runId)) {
      return false;
    }
    this.knownIds.add(runId);
    this.pending.push(runId);
    this.scheduleDrain();
    return true;
  }

  hasPendingOrActive(): boolean {
    return this.activeRunId !== null || this.pending.length > 0 || this.draining;
  }

  getSnapshot(): QueueSnapshot {
    return {
      activeRunId: this.activeRunId,
      queuedRunIds: [...this.pending],
    };
  }

  waitForIdle(): Promise<void> {
    if (!this.hasPendingOrActive()) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  private scheduleDrain(): void {
    if (this.draining || this.drainScheduled) {
      return;
    }
    this.drainScheduled = true;
    queueMicrotask(() => {
      this.drainScheduled = false;
      void this.drain();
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

  private async drain(): Promise<void> {
    if (this.draining) {
      return;
    }
    this.draining = true;

    try {
      while (this.pending.length > 0) {
        const nextId = this.pending.shift();
        if (!nextId) {
          continue;
        }
        this.knownIds.delete(nextId);
        this.activeRunId = nextId;

        try {
          await this.executeRun(nextId);
        } catch (err) {
          console.error(
            `[paypilot] Unhandled pipeline runner error for run ${nextId}: ${err instanceof Error ? err.message : 'unknown error'}`,
          );
        } finally {
          this.activeRunId = null;
        }
      }
    } finally {
      this.draining = false;
      if (this.pending.length > 0) {
        this.scheduleDrain();
      } else {
        this.notifyIdleIfEmpty();
      }
    }
  }
}
