// Central per-host rate limiter. Calls start at least `gapMs` apart and run one at a time, or up to `slots` at once
// (v0.8.6, Dexscreener: one slow answer must not hold up the rest). One slot is kept for "high" tasks, so a scan can
// never fill them all. An HTTP 429 pauses the whole queue for `pauseOn429Ms`. "high" priority tasks (the page the user is looking at)
// go ahead of "mid" ones (the scan's held trades, v0.8.4), and those ahead of "low" ones (the rest of the scan).

import { HttpError } from './http';

export type Priority = 'high' | 'mid' | 'low';
const RANK: Record<Priority, number> = { high: 0, mid: 1, low: 2 };

interface Task {
  fn: () => Promise<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  priority: Priority;
  key?: string;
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
  private pumping = false;
  private active = 0;
  private busy = false;
  /** fires when the queue goes busy (true) / idle (false) — used for SW keep-alive */
  onBusyChange?: (busy: boolean) => void;

  constructor(
    readonly name: string,
    private readonly gapMs: number,
    private readonly pauseOn429Ms = 0,
    private readonly clock: QueueClock = realClock,
    private readonly slots = 1,
  ) {}

  get pending(): number {
    return this.tasks.length;
  }

  /** ms until the queue will accept its next call (for UI hints) */
  get waitMs(): number {
    return Math.max(0, this.nextAt - this.clock.now(), this.pauseUntil - this.clock.now());
  }

  run<T>(fn: () => Promise<T>, priority: Priority = 'low', key?: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.insert({ fn, resolve: resolve as (v: unknown) => void, reject, priority, key });
      void this.pump();
    });
  }

  /** a waiting task is wanted sooner (v0.8.6): the page now on screen asks for what a scan or a hidden tab queued */
  raise(key: string, priority: Priority): void {
    const i = this.tasks.findIndex((t) => t.key === key && RANK[t.priority] > RANK[priority]);
    if (i < 0) return;
    const [task] = this.tasks.splice(i, 1);
    this.insert({ ...task, priority });
    void this.pump();
  }

  private insert(task: Task): void {
    const after = this.tasks.findIndex((t) => RANK[t.priority] > RANK[task.priority]);
    if (after === -1) this.tasks.push(task);
    else this.tasks.splice(after, 0, task);
  }

  /** may the first waiting task (the most urgent one) start now? */
  private free(): boolean {
    const t = this.tasks[0];
    if (!t || this.active >= this.slots) return false;
    return this.slots === 1 || t.priority === 'high' || this.active < this.slots - 1;
  }

  private setBusy(): void {
    const b = this.active > 0 || this.tasks.length > 0;
    if (b === this.busy) return;
    this.busy = b;
    this.onBusyChange?.(b);
  }

  private async pump(): Promise<void> {
    this.setBusy();
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.free()) {
        const due = Math.max(this.nextAt, this.pauseUntil);
        const wait = due - this.clock.now();
        if (wait > 0) {
          await this.clock.sleep(wait);
          // a 429 of a running task paused the queue meanwhile, or a slot went
          if (Math.max(this.nextAt, this.pauseUntil) > due || !this.free()) continue;
        }
        this.nextAt = this.clock.now() + this.gapMs;
        this.active++;
        void this.start(this.tasks.shift()!); // read after sleeping: a more urgent task may have arrived
      }
    } finally {
      this.pumping = false;
    }
  }

  private async start(task: Task): Promise<void> {
    try {
      task.resolve(await task.fn());
    } catch (e) {
      if (e instanceof HttpError && e.status === 429) {
        // honour Retry-After when it asks for longer, capped at 5 minutes
        const ms = Math.min(5 * 60_000, Math.max(this.pauseOn429Ms, e.retryAfterMs ?? 0));
        this.pauseUntil = Math.max(this.pauseUntil, this.clock.now() + ms);
      }
      task.reject(e);
    } finally {
      this.active--;
      void this.pump();
    }
  }
}
