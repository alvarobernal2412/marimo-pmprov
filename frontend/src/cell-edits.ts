// Marks on the cells the agent changed (marimo edit mode): a banner above the cell's code says "Edited by the agent" with a compact
// diff, or "Added by the agent", and offers Keep and Undo; the cell gets a thin accent bar on its left edge while the edit is pending.
// The banner lives in the page's cell element but in its own shadow root, so its styles do not reach marimo and marimo's do not
// reach it. A MutationObserver (as in cell-locks.ts) re-attaches it when marimo re-renders the cell and removes it when the entry
// leaves `cell_edits`. Started and stopped by the chat drawer's owner, so a panel mounted twice still has one banner per cell.
// Nothing is drawn where the page has no code editor (app mode). Text goes in through textContent only. The diff is line-diff.ts.
import { compactDiff, lineDiff } from "./line-diff";

export interface CellEdit {
  cell_id: string;
  kind: "edited" | "added";
  before: string;
  after: string;
}

export interface CellEditsOptions {
  edits(): CellEdit[];
  // true while the agent works: Keep and Undo wait
  busy(): boolean;
  dark(): boolean;
  onDecision(kind: "edit_keep" | "edit_undo", cellId: string): void;
}

export interface CellEditMarks {
  refresh(): void;
  stop(): void;
}

const ATTR = "data-pmprov-edit";
const ACCENT = "#2563EB";
const BAR = `inset 3px 0 0 0 ${ACCENT}`;

const STYLES = `
.banner { --bg:#F8FAFF; --fg:#1F2328; --muted:#6B7280; --line:#D6E0F5; --accent:${ACCENT}; --accent-fg:#FFFFFF; --surface:#EEF2FB;
  --add-bg:#E6F6EA; --add-fg:#116329; --del-bg:#FDECEA; --del-fg:#B42318;
  box-sizing: border-box; margin: 0 0 8px; padding: 8px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); color: var(--fg);
  font: 13px/1.5 ui-sans-serif, system-ui, sans-serif; }
.banner[data-theme="dark"] { --bg:#1E2430; --fg:#E8EAED; --muted:#9AA0A6; --line:#34405A; --accent:#7AA7FF; --accent-fg:#0B1220; --surface:#262D3B;
  --add-bg:#16301F; --add-fg:#7EE2A1; --del-bg:#3A1C1A; --del-fg:#FDA29B; }
/* the cell's lock button sits at its top-left corner (4 px, 16 px wide): the header starts clear of it */
.head { display: flex; align-items: center; gap: 8px; padding-left: 16px; }
.title { flex: 1 1 auto; font-weight: 600; }
button { font: inherit; padding: 2px 12px; border: none; border-radius: 6px; background: var(--surface); color: var(--fg); cursor: pointer; }
button:hover:not(:disabled) { filter: brightness(0.95); }
button.keep { background: var(--accent); color: var(--accent-fg); }
button:disabled { opacity: 0.45; cursor: default; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.diff { margin-top: 8px; max-height: 216px; overflow-x: hidden; overflow-y: auto; border-radius: 6px; background: var(--surface);
  font: 12px/18px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.row { display: flex; padding-right: 8px; }
.row .sign { flex: 0 0 24px; text-align: center; user-select: none; }
.row .text { min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.row.add { background: var(--add-bg); color: var(--add-fg); }
.row.del { background: var(--del-bg); color: var(--del-fg); }
.row.gap { color: var(--muted); font-style: italic; padding-left: 24px; }
`;

function banner(edit: CellEdit, busy: boolean, dark: boolean, decide: (kind: "edit_keep" | "edit_undo") => void): HTMLElement {
  const box = document.createElement("div");
  box.className = "banner";
  box.dataset.theme = dark ? "dark" : "light";
  const head = document.createElement("div");
  head.className = "head";
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = edit.kind === "added" ? "Added by the agent" : "Edited by the agent";
  const make = (label: string, className: string, kind: "edit_keep" | "edit_undo"): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = className;
    b.textContent = label;
    b.disabled = busy;
    b.title = busy ? "The agent is working" : label === "Keep" ? "Keep the agent's code" : "Put the previous code back";
    b.addEventListener("click", () => decide(kind));
    return b;
  };
  head.append(title, make("Keep", "keep", "edit_keep"), make("Undo", "undo", "edit_undo"));
  box.appendChild(head);
  if (edit.kind === "edited") {
    const diff = document.createElement("div");
    diff.className = "diff";
    diff.setAttribute("role", "group");
    diff.setAttribute("aria-label", "What the agent changed");
    for (const row of compactDiff(lineDiff(edit.before, edit.after))) {
      const line = document.createElement("div");
      const sign = document.createElement("span");
      sign.className = "sign";
      const text = document.createElement("span");
      text.className = "text";
      if (row.kind === "gap") {
        line.className = "row gap";
        text.textContent = `${row.count} unchanged ${row.count === 1 ? "line" : "lines"}`;
        line.appendChild(text);
      } else {
        line.className = `row ${row.kind}`;
        sign.textContent = row.kind === "add" ? "+" : row.kind === "del" ? "-" : "";
        text.textContent = row.text;
        line.append(sign, text);
      }
      diff.appendChild(line);
    }
    box.appendChild(diff);
  }
  return box;
}

interface Mark {
  cell: HTMLElement;
  host: HTMLElement;
  sig: string;
  barred: boolean;
  previousShadow: string;
}

export function startCellEdits(options: CellEditsOptions): CellEditMarks {
  const marks = new Map<string, Mark>();
  let stopped = false;
  let scheduled = false;

  function drop(id: string): void {
    const mark = marks.get(id);
    if (!mark) return;
    mark.host.remove();
    if (mark.barred) mark.cell.style.boxShadow = mark.previousShadow;
    marks.delete(id);
  }

  function sync(): void {
    scheduled = false;
    if (stopped) return;
    const edits = options.edits();
    const wanted = new Map(edits.map((e) => [e.cell_id, e]));
    for (const id of [...marks.keys()]) if (!wanted.has(id)) drop(id);
    if (!document.querySelector(".cm-editor")) {
      for (const id of [...marks.keys()]) drop(id); // no editor on the page: app mode
      return;
    }
    const busy = options.busy();
    const dark = options.dark();
    for (const [id, edit] of wanted) {
      const cell = document.querySelector<HTMLElement>(`.marimo-cell[data-cell-id="${CSS.escape(id)}"]`);
      let mark = marks.get(id);
      if (mark && mark.cell !== cell) {
        drop(id); // marimo made a new element for the cell
        mark = undefined;
      }
      if (!cell) continue;
      const sig = JSON.stringify([edit.kind, edit.before, edit.after, busy, dark]);
      if (!mark) {
        const host = document.createElement("div");
        host.setAttribute(ATTR, id);
        host.attachShadow({ mode: "open" });
        mark = { cell, host, sig: "", barred: false, previousShadow: cell.style.boxShadow };
        marks.set(id, mark);
      }
      if (mark.sig !== sig) {
        mark.sig = sig;
        const root = mark.host.shadowRoot!;
        root.textContent = "";
        const style = document.createElement("style");
        style.textContent = STYLES;
        root.append(style, banner(edit, busy, dark, (kind) => options.onDecision(kind, id)));
      }
      if (mark.host.parentElement !== cell) cell.insertBefore(mark.host, cell.firstChild);
      if (!mark.barred) {
        mark.barred = true;
        mark.previousShadow = cell.style.boxShadow;
        cell.style.boxShadow = cell.style.boxShadow ? `${BAR}, ${cell.style.boxShadow}` : BAR;
      }
    }
  }
  function schedule(): void {
    if (scheduled || stopped) return;
    scheduled = true;
    requestAnimationFrame(sync);
  }

  const observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true });
  sync();

  return {
    refresh: sync,
    stop() {
      if (stopped) return;
      stopped = true;
      observer.disconnect();
      for (const id of [...marks.keys()]) drop(id);
      document.querySelectorAll(`[${ATTR}]`).forEach((n) => n.remove());
    },
  };
}
