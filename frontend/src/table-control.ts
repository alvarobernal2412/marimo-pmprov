// Table control: a provider in the kernel (the chat's agent, say) asks the page to set a marimo table's view, add chart tabs or read
// the state, through `table_requests`; the page hands each request to a patched marimo as a window event and sends marimo's reply
// back through `table_reply`. The patched marimo's contract (window events `marimo:table-view`, `marimo:chart-tabs`,
// `marimo:table-state`, the reply event `marimo:table-reply`, the presence check `window.__marimoTableControl?.version === 1`) is
// documented at the top of marimo's data-table/external-control.ts. The logic is plain functions over a window-like object, tested
// with `npm test`; `armTableControl` wires it to the widget model. A page without the patch answers "unavailable" at once.
import { RequestQueue } from "./chat-requests";

export interface TableRequest {
  id: string;
  kind: "view" | "chart_tabs" | "state";
  detail: Record<string, unknown>;
  timeoutMs: number;
  created?: number; // when the kernel made it (ms since the epoch)
}

export const EVENT_OF_KIND = {
  view: "marimo:table-view",
  chart_tabs: "marimo:chart-tabs",
  state: "marimo:table-state",
} as const;
export const REPLY_EVENT = "marimo:table-reply";
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const SEEN_MAX = 500;
/** A request older than this when the page first looks at the trait was made for a page that has gone: it is not replayed. */
export const STALE_MS = 3000;

export interface Reply {
  id: string;
  phase: "ack" | "unavailable" | "result";
  detail?: unknown;
}

/** The request in a `table_requests` entry, or null when it is not one (the kernel validated it; the page still does not trust it). */
export function parseTableRequest(raw: unknown): TableRequest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id || typeof r.kind !== "string" || !Object.prototype.hasOwnProperty.call(EVENT_OF_KIND, r.kind)) return null;
  if (typeof r.detail !== "object" || r.detail === null || Array.isArray(r.detail)) return null;
  const asked = typeof r.timeoutMs === "number" && Number.isFinite(r.timeoutMs) ? r.timeoutMs : DEFAULT_TIMEOUT_MS;
  return { id: r.id, kind: r.kind as TableRequest["kind"], detail: r.detail as Record<string, unknown>, timeoutMs: Math.min(Math.max(asked, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS), ...(typeof r.created === "number" && Number.isFinite(r.created) ? { created: r.created } : {}) };
}

/** Whether a request is too old to be run by a page that has just started looking (no creation time: not stale). */
export function isStale(request: TableRequest, now: number, maxAge = STALE_MS): boolean {
  return request.created !== undefined && now - request.created > maxAge;
}

/** Whether the table control of a patched marimo is on this page. */
export function hasTableControl(win: { __marimoTableControl?: { version?: number } }): boolean {
  return win.__marimoTableControl?.version === 1;
}

/** Ids already handled by this page, bounded. `claim` is true the first time an id is seen, so a request is dispatched once per page
 * however many mounts of the widget (or re-renders) see it. */
export class SeenIds {
  private ids = new Set<string>();
  claim(id: string): boolean {
    if (this.ids.has(id)) return false;
    this.ids.add(id);
    while (this.ids.size > SEEN_MAX) this.ids.delete(this.ids.values().next().value as string);
    return true;
  }
}

export interface WindowLike {
  __marimoTableControl?: { version?: number };
  addEventListener(name: string, listener: (event: Event) => void): void;
  removeEventListener(name: string, listener: (event: Event) => void): void;
  dispatchEvent(event: Event): boolean;
}
export interface Clock {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}
const realClock: Clock = { set: (cb, ms) => setTimeout(cb, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

let counter = 0;

/**
 * Carry out one request on this page: "unavailable" at once without a patched marimo; otherwise an ack, the window event with a fresh
 * requestId, and the matching `marimo:table-reply` (or a "timeout" error reply when none comes in `timeoutMs`) as the result.
 * Returns a function that gives up (removes the listener and the timer).
 */
export function runTableRequest(request: TableRequest, win: WindowLike, send: (reply: Reply) => void, clock: Clock = realClock): () => void {
  if (!hasTableControl(win)) {
    send({ id: request.id, phase: "unavailable" });
    return () => undefined;
  }
  counter += 1;
  const requestId = `pw-${Date.now().toString(36)}-${counter}`;
  let timer: unknown = null;
  const finish = (detail: unknown) => {
    win.removeEventListener(REPLY_EVENT, onReply);
    if (timer !== null) clock.clear(timer);
    timer = null;
    send({ id: request.id, phase: "result", detail });
  };
  function onReply(event: Event) {
    const detail = (event as CustomEvent).detail as { requestId?: unknown } | null;
    if (!detail || detail.requestId !== requestId) return;
    finish(detail);
  }
  win.addEventListener(REPLY_EVENT, onReply);
  timer = clock.set(() => finish({ ok: false, error: "timeout" }), request.timeoutMs);
  send({ id: request.id, phase: "ack" });
  try {
    win.dispatchEvent(new CustomEvent(EVENT_OF_KIND[request.kind], { detail: { ...request.detail, requestId } }));
  } catch (error) {
    finish({ ok: false, error: `the page could not send the request (${error instanceof Error ? error.name : "error"})` });
  }
  return () => {
    win.removeEventListener(REPLY_EVENT, onReply);
    if (timer !== null) clock.clear(timer);
    timer = null;
  };
}

interface TableModel {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  save_changes(): void;
  on(event: string, callback: () => void): void;
}

// one page, one set: the widget is mounted twice in some layouts and both mounts see the same model
const seen = new SeenIds();
// `table_reply` is one slot: replies go through a queue that hands them over one at a time
const replies = new RequestQueue<TableModel>((model, payload) => {
  model.set("table_reply", payload);
  model.save_changes();
});

/** Answer the requests of the kernel's `table_requests` trait (each id once per page). Returns a function that stops listening. */
export function armTableControl(model: TableModel, panelRoot: HTMLElement): () => void {
  let live = true;
  let first = true; // the first look: what is already there was asked of an earlier page (or of this one before a reload)
  const handle = () => {
    if (!live) return;
    if (!panelRoot.isConnected) {
      live = false;
      return;
    }
    const list = model.get("table_requests");
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const request = parseTableRequest(raw);
      if (!request || !seen.claim(request.id)) continue;
      if (first && isStale(request, Date.now())) continue;
      runTableRequest(request, window as unknown as WindowLike, (reply) => replies.push(model, { ...reply }));
    }
    first = false;
  };
  model.on("change:table_requests", handle);
  handle();
  return () => {
    live = false;
  };
}
