// Central per-host rate limiter. Calls run one at a time, at least `gapMs` apart;
// an HTTP 429 pauses the whole queue for `pauseOn429Ms`. "high" priority tasks (the page the user is looking at)
// go ahead of "mid" ones (the scan's held trades, v0.8.4), and those ahead of "low" ones (the rest of the scan).

import { HttpError } from './http';

export type Priority = 'high' | 'mid' | 'low';
const RANK: Record<Priority, number> = { high: 0, mid: 1, low: 2 };

interface Task {
  fn: () => Promise<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  priority: Priority;
}

export interface QueueClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}
const realClock: QueueClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export class RateQueue {
  private tasks: Task[] = [];
  private nextAt = 0;
  private pauseUntil = 0;
  private running = false;
  /** fires when the queue goes busy (true) / idle (false) — used for SW keep-alive */
  onBusyChange?: (busy: boolean) => void;

  constructor(
    readonly name: string,
    private readonly gapMs: number,
    private readonly pauseOn429Ms = 0,
    private readonly clock: QueueClock = realClock,
  ) {}

  get pending(): number {
    return this.tasks.length;
  }

  /** ms until the queue will accept its next call (for UI hints) */
  get waitMs(): number {
    return Math.max(0, this.nextAt - this.clock.now(), this.pauseUntil - this.clock.now());
  }

  run<T>(fn: () => Promise<T>, priority: Priority = 'low'): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const task: Task = { fn, resolve: resolve as (v: unknown) => void, reject, priority };
      const after = this.tasks.findIndex((t) => RANK[t.priority] > RANK[priority]);
      if (after === -1) this.tasks.push(task);
      else this.tasks.splice(after, 0, task);
      void this.pump();
    });
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.onBusyChange?.(true);
    try {
      while (this.tasks.length) {
        const wait = Math.max(this.nextAt, this.pauseUntil) - this.clock.now();
        if (wait > 0) await this.clock.sleep(wait);
        const task = this.tasks.shift()!; // re-read after sleeping: a high-priority task may have arrived
        this.nextAt = this.clock.now() + this.gapMs;
        try {
          task.resolve(await task.fn());
        } catch (e) {
          if (e instanceof HttpError && e.status === 429) {
            // honour Retry-After when it asks for longer, capped at 5 minutes
            const ms = Math.min(5 * 60_000, Math.max(this.pauseOn429Ms, e.retryAfterMs ?? 0));
            this.pauseUntil = Math.max(this.pauseUntil, this.clock.now() + ms);
          }
          task.reject(e);
        }
      }
    } finally {
      this.running = false;
      this.onBusyChange?.(false);
    }
  }
}
