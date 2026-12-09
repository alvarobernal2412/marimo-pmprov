// The logic of the chat drawer that needs no DOM (the drawer itself is chat-drawer.ts): the items and how they merge, how a message is
// read as light Markdown, how the tool steps of a turn fold into one line, and the small decisions about following the bottom, opening
// and making room. Tested with `npm test`.

export type ChatRole = "user" | "agent" | "tool" | "notice" | "note" | "plan" | "summary";
export type ChatStatus = "idle" | "starting" | "working" | "stopping" | "error";

// Whether the conversation has begun: any item that belongs to it (a message, a tool step, a plan, an agent's annotation). Notices and the
// "since you left" summary are the provider's remarks, not the conversation, and do not count.
export function hasConversation(items: readonly { role: ChatRole }[]): boolean {
  return items.some((item) => item.role !== "notice" && item.role !== "summary");
}

export interface ChatItem {
  id: string;
  role: ChatRole;
  text: string;
  time: string;
  tool?: string;
  // false: the lock hook refused the call
  allowed?: boolean;
  // false: the call failed or the server refused it
  ok?: boolean;
  detail?: string;
  annotation_id?: string;
  // a tool item about a cell: clicking the step scrolls that cell into view
  cell_id?: string;
  // counted up by the provider with every analyst message; the tool items of one turn fold into one line
  turn?: number;
  // only on the item made from chat_live (the message being written)
  live?: boolean;
  // a plan item: open until the analyst answers it
  state?: "open" | "approved" | "replaced";
  // a note item (an agent's annotation): the analyst confirmed it; until then it is a suggestion
  confirmed?: boolean;
  // a summary item (what changed while the analyst was away): the lines under its text, the moment it counts from, and whether the
  // card offers to ask the agent for a summary
  lines?: string[];
  since?: string;
  ask?: boolean;
}

export interface ChatLive {
  id?: string;
  text?: string;
}

export interface ChatConfig {
  models?: string[];
  model?: string;
  lock_ui?: string;
  cells?: { id: string; label?: string }[];
  notice?: string;
  // the "Plan first" switch; absent when the provider has no plan phase
  plan_first?: boolean;
}

// The items to show: the finished ones, then the message being written (unless that message has already finished).
export function mergeLive(items: readonly ChatItem[], live: ChatLive | null | undefined): ChatItem[] {
  if (!live || !live.id || items.some((i) => i.id === live.id)) return [...items];
  return [...items, { id: live.id, role: "agent", text: live.text ?? "", time: "", live: true }];
}

// The list with the item of the same id replaced in place (appended when it is new).
export function replaceItem(items: readonly ChatItem[], item: ChatItem): ChatItem[] {
  const at = items.findIndex((i) => i.id === item.id);
  if (at < 0) return [...items, item];
  const next = [...items];
  next[at] = item;
  return next;
}

// What an item looks like as data: when it is the same the node already shows it.
export function itemSignature(item: ChatItem): string {
  return JSON.stringify([item.role, item.text, item.time, item.tool, item.allowed, item.ok, item.detail, item.annotation_id, item.cell_id, item.turn, item.state, item.confirmed, item.lines, item.since, item.ask]);
}

// ---- light Markdown, as a small tree. The drawer builds elements from it with createElement and textContent, so markup in a message
// is shown as text, never run. Supported: paragraphs, headings (shown as bold lines), bullet and numbered lists, fenced code with an
// optional language, and the inlines bold, italic and code. Links and anything else stay as typed. ----

export interface Inline {
  kind: "text" | "bold" | "italic" | "code";
  text: string;
}

export type Block =
  | { kind: "paragraph"; inlines: Inline[] }
  | { kind: "heading"; inlines: Inline[] }
  | { kind: "list"; ordered: boolean; items: Inline[][] }
  | { kind: "code"; lang: string; text: string };

const WORD = /[\p{L}\p{N}]/u;

// Inlines of one run of text. A marker without its partner (an unbalanced `**`) stays text.
export function parseInlines(text: string): Inline[] {
  const out: Inline[] = [];
  let plain = "";
  const flush = (): void => {
    if (plain) out.push({ kind: "text", text: plain });
    plain = "";
  };
  const closing = (marker: string, from: number): number => {
    const at = text.indexOf(marker, from);
    return at < 0 ? -1 : at;
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "`") {
      const end = closing("`", i + 1);
      if (end > i + 1 && !text.slice(i + 1, end).includes("\n")) {
        flush();
        out.push({ kind: "code", text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    } else if (ch === "*" && text[i + 1] === "*") {
      const end = closing("**", i + 2);
      const inner = end < 0 ? "" : text.slice(i + 2, end);
      if (end > i + 2 && inner.trim() === inner && !inner.includes("\n")) {
        flush();
        out.push({ kind: "bold", text: inner });
        i = end + 2;
        continue;
      }
    } else if (ch === "*" || ch === "_") {
      // `_` only between non-word characters, so that snake_case names are left alone
      const before = i > 0 ? text[i - 1] : "";
      let end = closing(ch, i + 1);
      while (ch === "_" && end >= 0 && WORD.test(text[end + 1] ?? "")) end = closing(ch, end + 1);
      const inner = end < 0 ? "" : text.slice(i + 1, end);
      const allowed = ch === "*" ? text[i + 1] !== "*" : !WORD.test(before);
      if (allowed && end > i + 1 && inner.trim() === inner && !inner.includes("\n") && !(ch === "*" && inner.includes("*"))) {
        flush();
        out.push({ kind: "italic", text: inner });
        i = end + 1;
        continue;
      }
    }
    plain += ch;
    i += 1;
  }
  flush();
  return out;
}

const FENCE = /^\s*```\s*([^\s`]*)\s*$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;

export function parseMarkdown(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const endParagraph = (): void => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", inlines: parseInlines(paragraph.join("\n")) });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      endParagraph();
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      blocks.push({ kind: "code", lang: fence[1], text: body.join("\n") }); // an unclosed fence runs to the end (the message may still be streaming)
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      endParagraph();
      blocks.push({ kind: "heading", inlines: parseInlines(heading[1]) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    const item = bullet ?? numbered;
    if (item) {
      endParagraph();
      const ordered = numbered !== null;
      const last = blocks[blocks.length - 1];
      if (last && last.kind === "list" && last.ordered === ordered) last.items.push(parseInlines(item[1]));
      else blocks.push({ kind: "list", ordered, items: [parseInlines(item[1])] });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (line.trim() === "") {
      endParagraph();
    } else if (paragraph.length === 0 && last && last.kind === "list" && /^\s{2,}/.test(line)) {
      // an indented line goes on with the list item above it
      last.items[last.items.length - 1].push(...parseInlines(" " + line.trim()));
    } else {
      paragraph.push(line);
    }
  }
  endParagraph();
  return blocks;
}

// ---- folding: the consecutive tool items of one turn are one line ----

export interface StepGroup {
  kind: "steps";
  // stable while later steps join the group (the id of its first step), so that its open/closed state survives new items
  id: string;
  steps: ChatItem[];
  refused: number;
  failed: number;
}
export type Entry = { kind: "item"; item: ChatItem } | StepGroup;

export function foldItems(items: readonly ChatItem[]): Entry[] {
  const out: Entry[] = [];
  for (const item of items) {
    const last = out[out.length - 1];
    if (item.role === "tool") {
      if (last && last.kind === "steps" && last.steps[0].turn === item.turn) {
        last.steps.push(item);
      } else {
        out.push({ kind: "steps", id: `steps:${item.id}`, steps: [item], refused: 0, failed: 0 });
      }
      const group = out[out.length - 1] as StepGroup;
      if (item.allowed === false) group.refused += 1;
      else if (item.ok === false) group.failed += 1;
    } else {
      out.push({ kind: "item", item });
    }
  }
  return out;
}

// "Worked through 8 steps, 1 refused" (a refused call is one the lock hook denied; a failed one went wrong)
export function foldSummary(group: Pick<StepGroup, "steps" | "refused" | "failed">): string {
  const n = group.steps.length;
  let line = `Worked through ${n} ${n === 1 ? "step" : "steps"}`;
  if (group.refused > 0) line += `, ${group.refused} refused`;
  if (group.failed > 0) line += `, ${group.failed} failed`;
  return line;
}

// How one step is marked inside an opened group.
export function stepMark(item: ChatItem): "refused" | "failed" | null {
  if (item.allowed === false) return "refused";
  if (item.ok === false) return "failed";
  return null;
}

export type Pending = "group" | "dots" | "none";

// What shows that the agent is busy: the spinner on the fold line when the last thing is a group of steps, three dots where the reply
// will appear when nothing of it is there yet, nothing when there is nothing to wait for or the reply is already being written.
export function pendingIndicator(entries: readonly Entry[], status: string): Pending {
  if (status !== "starting" && status !== "working" && status !== "stopping") return "none";
  const last = entries[entries.length - 1];
  if (last && last.kind === "steps") return "group";
  if (last && last.item.role === "agent" && last.item.live) return "none";
  return "dots";
}

// Whether a scroll position is at the bottom (or so close that the reader means to be there), so new text keeps it in view.
export function followBottom(scrollTop: number, clientHeight: number, scrollHeight: number, slack = 24): boolean {
  return scrollHeight - (scrollTop + clientHeight) <= slack;
}

let requestCounter = 0;

// An id for one request to the kernel; the kernel answers each id once.
export function newRequestId(): string {
  requestCounter += 1;
  return `${Date.now().toString(36)}-${requestCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// Open when the notebook remembered it ("1"/"0"), else when a conversation exists.
export function shouldStartOpen(stored: string | null, itemCount: number): boolean {
  if (stored === "1") return true;
  if (stored === "0") return false;
  return itemCount > 0;
}

// Where open/closed is kept: per notebook (marimo's `file` parameter, or the path), never with the access token.
export function storageKey(pathname: string, search: string): string {
  const file = new URLSearchParams(search).get("file") ?? "";
  return `pmprov-chat-open:${pathname}|${file}`;
}

export const ROOM_MIN_VIEWPORT = 900;
export type RoomTarget = "root" | "app" | "overlay";

// Which element of the page is narrowed to make room for the drawer. `rootFailed`: narrowing #root did not move the cells.
export function pickRoomTarget(viewportWidth: number, hasRoot: boolean, hasApp: boolean, rootFailed: boolean): RoomTarget {
  if (viewportWidth < ROOM_MIN_VIEWPORT) return "overlay";
  if (hasRoot && !rootFailed) return "root";
  return hasApp ? "app" : "overlay";
}

// The width of the drawer: the analyst drags its left edge. Never narrower than the composer needs, never more than 70% of the window.
export const CHAT_WIDTH_DEFAULT = 380;
export const CHAT_WIDTH_MIN = 320;
export function clampChatWidth(wanted: number, viewportWidth: number): number {
  if (!Number.isFinite(wanted) || wanted <= 0) return CHAT_WIDTH_DEFAULT;
  return Math.round(Math.min(Math.max(wanted, CHAT_WIDTH_MIN), Math.max(CHAT_WIDTH_MIN, viewportWidth * 0.7)));
}

export const ALL_LOCKED_EXPLANATION = "All cells are locked in app mode, so the agent cannot change any of them.";

// The lock chip under the composer
export function lockSummary(config: ChatConfig, unlocked: readonly string[]): string {
  if (config.lock_ui === "all_locked") return "All cells locked";
  if (config.lock_ui !== "cells") return "";
  const total = config.cells?.length ?? 0;
  return total > 0 ? `${unlocked.length} of ${total} cells unlocked` : `${unlocked.length} cells unlocked`;
}

// Send is offered when nothing is running (an error has ended the run); Stop otherwise.
export function canSend(status: string): boolean {
  return status === "idle" || status === "error";
}

// The action shown on the live fold line: the provider's words, else a plain one for the status.
export function statusLabel(status: string, note: string): string {
  if (status === "stopping") return "Stopping";
  if (status === "error") return note ? `Error: ${note}` : "Error";
  if (note) return note;
  return status === "starting" ? "Starting" : status === "working" ? "Working" : "";
}

// "claude-opus-5-5" as "Opus 5.5"; any other name as it is
export function modelLabel(name: string): string {
  const m = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(name);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}` : name;
}
