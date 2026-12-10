// Puts the charts the history recorded back into each table, live, through the patched marimo's table channel (see the top of
// table-control.ts): no page reload and no localStorage write. The host map (`artifact_map`) says which table (`objectId`) holds
// which named artifact, and `charts_by_name` holds the recorded Visualize tabs per name. A table marimo has not mounted yet is asked
// again on the next run. Without the table control this does nothing.
import type { BuilderTab } from "./chart-restore";
import { type HostEntry, parseHostMap } from "./host-tags";
import { hasTableControl, runTableRequest, type Clock, type Reply, type WindowLike } from "./table-control";

/** The recorded tabs whose `tabName` is not among `present`, in recorded order. */
export function tabsToAdd(recorded: BuilderTab[], present: { tabName?: string }[]): BuilderTab[] {
  const have = new Set(present.map((t) => t?.tabName));
  return recorded.filter((t) => !have.has(t.tabName));
}

/**
 * The key marimo saved this table's tabs under: the table's own `object-id` when the saved entries have it or have no entry for the
 * cell, else the cell id (the legacy per-cell entry, which the patched marimo reads as a fallback). In stock marimo only the cell
 * entry exists, so this gives the cell id as before.
 */
export function storageKeyOf(objectId: string | null, cellId: string | null, saved: Map<string, unknown>): string | null {
  if (objectId && (saved.has(objectId) || !cellId || !saved.has(cellId))) return objectId;
  return cellId;
}

/** After this many failed appends for one (name, table) the page gives up on it (a table not mounted yet is not a failure). */
export const MAX_FAILED_APPENDS = 3;

interface Answer {
  ok?: boolean;
  tabs?: { tabName?: string }[];
  error?: string;
}

export class LiveRestore {
  private done = new Set<string>();
  private busy = new Set<string>();
  private failed = new Map<string, number>(); // failed appends per pair
  constructor(private win: WindowLike, private timeoutMs = 5000, private clock?: Clock, private maxFailures = MAX_FAILED_APPENDS) {}

  private ask(kind: "state" | "chart_tabs", detail: Record<string, unknown>): Promise<Answer> {
    return new Promise((resolve) => {
      runTableRequest(
        { id: "live-restore", kind, detail, timeoutMs: this.timeoutMs },
        this.win,
        (reply: Reply) => {
          if (reply.phase === "unavailable") resolve({ ok: false, error: "unavailable" });
          else if (reply.phase === "result") resolve((reply.detail ?? { ok: false }) as Answer);
        },
        this.clock,
      );
    });
  }

  /** Restores what each named table lacks; returns the names it restored on this run. */
  async run(entries: HostEntry[], chartsByName: Record<string, BuilderTab[]>): Promise<string[]> {
    if (!hasTableControl(this.win)) return [];
    const restored: string[] = [];
    await Promise.all(
      entries.map(async (entry) => {
        const recorded = chartsByName?.[entry.name];
        const table = entry.objectId;
        if (!table || !Array.isArray(recorded) || !recorded.length) return;
        const pair = `${entry.name}\u0000${table}`;
        if (this.done.has(pair) || this.busy.has(table) || (this.failed.get(pair) ?? 0) >= this.maxFailures) return;
        this.busy.add(table);
        try {
          const state = await this.ask("state", { table });
          if (!state.ok) return; // not mounted yet: next run
          const missing = tabsToAdd(recorded, Array.isArray(state.tabs) ? state.tabs : []);
          if (missing.length) {
            const added = await this.ask("chart_tabs", { table, mode: "append", select: false, tabs: missing });
            if (!added.ok) {
              this.failed.set(pair, (this.failed.get(pair) ?? 0) + 1);
              return;
            }
          }
          this.done.add(pair);
          restored.push(entry.name);
        } finally {
          this.busy.delete(table);
        }
      }),
    );
    return restored;
  }
}

type LiveModel = { get(key: string): unknown; on(event: string, callback: () => void): void };
// one page, one restorer: the widget is mounted twice in some layouts
const restorers = new WeakMap<object, LiveRestore>();

/** Runs on `change:artifact_map`, `change:charts_by_name` and every `everyMs`, only while `host_names` is on. Returns a stop function. */
export function armLiveRestore(model: LiveModel, win: WindowLike, panelRoot?: HTMLElement, everyMs = 1000): () => void {
  let restorer = restorers.get(win);
  if (!restorer) restorers.set(win, (restorer = new LiveRestore(win)));
  const lr = restorer;
  const update = () => {
    if (!model.get("host_names")) return;
    const charts = model.get("charts_by_name");
    if (!charts || typeof charts !== "object") return;
    void lr.run(parseHostMap(model.get("artifact_map")), charts as Record<string, BuilderTab[]>).catch(() => undefined);
  };
  update();
  model.on("change:artifact_map", update);
  model.on("change:charts_by_name", update);
  const timer = setInterval(() => {
    if (panelRoot && !panelRoot.isConnected) return clearInterval(timer);
    update();
  }, everyMs);
  return () => clearInterval(timer);
}
