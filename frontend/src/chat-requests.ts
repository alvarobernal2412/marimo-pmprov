// `chat_request` is one slot: two values set in the same tick reach the kernel as one. Every request of the page therefore goes through
// this queue, which hands them over one at a time with a pause between, in order. Consecutive `framing` requests that have not been sent
// yet are collapsed to the last (it carries the whole text); no other kind is. The logic is a small class with an injectable clock (tested
// with `npm test`); `sendChatRequest` is the queue the drawer and the inspector share.

export const REQUEST_GAP_MS = 40;

export interface Timers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

interface Queued<T> {
  target: T;
  payload: { kind?: unknown } & Record<string, unknown>;
}

export class RequestQueue<T> {
  private queue: Queued<T>[] = [];
  private timer: unknown = null;

  constructor(
    private readonly deliver: (target: T, payload: Queued<T>["payload"]) => void,
    private readonly timers: Timers = { set: (cb, ms) => setTimeout(cb, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
    private readonly gap = REQUEST_GAP_MS,
  ) {}

  push(target: T, payload: Queued<T>["payload"]): void {
    if (this.timer === null) {
      this.deliver(target, payload); // nothing is waiting: it goes at once
      this.arm();
      return;
    }
    const last = this.queue[this.queue.length - 1];
    if (payload.kind === "framing" && last && last.target === target && last.payload.kind === "framing") this.queue[this.queue.length - 1] = { target, payload };
    else this.queue.push({ target, payload });
  }

  // What is left goes now, in order (the drawer is going away)
  flush(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    for (const next of this.queue.splice(0)) this.deliver(next.target, next.payload);
  }

  get waiting(): number {
    return this.queue.length;
  }

  private arm(): void {
    this.timer = this.timers.set(() => {
      this.timer = null;
      const next = this.queue.shift();
      if (!next) return;
      this.deliver(next.target, next.payload);
      this.arm();
    }, this.gap);
  }
}

interface RequestModel {
  set(key: string, value: unknown): void;
  save_changes(): void;
}

export const chatRequests = new RequestQueue<RequestModel>((model, payload) => {
  model.set("chat_request", payload);
  model.save_changes();
});

export function sendChatRequest(model: RequestModel, payload: { id: string; kind: string } & Record<string, unknown>): void {
  chatRequests.push(model, payload);
}
