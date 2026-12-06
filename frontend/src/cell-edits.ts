// Marks on the cells the agent changed (marimo edit mode): a banner above the cell's code says "Edited by the agent" with a compact
// diff, or "Added by the agent", and offers Keep and Undo (Undo first asks for an optional reason, in a field of the banner); the cell gets a thin accent bar on its left edge while the edit is pending.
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
  // `reason` is the analyst's words for an undo ("" when she gave none)
  onDecision(kind: "edit_keep" | "edit_undo", cellId: string, reason?: string): void;
}

export const REASON_MAX_CHARS = 500;

// What the analyst typed as the reason for an undo: trimmed and kept to a sane length
export function cleanReason(text: string): string {
  return text.trim().slice(0, REASON_MAX_CHARS);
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
.ask { display: flex; align-items: center; gap: 8px; margin-top: 8px; padding-left: 16px; }
.ask input { flex: 1 1 auto; min-width: 0; font: inherit; padding: 2px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--fg); }
.ask input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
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

// What the banner asks of the analyst while an Undo is being confirmed: the reason typed so far
interface Asking {
  text: string;
}

interface BannerActions {
  keep(): void;
  // the first click on Undo: show the reason field
  askUndo(): void;
  cancelUndo(): void;
  undo(reason: string): void;
  typed(text: string): void;
}

// `sent`: the Undo was asked for, so the row waits for the provider (a second Enter or click must not send a second request)
function banner(edit: CellEdit, busy: boolean, dark: boolean, asking: Asking | null, sent: boolean, actions: BannerActions): HTMLElement {
  const box = document.createElement("div");
  box.className = "banner";
  box.dataset.theme = dark ? "dark" : "light";
  const head = document.createElement("div");
  head.className = "head";
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = edit.kind === "added" ? "Added by the agent" : "Edited by the agent";
  const make = (label: string, className: string, title: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = className;
    b.textContent = label;
    b.disabled = busy;
    b.title = busy ? "The agent is working" : title;
    b.addEventListener("click", onClick);
    return b;
  };
  head.append(title, make("Keep", "keep", "Keep the agent's code", actions.keep));
  if (!asking) head.appendChild(make("Undo", "undo", "Put the previous code back", actions.askUndo));
  box.appendChild(head);
  if (asking) {
    const ask = document.createElement("div");
    ask.className = "ask";
    ask.dataset.ask = "";
    const reason = document.createElement("input");
    reason.type = "text";
    reason.value = asking.text;
    reason.placeholder = "Why? (optional)";
    reason.maxLength = REASON_MAX_CHARS;
    reason.disabled = busy || sent;
    reason.setAttribute("aria-label", "Reason for undoing this edit (optional)");
    reason.addEventListener("input", () => actions.typed(reason.value));
    // the field lives inside marimo's cell: typed keys must not reach marimo's own shortcuts
    reason.addEventListener("keyup", (event) => event.stopPropagation());
    reason.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        actions.undo(reason.value);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        actions.cancelUndo();
      }
    });
    const undo = make("Undo", "undo", "Put the previous code back", () => actions.undo(reason.value));
    const cancel = make("Cancel", "cancel", "Keep the agent's code for now and decide later", actions.cancelUndo);
    undo.disabled = busy || sent;
    cancel.disabled = busy || sent;
    ask.append(reason, undo, cancel);
    box.appendChild(ask);
  }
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
  // cells whose Undo is being confirmed, with the reason typed so far; kept here so that a rebuilt banner still shows it
  const asking = new Map<string, Asking>();
  // cells whose Undo has been sent; both are forgotten when the edit leaves `cell_edits`
  const sent = new Set<string>();
  let wasBusy = false;
  let stopped = false;
  let scheduled = false;

  // `forget` is false when marimo only made a new element for the cell: what was typed stays for the banner that replaces this one
  function drop(id: string, forget = true): void {
    const mark = marks.get(id);
    if (!mark) return;
    mark.host.remove();
    if (forget) {
      asking.delete(id);
      sent.delete(id);
    }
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
    if (wasBusy && !busy) sent.clear(); // the agent is done: an edit that is still pending was not undone, and can be tried again
    wasBusy = busy;
    const dark = options.dark();
    for (const [id, edit] of wanted) {
      const cell = document.querySelector<HTMLElement>(`.marimo-cell[data-cell-id="${CSS.escape(id)}"]`);
      let mark = marks.get(id);
      if (mark && mark.cell !== cell) {
        drop(id, false); // marimo made a new element for the cell
        mark = undefined;
      }
      if (!cell) continue;
      const sig = JSON.stringify([edit.kind, edit.before, edit.after, busy, dark, asking.has(id), sent.has(id)]);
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
        const hadFocus = root.activeElement !== null; // a control of this banner has it: it goes to the field that replaces the control
        root.textContent = "";
        const style = document.createElement("style");
        style.textContent = STYLES;
        root.append(
          style,
          banner(edit, busy, dark, asking.get(id) ?? null, sent.has(id), {
            keep: () => options.onDecision("edit_keep", id),
            askUndo: () => {
              asking.set(id, { text: "" });
              sync();
              root.querySelector<HTMLInputElement>(".ask input")?.focus();
            },
            cancelUndo: () => {
              asking.delete(id);
              sync();
              root.querySelector<HTMLButtonElement>("button.undo")?.focus();
            },
            undo: (reason) => {
              if (sent.has(id)) return;
              sent.add(id);
              sync();
              options.onDecision("edit_undo", id, cleanReason(reason));
            },
            typed: (text) => {
              const current = asking.get(id);
              if (current) current.text = text;
            },
          }),
        );
        if (hadFocus && asking.has(id)) root.querySelector<HTMLInputElement>(".ask input")?.focus();
      }
      if (mark.host.parentElement !== cell) {
        const focused = mark.host.shadowRoot?.activeElement as HTMLElement | null | undefined; // moving the host blurs it
        cell.insertBefore(mark.host, cell.firstChild);
        focused?.focus();
      }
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
