// Content-script side of the page-script channel (see src/shared/pageProtocol.ts).
import { PAGE_ORIGIN } from './anchors';
import { CHANNEL, isPageMessage, type PageOp } from '../shared/pageProtocol';

export class PageBridge {
  private pending = new Map<string, { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>();
  private listeners: (() => void)[] = [];
  private seq = 0;
  private readonly prefix = Math.random().toString(36).slice(2);

  constructor(private win: Window = window) {
    win.addEventListener('message', this.onMessage);
  }

  private onMessage = (ev: MessageEvent): void => {
    const m: unknown = ev.data;
    if (!isPageMessage(m) || ev.origin !== PAGE_ORIGIN) return;
    if (m.kind === 'evt') {
      if (m.type === 'chart-changed') this.listeners.forEach((f) => f());
      return;
    }
    if (m.kind !== 'res') return;
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.data);
    else p.reject(new Error(typeof m.error === 'string' ? m.error.slice(0, 200) : 'page error'));
  };

  call<T>(req: PageOp, timeoutMs = 4000): Promise<T> {
    const id = `${this.prefix}-${++this.seq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('page script did not answer'));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.win.postMessage({ ch: CHANNEL, kind: 'req', id, req }, PAGE_ORIGIN);
    });
  }

  onChartChanged(f: () => void): void {
    this.listeners.push(f);
  }

  destroy(): void {
    this.win.removeEventListener('message', this.onMessage);
    for (const p of this.pending.values()) clearTimeout(p.timer);
    this.pending.clear();
    this.listeners = [];
  }
}
