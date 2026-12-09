// The chat drawer: one host on document.body with its own shadow root, fixed at the right edge of the page, outside the sidebar the
// panel lives in. marimo mounts the widget twice (desktop and mobile), so the visible mount owns the drawer and ownership can move;
// the drawer is rebuilt from the traits then, and only the unsent text is kept outside them. The logic that needs no DOM is in
// chat-items.ts and lock-set.ts (tested); this file builds and patches nodes. Text of the agent, of tools and of the analyst is only
// ever put in with textContent or text nodes, never as markup.
import { autoGrow, button, div, icon, ICONS, iconButton, renderMarkdown } from "./chat-dom";
import { chatRequests, sendChatRequest } from "./chat-requests";
import { contextBlock, contextChipLabel, isFramingEmpty, readFraming, type ContextBlock } from "./chat-framing";
import { cancelFlip, composerPlace, flipDelta, LEAVE_MS, playFlip, type ComposerPlace } from "./chat-composer-flip";
import { fillPlan, PLAN_STYLES } from "./chat-plan";
import { askMessage, fillSummary, SUMMARY_STYLES } from "./chat-summary";
import { createFramingForm, FRAMING_STYLES, type FramingForm } from "./chat-framing-view";
import { decisionRequest, MAX_LABEL_CHARS, pruneState, readTableEdits, stripSignature, type TableEdit, type TableEditState } from "./table-edits";
import { REASON_MAX_CHARS, startCellEdits, type CellEdit, type CellEditMarks } from "./cell-edits";
import { startCellLocks, type CellLocks } from "./cell-locks";
import { baseSet, cellPhrase, clean, isUnlocked, knownCells, lockAll, settlePending, toggleCell, unlockAll, type PendingLocks } from "./lock-set";
import {
  ALL_LOCKED_EXPLANATION, canSend, followBottom, foldItems, foldSummary, hasConversation, itemSignature, lockSummary, mergeLive, modelLabel, newRequestId,
  CHAT_WIDTH_DEFAULT, clampChatWidth, pendingIndicator, pickRoomTarget, shouldStartOpen, statusLabel, stepMark, storageKey,
  type ChatConfig, type ChatItem, type ChatLive, type Entry, type StepGroup,
} from "./chat-items";

interface ChatModel {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  save_changes(): void;
  on(event: string, callback: () => void): void;
  off?(event: string, callback: () => void): void;
}

const WIDTH_KEY = "pmprov-chat-width";
const HOST_ID = "pmprov-chat-host";
// below marimo's toasts (z-index 100)
const Z_INDEX = "40";
const LINE_PX = 21; // 14 px text at 1.5
const INPUT_MAX_PX = 8 * LINE_PX + 24; // about eight lines

// The page's chat styles: the widget's own stylesheet is scoped to its shadow root and does not reach this one.
const STYLES = `
.wrap { --bg:#FFFFFF; --surface:#F3F4F6; --fg:#1F2328; --muted:#6B7280; --line:#E5E7EB; --accent:#2563EB; --accent-fg:#FFFFFF; --danger:#B42318;
  --shadow:rgba(15, 23, 42, 0.12);
  font: 14px/1.5 ui-sans-serif, system-ui, sans-serif; color: var(--fg); height: 100%; }
.wrap[data-theme="dark"] { --bg:#1B1D21; --surface:#2A2D33; --fg:#E8EAED; --muted:#9AA0A6; --line:#3A3E45; --accent:#7AA7FF; --accent-fg:#0B1220;
  --danger:#F97066; --shadow:rgba(0, 0, 0, 0.5); }
[hidden] { display: none !important; }
button, textarea { font: inherit; color: inherit; }
button:focus-visible, textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.input:focus-visible { outline: none; }
svg { display: block; flex: 0 0 auto; }
.drawer { pointer-events: auto; position: relative; width: ${CHAT_WIDTH_DEFAULT}px; max-width: 100vw; height: 100%; box-sizing: border-box; display: flex;
  flex-direction: column; background: var(--bg); border-left: 1px solid var(--line); box-shadow: -8px 0 24px var(--shadow); }
.resizer { position: absolute; top: 0; bottom: 0; left: -4px; width: 9px; cursor: col-resize; touch-action: none; z-index: 2; }
.resizer:hover, .resizer.on { background: linear-gradient(to right, transparent 3px, var(--accent) 3px, var(--accent) 6px, transparent 6px); }
.handle { pointer-events: auto; position: absolute; right: 0; top: 40%; display: flex; align-items: center; justify-content: center; width: 36px;
  height: 44px; cursor: pointer; color: var(--muted); background: var(--bg); border: 1px solid var(--line); border-right: none;
  border-radius: 12px 0 0 12px; box-shadow: -4px 0 12px var(--shadow); }
.handle:hover { color: var(--fg); }
.head { display: flex; align-items: center; gap: 8px; padding: 12px 8px 8px 16px; flex: 0 0 auto; }
.title { flex: 1 1 auto; font-weight: 600; }
.head-confirm { flex: 1 1 auto; display: flex; align-items: center; gap: 8px; font-size: 13px; }
.head-confirm span { flex: 1 1 auto; }
.icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: none; border-radius: 8px;
  background: transparent; color: var(--muted); cursor: pointer; }
.icon-btn:hover { background: var(--surface); color: var(--fg); }
.text-btn { border: none; border-radius: 8px; padding: 4px 12px; background: var(--surface); cursor: pointer; font-size: 13px; }
.text-btn:hover { background: var(--line); }
.text-btn.primary { background: var(--accent); color: var(--accent-fg); }
.text-btn.danger { color: var(--danger); }
.text-btn:disabled { opacity: 0.45; cursor: default; }
.main { position: relative; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.list { flex: 1 1 0; min-height: 0; box-sizing: border-box; overflow-y: auto; padding: 8px 16px 16px; display: flex; flex-direction: column; gap: 16px; }
.empty { position: absolute; inset: 0; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; gap: 8px;
  padding: 16px; overflow-y: auto; text-align: center; }
.empty > :first-child { margin-top: auto; }
.empty > :last-child { margin-bottom: auto; }
.empty-title { font-size: 16px; font-weight: 600; }
.empty-note { font-size: 13px; color: var(--muted); }
.context-block { padding: 8px 12px; border-radius: 12px; background: var(--surface); }
.context-label { margin-bottom: 4px; font-size: 12px; font-weight: 600; color: var(--muted); }
.context-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.context-text.clamped { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
.context-files { margin-top: 4px; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
.context-toggle { display: block; margin-top: 4px; padding: 0; border: none; background: transparent; color: var(--muted); cursor: pointer; font-size: 12px; }
.context-toggle:hover { color: var(--fg); text-decoration: underline; }
.empty.leaving { pointer-events: none; }
.main.beside { overflow-y: auto; }
.main.beside .list { flex: 0 0 auto; overflow: visible; }
.main.beside .empty { position: static; flex: 0 0 auto; overflow: visible; }
.msg { min-width: 0; overflow-wrap: anywhere; }
.msg.user { align-self: flex-end; max-width: 85%; }
.bubble { background: var(--surface); border-radius: 16px 16px 4px 16px; padding: 8px 12px; white-space: pre-wrap; }
.agent p { margin: 0 0 8px; white-space: pre-wrap; }
.agent > :last-child, .note-body > :last-child { margin-bottom: 0; }
.h { font-weight: 600; }
.agent ul, .agent ol, .note-body ul, .note-body ol { margin: 0 0 8px; padding-left: 24px; }
.agent li, .note-body li { margin: 0 0 4px; }
code.inline { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; background: var(--surface); border-radius: 4px; padding: 1px 4px; }
.codeblock { margin: 8px 0; background: var(--surface); border-radius: 8px; overflow: hidden; }
.code-head { display: flex; align-items: center; justify-content: space-between; padding: 4px 8px 0 12px; font-size: 12px; color: var(--muted); }
.copy { border: none; border-radius: 6px; padding: 0 8px; background: transparent; color: var(--muted); cursor: pointer; font-size: 12px; }
.copy:hover { background: var(--line); color: var(--fg); }
pre { margin: 0; padding: 4px 12px 12px; overflow-x: auto; font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre; }
.stopped { display: inline-block; margin-top: 4px; padding: 0 8px; border-radius: 999px; background: var(--surface); color: var(--muted); font-size: 12px; }
.fold { display: flex; align-items: center; gap: 8px; width: 100%; padding: 4px 0; border: none; background: transparent; color: var(--muted);
  cursor: pointer; text-align: left; font-size: 13px; }
.fold:hover { color: var(--fg); }
.fold-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fold-count { flex: 0 0 auto; opacity: 0.7; }
.chev { transition: transform 0.15s; }
.open > .fold .chev { transform: rotate(90deg); }
.step-list { margin: 4px 0 0 4px; padding: 0 0 0 12px; border-left: 2px solid var(--surface); display: flex; flex-direction: column; gap: 4px; }
.step { display: flex; align-items: baseline; gap: 8px; font-size: 13px; color: var(--muted); }
.step-text { min-width: 0; padding: 0; border: none; background: transparent; color: inherit; text-align: left; cursor: default; overflow-wrap: anywhere; }
.step-text.link { cursor: pointer; }
.step-text.link:hover { color: var(--fg); text-decoration: underline; }
.tag { flex: 0 0 auto; padding: 0 8px; border-radius: 999px; background: var(--surface); font-size: 12px; }
.tag.bad { color: var(--danger); }
.more { flex: 0 0 auto; margin-left: auto; padding: 0 4px; border: none; background: transparent; color: var(--muted); cursor: pointer; font-size: 12px; opacity: 0.8; }
.more:hover { color: var(--fg); opacity: 1; }
.step-detail { margin: 4px 0; padding: 8px; max-height: 200px; overflow: auto; border-radius: 8px; background: var(--surface); color: var(--fg);
  font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.spin { flex: 0 0 auto; width: 12px; height: 12px; box-sizing: border-box; border: 2px solid var(--line); border-top-color: var(--accent); border-radius: 50%;
  animation: spin 0.8s linear infinite; }
.dots { display: inline-flex; gap: 4px; padding: 8px 0; }
.dots span { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); animation: bounce 1.2s ease-in-out infinite; }
.dots span:nth-child(2) { animation-delay: 0.15s; }
.dots span:nth-child(3) { animation-delay: 0.3s; }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes bounce { 0%, 60%, 100% { opacity: 0.35; transform: translateY(0); } 30% { opacity: 1; transform: translateY(-3px); } }
@media (prefers-reduced-motion: reduce) { .spin { animation-duration: 3s; } .dots span { animation: none; opacity: 0.7; } .chev { transition: none; } }
.notice { align-self: center; max-width: 90%; font-size: 12px; color: var(--muted); text-align: center; }
.note-card { padding: 8px 12px; border-radius: 12px; background: var(--surface); }
.note-head { display: flex; align-items: center; gap: 4px; margin-bottom: 4px; min-height: 28px; }
.note-label { flex: 1 1 auto; font-size: 12px; font-weight: 600; color: var(--muted); }
.note-body p { margin: 0 0 8px; white-space: pre-wrap; }
.mark { margin-top: 4px; font-size: 12px; color: var(--muted); }
.confirm { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.confirm span { flex: 1 1 auto; }
.edit { display: block; width: 100%; box-sizing: border-box; resize: none; overflow: hidden; padding: 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); }
.row { display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px; }
.banner { margin: 0 16px 8px; padding: 8px 12px; border-radius: 8px; background: var(--surface); color: var(--danger); font-size: 13px; }
.table-edits { flex: 0 0 auto; box-sizing: border-box; max-height: 100px; overflow-y: auto; margin: 0 16px; padding: 4px 0; display: flex; flex-direction: column; gap: 2px; }
.te-row { flex: 0 0 auto; padding: 2px 4px 2px 8px; border-radius: 8px; background: var(--surface); font-size: 12px; }
.te-row .text-btn { padding: 2px 8px; font-size: 12px; background: var(--bg); }
.te-row .text-btn.primary { background: var(--accent); }
.te-main { display: flex; align-items: center; gap: 8px; }
.te-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
.te-ask { display: flex; align-items: center; gap: 8px; margin: 2px 4px 2px 0; }
.te-ask input { flex: 1 1 auto; min-width: 0; font: inherit; padding: 2px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--fg); }
.te-ask input:focus-visible, .te-row button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.dock { flex: 0 0 auto; padding: 8px 16px 12px; }
.composer { position: relative; background: var(--bg); border: 1px solid var(--line); border-radius: 16px; }
.composer:focus-within { border-color: var(--accent); }
.input { display: block; width: 100%; box-sizing: border-box; resize: none; border: none; outline: none; background: transparent; padding: 12px 48px 12px 16px;
  line-height: ${LINE_PX}px; max-height: ${INPUT_MAX_PX}px; }
.send { position: absolute; right: 8px; bottom: 8px; display: flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0;
  border: none; border-radius: 50%; background: var(--accent); color: var(--accent-fg); cursor: pointer; }
.send:disabled { opacity: 0.4; cursor: default; }
.chips { position: relative; display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
.chip { display: inline-flex; align-items: center; gap: 4px; padding: 4px 8px; border: none; border-radius: 999px; background: transparent; color: var(--muted);
  cursor: pointer; font-size: 12px; }
.chip:hover:not(:disabled), .chip[aria-expanded="true"] { background: var(--surface); color: var(--fg); }
.chip:disabled { opacity: 0.55; cursor: default; }
.pop { position: absolute; bottom: calc(100% + 4px); left: 0; right: 0; z-index: 1; box-sizing: border-box; padding: 8px;
  border: 1px solid var(--line); border-radius: 12px; background: var(--bg); box-shadow: 0 8px 24px var(--shadow); font-size: 13px; }
.pop-text { margin: 0 0 8px; color: var(--muted); }
.pop-row { display: flex; gap: 8px; }
.option { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; padding: 8px; border: none; border-radius: 8px;
  background: transparent; text-align: left; cursor: pointer; }
.option:hover { background: var(--surface); }
.option[aria-pressed="true"] { font-weight: 600; }
.pop-context { max-height: 60vh; overflow-y: auto; }
.checklist { margin-top: 8px; max-height: 160px; overflow-y: auto; }
.checklist label { display: flex; align-items: center; gap: 8px; padding: 4px 0; overflow-wrap: anywhere; }
.checklist input:disabled { opacity: 0.55; }
`;

// What the visible mount of the widget shares with the others (see armChatDrawer)
interface Mount {
  model: ChatModel;
  el: HTMLElement;
  root: HTMLElement;
  stopped: boolean;
  wasConnected: boolean;
  stop: () => void;
}

interface Drawer {
  mount: Mount;
  items(): void;
  status(): void;
  config(): void;
  edits(): void;
  tableEdits(): void;
  framing(): void;
  destroy(): void;
}

const mounts = new Set<Mount>();
let owner: Mount | null = null;
let drawer: Drawer | null = null;
// the typed-but-unsent text: the one thing kept outside the traits, so that it survives an ownership move
let draft = "";
// what is unfolded in the list, kept at module level like the draft so that an ownership move does not close it: groups of steps (by
// group id, so new steps do not close them) and steps whose raw call and result are shown
const openGroups = new Set<string>();
const openDetails = new Set<string>();
// whether the Context block at the start of the conversation is shown in full (module level, so an ownership move keeps it)
let contextExpanded = false;

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function themeIsDark(): boolean {
  const classes = [document.documentElement.classList, document.body.classList];
  if (classes.some((c) => c.contains("dark"))) return true;
  if (classes.some((c) => c.contains("light"))) return false;
  return matchMedia("(prefers-color-scheme: dark)").matches;
}

function scrollToCell(cellId: string): void {
  document.querySelector(`.marimo-cell[data-cell-id="${CSS.escape(cellId)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
}

// The properties of an element's own style that the room made it change, so that closing the drawer puts back those and no others
interface SavedProperty {
  name: "width" | "position";
  value: string;
  priority: string;
}

function createDrawer(mount: Mount): Drawer {
  const model = mount.model;
  document.getElementById(HOST_ID)?.remove(); // never a second host
  const host = document.createElement("div");
  host.id = HOST_ID;
  Object.assign(host.style, { position: "fixed", top: "0", right: "0", bottom: "0", zIndex: Z_INDEX, pointerEvents: "none" });
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = STYLES + FRAMING_STYLES + PLAN_STYLES + SUMMARY_STYLES;
  shadow.appendChild(style);
  const wrap = div("wrap");
  shadow.appendChild(wrap);

  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "handle";
  handle.title = "Open the chat";
  handle.setAttribute("aria-label", "Open the chat");
  handle.appendChild(icon(ICONS.chat, 18));
  handle.addEventListener("click", () => setOpen(true));
  const panel = div("drawer", "section");
  panel.setAttribute("aria-label", "Chat");
  wrap.append(handle, panel);

  // ---- the width: dragged at the left edge, remembered in the browser, double-click goes back to the default ----
  let width = clampChatWidth(Number(readStored(WIDTH_KEY)) || CHAT_WIDTH_DEFAULT, window.innerWidth);
  panel.style.width = `${width}px`;
  const resizer = div("resizer");
  resizer.setAttribute("role", "separator");
  resizer.setAttribute("aria-orientation", "vertical");
  resizer.setAttribute("aria-label", "Resize the chat");
  resizer.title = "Drag to resize the chat; double-click to reset";
  const setWidth = (wanted: number, remember: boolean): void => {
    width = clampChatWidth(wanted, window.innerWidth);
    panel.style.width = `${width}px`;
    applyRoom();
    if (!remember) return;
    try {
      if (width === CHAT_WIDTH_DEFAULT) localStorage.removeItem(WIDTH_KEY);
      else localStorage.setItem(WIDTH_KEY, String(width));
    } catch {
      // a browser that does not allow storage just forgets the width
    }
  };
  let resizing: number | null = null;
  resizer.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    resizing = event.pointerId;
    resizer.setPointerCapture(event.pointerId);
    resizer.classList.add("on");
    document.body.style.userSelect = "none";
    event.preventDefault();
  });
  resizer.addEventListener("pointermove", (event) => {
    if (resizing === event.pointerId) setWidth(window.innerWidth - event.clientX, false);
  });
  const stopResizing = (event: PointerEvent): void => {
    if (resizing !== event.pointerId) return;
    resizing = null;
    resizer.classList.remove("on");
    document.body.style.userSelect = "";
    setWidth(width, true);
  };
  resizer.addEventListener("pointerup", stopResizing);
  resizer.addEventListener("pointercancel", stopResizing);
  resizer.addEventListener("dblclick", () => setWidth(CHAT_WIDTH_DEFAULT, true));
  panel.appendChild(resizer);

  const status = (): string => ((model.get("chat_status") as { status?: string } | undefined)?.status ?? "idle");
  const statusNote = (): string => ((model.get("chat_status") as { note?: string } | undefined)?.note ?? "");
  const config = (): ChatConfig => (model.get("chat_config") as ChatConfig | undefined) ?? {};
  const framingNow = () => readFraming(model.get("chat_framing"));
  const isReviewer = (): boolean => model.get("mode") === "reviewer";
  const unlockedNow = (): string[] => (model.get("unlocked_cells") as string[] | undefined) ?? [];

  function request(kind: string, extra: Record<string, unknown> = {}): void {
    sendChatRequest(model, { id: newRequestId(), kind, ...extra }); // one at a time: chat_request is a single slot
  }

  // ---- the framing (the Context text and files): the same form in the empty chat and in the Context chip's popover ----
  const framingForms: FramingForm[] = [];
  function makeFramingForm(): FramingForm {
    const form = createFramingForm({
      framing: framingNow,
      busy: () => !canSend(status()),
      sendFraming: (context) => request("framing", { context }),
      addFile: (name, data) => request("context_add", { name, data }),
      removeFile: (name) => request("context_remove", { name }),
    });
    framingForms.push(form);
    return form;
  }

  // ---- header ----
  const head = div("head");
  const title = div("title", "span");
  title.textContent = "Chat";
  const close = iconButton("close", "Close the chat", () => setOpen(false));
  const newConversation = iconButton("plus", "New conversation", () => askNewConversation());
  head.append(title, newConversation, close);

  // one step of confirmation, in the header: the conversation is archived, so nothing is lost, but it is not a click to make by accident
  function askNewConversation(): void {
    const ask = div("head-confirm");
    const question = div("", "span");
    question.textContent = "Start a new conversation?";
    const cancel = button("Cancel", "text-btn", closeConfirm);
    const start = button("Start new", "text-btn primary", () => {
      closeConfirm();
      if (canSend(status())) request("new_conversation");
    });
    ask.append(question, cancel, start);
    ask.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeConfirm();
      }
    });
    head.replaceChildren(ask);
    cancel.focus(); // the safe choice is where the keyboard lands
  }
  function closeConfirm(): void {
    head.replaceChildren(title, newConversation, close);
    newConversation.focus();
  }

  // ---- the list and its empty state ----
  const main = div("main");
  const list = div("list");
  // the read-only Context block: always the list's first child (hidden when there is nothing to show), so entries are at index + 1
  const contextEl = div("context-block", "section");
  contextEl.setAttribute("aria-label", "Context of this conversation");
  contextEl.hidden = true;
  list.appendChild(contextEl);
  const empty = div("empty");
  const emptyTitle = div("empty-title");
  emptyTitle.textContent = "How can I help with your analysis?";
  const emptyNote = div("empty-note");
  // The empty chat's card: the composer first (moved in from the dock, see placeComposer), then the optional Context
  const startCard = div("ask-card", "section");
  startCard.setAttribute("aria-label", "Ask the agent for help");
  const startTitle = div("ask-title", "h2");
  startTitle.textContent = "Ask the agent for help";
  const composerSlot = div("composer-slot");
  const startForm = makeFramingForm();
  startCard.append(startTitle, composerSlot, startForm.node);
  empty.append(emptyTitle, emptyNote, startCard);
  main.append(list, empty);

  // ---- the composer, with the model and lock chips under it ----
  const banner = div("banner");
  banner.setAttribute("role", "alert");
  // the agent's pending table changes, directly above the composer (see renderTableEdits)
  const tableStrip = div("table-edits", "section");
  tableStrip.setAttribute("aria-label", "The agent's changes to tables");
  tableStrip.hidden = true;
  const dock = div("dock");
  const composer = div("composer");
  const input = document.createElement("textarea");
  input.className = "input";
  input.rows = 1;
  input.placeholder = "Ask the agent";
  input.setAttribute("aria-label", "Message to the agent");
  input.value = draft;
  const send = document.createElement("button");
  send.type = "button";
  send.className = "send";
  send.addEventListener("click", onSendOrStop);
  composer.append(input, send);

  const chips = div("chips");
  const modelWrap = div("chip-wrap");
  const modelChip = document.createElement("button");
  modelChip.type = "button";
  modelChip.className = "chip";
  modelChip.setAttribute("aria-haspopup", "true");
  modelChip.addEventListener("click", () => togglePopover("model"));
  const modelPop = div("pop");
  modelWrap.append(modelChip, modelPop);
  const lockWrap = div("chip-wrap");
  const lockChip = document.createElement("button");
  lockChip.type = "button";
  lockChip.className = "chip";
  lockChip.setAttribute("aria-haspopup", "dialog");
  lockChip.addEventListener("click", () => togglePopover("lock"));
  const lockPop = div("pop");
  lockPop.setAttribute("role", "dialog");
  lockPop.setAttribute("aria-label", "Cell locks");
  const lockText = div("pop-text");
  const lockRow = div("pop-row");
  const unlockAllButton = button("Unlock all", "text-btn", () => sendLocks(unlockAll(knownIds())));
  const lockAllButton = button("Lock all", "text-btn", () => sendLocks(lockAll()));
  lockRow.append(unlockAllButton, lockAllButton);
  const checklist = div("checklist");
  checklist.setAttribute("role", "group");
  checklist.setAttribute("aria-label", "Cells the agent may edit");
  lockPop.append(lockText, lockRow, checklist);
  lockWrap.append(lockChip, lockPop);
  const planChip = document.createElement("button");
  planChip.type = "button";
  planChip.className = "chip";
  planChip.setAttribute("role", "switch");
  planChip.addEventListener("click", () => {
    if (canSend(status())) request("plan_first", { on: config().plan_first !== true });
  });
  const contextWrap = div("chip-wrap");
  const contextChip = document.createElement("button");
  contextChip.type = "button";
  contextChip.className = "chip";
  contextChip.setAttribute("aria-haspopup", "dialog");
  contextChip.addEventListener("click", () => togglePopover("context"));
  const contextPop = div("pop pop-context");
  contextPop.setAttribute("role", "dialog");
  contextPop.setAttribute("aria-label", "Edit context");
  const popForm = makeFramingForm();
  contextPop.appendChild(popForm.node);
  contextWrap.append(contextChip, contextPop);
  chips.append(planChip, modelWrap, lockWrap, contextWrap);
  dock.append(composer, chips); // the composer waits in the card while the conversation is empty (placeComposer)
  panel.append(head, main, banner, tableStrip, dock);

  // ---- popovers: one open at a time; a click elsewhere or Escape closes it ----
  let popover: "model" | "lock" | "context" | null = null;
  function showPopover(): void {
    modelPop.hidden = popover !== "model";
    lockPop.hidden = popover !== "lock";
    contextPop.hidden = popover !== "context";
    modelChip.setAttribute("aria-expanded", String(popover === "model"));
    lockChip.setAttribute("aria-expanded", String(popover === "lock"));
    contextChip.setAttribute("aria-expanded", String(popover === "context"));
  }
  function togglePopover(which: "model" | "lock" | "context"): void {
    popover = popover === which ? null : which;
    showPopover();
    if (popover === "context") {
      popForm.refresh(); // the fields are measured now that they show
      popForm.focus();
    }
  }
  const onOutside = (event: Event): void => {
    if (popover && !event.composedPath().some((n) => n === modelWrap || n === lockWrap || n === contextWrap)) {
      popover = null;
      showPopover();
    }
  };
  const onEscape = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && popover) {
      const was = popover;
      popover = null;
      showPopover();
      if (was === "context") contextChip.focus(); // the field that had the focus is hidden now
    }
  };
  document.addEventListener("pointerdown", onOutside);
  document.addEventListener("keydown", onEscape);

  // ---- cell locks: icons on the page's cells (cell-locks.ts), or a checklist when the page has no cell elements ----
  const knownIds = (): string[] => knownCells((config().cells ?? []).map((c) => c.id), locks?.pageIds() ?? []);
  // The set last asked for stays the base of the next click until the provider echoes it (see lock-set.baseSet)
  let pendingLocks: PendingLocks | null = null;
  const currentLocks = (): readonly string[] => baseSet(unlockedNow(), pendingLocks, Date.now());
  function sendLocks(ids: string[]): void {
    if (!canSend(status())) return;
    const next = clean(ids, knownIds());
    pendingLocks = { ids: next, at: Date.now() };
    request("locks", { cell_ids: next });
  }
  let locks: CellLocks | null = null;
  let iconsAvailable: boolean | null = null; // null: still looking for the cells
  function syncLocks(): void {
    const wantIcons = config().lock_ui === "cells";
    if (wantIcons && !locks) {
      locks = startCellLocks({
        state: () => ({ unlocked: unlockedNow(), busy: !canSend(status()) }),
        label: (id) => cellPhrase(config().cells, id),
        onToggle: (id) => sendLocks(toggleCell(currentLocks(), knownIds(), id)),
        onAvailability: (available) => {
          iconsAvailable = available;
          renderLocks();
        },
      });
    } else if (!wantIcons && locks) {
      locks.stop();
      locks = null;
      iconsAvailable = null;
    }
    locks?.refresh();
    renderLocks();
  }
  let checklistKey = "";
  function renderLocks(): void {
    const cfg = config();
    const cellsMode = cfg.lock_ui === "cells";
    const busy = !canSend(status());
    const summary = lockSummary(cfg, unlockedNow());
    lockChip.hidden = summary === "";
    if (summary === "" && popover === "lock") {
      popover = null;
      showPopover();
    }
    lockChip.replaceChildren(icon(cellsMode && unlockedNow().length > 0 ? ICONS.lockOpen : ICONS.lock, 14), document.createTextNode(summary), icon(ICONS.chevronDown, 12));
    lockText.textContent = cellsMode
      ? `${summary}. The agent can edit only the unlocked ones.`
      : cfg.lock_ui === "all_locked" ? ALL_LOCKED_EXPLANATION : "";
    lockRow.hidden = !cellsMode;
    unlockAllButton.disabled = busy;
    lockAllButton.disabled = busy;
    const showList = cellsMode && iconsAvailable === false && (cfg.cells ?? []).length > 0;
    checklist.hidden = !showList;
    if (!showList) {
      checklistKey = "";
      return;
    }
    const cells = cfg.cells ?? [];
    const key = JSON.stringify(cells);
    if (key !== checklistKey) {
      checklistKey = key;
      checklist.textContent = "";
      for (const cell of cells) {
        const row = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.dataset.cellId = cell.id;
        box.addEventListener("change", () => {
          sendLocks(toggleCell(currentLocks(), knownIds(), cell.id));
          box.checked = isUnlocked(unlockedNow(), cell.id); // the icon of the page follows the echo, so does this box
        });
        const text = div("", "span");
        text.textContent = cell.label || cell.id;
        row.append(box, text);
        checklist.appendChild(row);
      }
    }
    const open = new Set(unlockedNow());
    for (const box of checklist.querySelectorAll("input")) {
      box.checked = open.has(box.dataset.cellId ?? "");
      box.disabled = busy;
    }
  }

  // ---- the agent's edits, marked at the cells (cell-edits.ts) ----
  const marks: CellEditMarks = startCellEdits({
    edits: () => (model.get("cell_edits") as CellEdit[] | undefined) ?? [],
    busy: () => !canSend(status()),
    dark: themeIsDark,
    onDecision: (kind, cellId, reason) => {
      if (canSend(status())) request(kind, kind === "edit_undo" ? { cell_id: cellId, reason: reason ?? "" } : { cell_id: cellId });
    },
  });

  // ---- the agent's table changes, listed above the composer: Keep, or Undo with an optional reason ----
  const tableState: TableEditState = { asking: new Map(), sent: new Set() };
  let tableSig = "";
  function renderTableEdits(): void {
    const edits = readTableEdits(model.get("table_edits"));
    pruneState(edits, tableState);
    const busy = !canSend(status());
    if (!busy && wasTableBusy) tableState.sent.clear(); // the agent is done: an edit still listed was not undone, and can be tried again
    wasTableBusy = busy;
    const sig = stripSignature(edits, busy, tableState);
    if (sig === tableSig) return;
    tableSig = sig;
    const hadFocus = shadow.activeElement !== null && tableStrip.contains(shadow.activeElement);
    tableStrip.hidden = edits.length === 0 || isReviewer();
    tableStrip.replaceChildren(...edits.map((edit) => tableRow(edit, busy)));
    if (hadFocus && !(shadow.activeElement && tableStrip.contains(shadow.activeElement))) {
      (tableStrip.querySelector<HTMLInputElement>(".te-ask input") ?? tableStrip.querySelector<HTMLElement>("button"))?.focus();
    }
    if (stick) list.scrollTop = list.scrollHeight;
  }
  let wasTableBusy = false;
  function tableRow(edit: TableEdit, busy: boolean): HTMLElement {
    const row = div("te-row");
    row.dataset.editId = edit.id;
    const main = div("te-main");
    const label = div("te-label", "span");
    label.textContent = edit.label.slice(0, MAX_LABEL_CHARS);
    label.title = edit.label;
    const make = (text: string, className: string, aria: string, onClick: () => void, off = busy): HTMLButtonElement => {
      const b = button(text, `text-btn ${className}`, onClick);
      b.disabled = off;
      b.title = busy ? "The agent is working" : aria;
      b.setAttribute("aria-label", aria);
      return b;
    };
    const send = (kind: "edit_keep" | "edit_undo", reason = ""): void => {
      if (canSend(status())) request(kind, decisionRequest(kind, edit.id, reason));
    };
    main.append(label, make("Keep", "primary te-keep", "Keep the agent's change", () => send("edit_keep")));
    const asking = tableState.asking.get(edit.id);
    if (asking === undefined) {
      main.appendChild(make("Undo", "te-undo", "Undo the agent's change and put the table back as it was", () => {
        tableState.asking.set(edit.id, "");
        tableSig = "";
        renderTableEdits();
      }));
    }
    row.appendChild(main);
    if (asking !== undefined) {
      const sent = tableState.sent.has(edit.id);
      const ask = div("te-ask");
      const reason = document.createElement("input");
      reason.type = "text";
      reason.className = "te-reason";
      reason.value = asking;
      reason.placeholder = "Why? (optional)";
      reason.maxLength = REASON_MAX_CHARS;
      reason.disabled = busy || sent;
      reason.setAttribute("aria-label", "Reason for undoing this change (optional)");
      const confirm = (): void => {
        if (tableState.sent.has(edit.id)) return;
        tableState.sent.add(edit.id);
        tableSig = "";
        send("edit_undo", reason.value);
        renderTableEdits();
      };
      const cancel = (): void => {
        tableState.asking.delete(edit.id);
        tableSig = "";
        renderTableEdits();
      };
      reason.addEventListener("input", () => tableState.asking.set(edit.id, reason.value));
      reason.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          confirm();
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancel();
        }
      });
      ask.append(
        reason,
        make("Undo", "te-confirm", "Undo the agent's change", confirm, busy || sent),
        make("Cancel", "te-cancel", "Keep the change for now and decide later", cancel, busy || sent),
      );
      row.appendChild(ask);
    }
    return row;
  }

  // ---- the composer ----
  function renderSend(): void {
    const idle = canSend(status());
    send.replaceChildren(idle ? icon(ICONS.send, 16) : icon(ICONS.stop, 14, true));
    const label = idle ? "Send" : status() === "stopping" ? "Stopping" : "Stop";
    send.title = label;
    send.setAttribute("aria-label", label);
    send.disabled = idle ? input.value.trim() === "" : status() === "stopping";
  }
  function doSend(): void {
    const text = input.value.trim();
    if (!text || !canSend(status())) return;
    input.value = "";
    draft = "";
    autoGrow(input, INPUT_MAX_PX);
    renderSend();
    stick = true;
    request("send", { text });
  }
  // a message that is not typed in the composer (the summary card's button) goes the same way, and leaves what is being typed alone
  function sendText(text: string): void {
    if (!canSend(status())) return;
    stick = true;
    request("send", { text });
  }
  function onSendOrStop(): void {
    if (canSend(status())) doSend();
    else if (status() !== "stopping") request("stop");
  }
  input.addEventListener("input", () => {
    draft = input.value;
    autoGrow(input, INPUT_MAX_PX);
    renderSend();
    if (stick) list.scrollTop = list.scrollHeight; // the list got shorter or longer under the composer
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      doSend();
    }
  });

  // ---- the list: nodes are appended and patched in place, never rebuilt as a whole ----
  let stick = true; // follow the bottom unless the reader scrolled up
  list.addEventListener("scroll", () => {
    stick = followBottom(list.scrollTop, list.clientHeight, list.scrollHeight);
  });
  const nodes = new Map<string, { sig: string; node: HTMLElement }>();

  const keyed = <T extends HTMLElement>(el: T, key: string): T => {
    el.dataset.focus = key;
    return el;
  };
  // Rebuild a node's content and give focus back to the control that had it (found again by its data-focus key), or to `focusKey`
  // when the control that had it is gone; so that a keyboard user is not thrown to the start of the page by a refill.
  function refill(node: HTMLElement, fill: () => void, focusKey?: string): void {
    const active = shadow.activeElement as HTMLElement | null;
    const had = active && node.contains(active) ? active.dataset.focus ?? "" : "";
    const hadFocus = active !== null && node.contains(active);
    fill();
    for (const k of [had, focusKey ?? ""]) {
      const target = k ? node.querySelector<HTMLElement>(`[data-focus="${k}"]`) : null;
      if (target) {
        target.focus();
        return;
      }
    }
    if (hadFocus && !(shadow.activeElement && node.contains(shadow.activeElement))) input.focus(); // the control is gone (Go, Confirm): the composer is next
  }

  function fillGroup(node: HTMLElement, group: StepGroup, live: boolean): void {
    node.textContent = "";
    const open = openGroups.has(group.id);
    node.className = `steps${open ? " open" : ""}`;
    const fold = document.createElement("button");
    fold.type = "button";
    fold.className = "fold";
    fold.setAttribute("aria-expanded", String(open));
    fold.dataset.focus = "fold";
    const text = div("fold-text", "span");
    if (live) {
      fold.appendChild(div("spin", "span"));
      text.textContent = statusLabel(status(), statusNote());
      fold.appendChild(text);
      const count = div("fold-count", "span");
      count.textContent = `${group.steps.length} ${group.steps.length === 1 ? "step" : "steps"}`;
      fold.appendChild(count);
    } else {
      text.textContent = foldSummary(group);
      fold.appendChild(text);
    }
    fold.appendChild(icon(ICONS.chevronRight, 12));
    fold.lastElementChild?.classList.add("chev");
    fold.addEventListener("click", () => {
      if (openGroups.has(group.id)) openGroups.delete(group.id);
      else openGroups.add(group.id);
      renderList();
    });
    node.appendChild(fold);
    if (!open) return;
    const steps = div("step-list");
    for (const step of group.steps) {
      const row = div("step");
      const cellId = step.cell_id;
      const label = cellId
        ? button(step.text, "step-text link", () => scrollToCell(cellId))
        : div("step-text", "span");
      if (!cellId) label.textContent = step.text;
      else {
        label.title = "Show the cell";
        label.dataset.focus = `cell:${step.id}`;
      }
      row.appendChild(label);
      const mark = stepMark(step);
      if (mark) {
        const tag = div("tag bad", "span");
        tag.textContent = mark;
        row.appendChild(tag);
      }
      steps.appendChild(row);
      if (step.detail) {
        const shown = openDetails.has(step.id);
        const more = button(shown ? "Hide details" : "Details", "more", () => {
          if (openDetails.has(step.id)) openDetails.delete(step.id);
          else openDetails.add(step.id);
          renderList();
        });
        more.setAttribute("aria-expanded", String(shown));
        more.setAttribute("aria-label", `${shown ? "Hide" : "Show"} details of ${step.text}`);
        more.dataset.focus = `more:${step.id}`;
        row.appendChild(more);
        if (shown) {
          const raw = div("step-detail");
          raw.textContent = step.detail;
          steps.appendChild(raw);
        }
      }
    }
    node.appendChild(steps);
  }

  function fillDots(node: HTMLElement): void {
    node.textContent = "";
    node.className = "msg agent";
    node.setAttribute("role", "status");
    node.setAttribute("aria-label", "The agent is starting");
    const dots = div("dots");
    dots.append(div("", "span"), div("", "span"), div("", "span"));
    node.appendChild(dots);
  }

  function fillItem(node: HTMLElement, item: ChatItem): void {
    node.textContent = "";
    node.className = `msg ${item.role}`;
    node.title = item.time || "";
    if (item.role === "user") {
      const bubble = div("bubble");
      bubble.textContent = item.text;
      node.appendChild(bubble);
    } else if (item.role === "notice") {
      node.className = "notice";
      node.textContent = item.text;
    } else if (item.role === "note") {
      fillNote(node, item);
    } else if (item.role === "summary") {
      fillSummary(node, item, {
        busy: !canSend(status()),
        reviewer: isReviewer(),
        onAsk: () => sendText(askMessage(item.since ?? item.time)),
      });
    } else if (item.role === "plan") {
      fillPlan(node, item, {
        busy: !canSend(status()),
        reviewer: isReviewer(),
        onGo: () => {
          if (canSend(status())) request("plan_go", { item_id: item.id });
        },
        onChange: () => input.focus(),
      });
    } else {
      renderMarkdown(node, item.text);
      if (item.role === "agent" && item.detail === "interrupted") {
        const tag = div("stopped", "span");
        tag.textContent = "stopped";
        node.appendChild(tag);
      }
    }
  }

  function noteCard(confirmed: boolean): { card: HTMLElement; actions: HTMLElement } {
    const card = div("note-card");
    const headRow = div("note-head");
    const label = div("note-label", "span");
    label.textContent = confirmed ? "Annotation, confirmed" : "Suggestion";
    headRow.appendChild(label);
    card.appendChild(headRow);
    return { card, actions: headRow };
  }

  function fillNote(node: HTMLElement, item: ChatItem): void {
    const { card, actions } = noteCard(item.confirmed === true);
    const annotationId = item.annotation_id;
    if (annotationId && !isReviewer()) {
      if (item.confirmed !== true) {
        actions.append(keyed(iconButton("check", "Confirm the annotation", () => request("note_confirm", { annotation_id: annotationId })), "note-confirm"));
      }
      actions.append(
        keyed(iconButton("pencil", "Edit the annotation", () => editNote(node, item, annotationId)), "note-edit"),
        keyed(iconButton("trash", "Delete the annotation", () => confirmDelete(node, item, annotationId)), "note-delete"),
      );
    }
    const body = div("note-body");
    renderMarkdown(body, item.text);
    card.appendChild(body);
    if (item.detail) {
      const mark = div("mark");
      mark.textContent = item.detail;
      card.appendChild(mark);
    }
    node.appendChild(card);
  }

  function editNote(node: HTMLElement, item: ChatItem, annotationId: string): void {
    node.textContent = "";
    const { card } = noteCard(item.confirmed === true);
    const field = document.createElement("textarea");
    field.className = "edit";
    field.rows = 1;
    field.value = item.text;
    field.setAttribute("aria-label", "Annotation text");
    field.addEventListener("input", () => autoGrow(field, 12 * LINE_PX));
    const row = div("row");
    row.append(
      button("Cancel", "text-btn", () => refill(node, () => fillItem(node, item), "note-edit")),
      button("Save", "text-btn primary", () => {
        const text = field.value.trim();
        if (text && text !== item.text) request("note_edit", { annotation_id: annotationId, text });
        else refill(node, () => fillItem(node, item), "note-edit"); // nothing changed: just close the editor
      }),
    );
    card.append(field, row);
    node.appendChild(card);
    autoGrow(field, 12 * LINE_PX);
    field.focus();
  }

  // asks once, inside the card
  function confirmDelete(node: HTMLElement, item: ChatItem, annotationId: string): void {
    node.textContent = "";
    const { card } = noteCard(item.confirmed === true);
    const body = div("note-body");
    renderMarkdown(body, item.text);
    const ask = div("confirm");
    const question = div("", "span");
    question.textContent = "Delete this annotation?";
    ask.append(
      question,
      keyed(button("Cancel", "text-btn", () => refill(node, () => fillItem(node, item), "note-delete")), "confirm-cancel"),
      button("Delete", "text-btn danger", () => request("note_delete", { annotation_id: annotationId })),
    );
    card.append(body, ask);
    ask.style.marginTop = "8px";
    node.appendChild(card);
    node.querySelector<HTMLElement>('[data-focus="confirm-cancel"]')?.focus(); // the safe choice is where the keyboard lands
  }

  // Before the first message the framing is a card in the empty chat; after it, the Context chip under the composer
  let chatEmpty = true;
  let ready = false; // set after the first render: nothing is animated while the drawer is being built
  let composerAt: ComposerPlace = "dock";
  const reducedMotion = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // The one composer (the real textarea and send button) is a child of the card in an empty conversation and of the dock otherwise. When
  // it moves while the drawer shows, it is animated (FLIP: transform only); typed text, selection and focus stay with it.
  // `before` is the composer's box as the analyst saw it, taken before anything of this render pass changed. The move itself is made at
  // the end of the pass, but where the composer ended up is measured only in the next animation frame, before the paint: by then every
  // change of the pass (the chips, the Context block, the lock summary, the status) has settled, so the first frame is exactly `before`.
  let flipRun = 0;
  function placeComposer(before: DOMRect | null): void {
    const want = composerPlace(chatEmpty, isReviewer());
    if (want === composerAt) return;
    const active = shadow.activeElement as HTMLElement | null;
    const focused = active && composer.contains(active) ? active : null;
    const selection: [number, number] | null = focused === input ? [input.selectionStart, input.selectionEnd] : null;
    const scroll = input.scrollTop;
    if (want === "dock") {
      composerSlot.style.minHeight = `${composer.offsetHeight}px`; // the card keeps its shape while it fades
      dock.prepend(composer);
    } else {
      composerSlot.style.minHeight = "";
      composerSlot.appendChild(composer);
    }
    composerAt = want;
    if (focused) {
      focused.focus({ preventScroll: true }); // moving a node drops its focus
      if (selection) input.setSelectionRange(selection[0], selection[1]);
    }
    input.scrollTop = scroll;
    autoGrow(input, INPUT_MAX_PX);
    if (!before || !ready || reducedMotion()) return;
    const run = ++flipRun;
    requestAnimationFrame(() => {
      if (run !== flipRun || !composer.isConnected) return;
      autoGrow(input, INPUT_MAX_PX); // the width changed with the move: the height is settled before it is measured
      const delta = flipDelta(before, composer.getBoundingClientRect());
      if (delta) playFlip(composer, delta);
    });
  }

  // The empty chat fades away (opacity only, a Web Animation, so that it never depends on a style flush between two changes) once the
  // first message is in; with reduced motion it just goes
  let leaveTimer: ReturnType<typeof setTimeout> | null = null;
  let leaveAnimation: Animation | null = null;
  // The provider's notices and the "since you left" card are items of the list but not the conversation: with the card (or, for a reviewer,
  // the Context block) still to show, they flow one after the other in one scroll area (the main element) instead of lying over each
  // other, with no scrollbar of their own. Left as it is while the card fades.
  function syncBeside(): void {
    if (leaveAnimation) return;
    const beside = chatEmpty && !empty.hidden && (nodes.size > 0 || !contextEl.hidden);
    if (beside === main.classList.contains("beside")) return;
    main.classList.toggle("beside", beside);
    if (!beside && stick) list.scrollTop = list.scrollHeight; // the list is the scroller again: it follows the bottom as before
  }
  function stopLeaving(): void {
    if (leaveTimer) clearTimeout(leaveTimer);
    leaveTimer = null;
    leaveAnimation?.cancel();
    leaveAnimation = null;
    empty.classList.remove("leaving");
  }
  function showEmpty(show: boolean): void {
    if (show) {
      stopLeaving();
      empty.hidden = false;
      return;
    }
    if (empty.hidden || leaveTimer) return;
    if (!ready || reducedMotion() || !empty.isConnected || empty.offsetParent === null || typeof empty.animate !== "function") {
      empty.hidden = true;
      return;
    }
    const finish = (): void => {
      stopLeaving();
      empty.hidden = true;
      syncBeside();
    };
    empty.classList.add("leaving");
    leaveAnimation = empty.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS, easing: "ease-out", fill: "forwards" });
    leaveAnimation.onfinish = finish;
    leaveTimer = setTimeout(finish, LEAVE_MS + 80); // in case the animation never finishes (the tab is in the background)
  }

  // The Context block above the first message: the current framing, read-only, whatever the mode; none while the chat is empty (the
  // card shows it then) or when the framing is empty. Rebuilt only when what it shows changes.
  let contextKey = "";
  function renderContextBlock(framing = framingNow()): void {
    // shown whenever there is something to show and the card (which holds the editable context) is not
    const block: ContextBlock | null = composerPlace(chatEmpty, isReviewer()) === "card" ? null : contextBlock(framing);
    const key = JSON.stringify([block, block?.long ? contextExpanded : null]);
    if (key === contextKey) return;
    contextKey = key;
    contextEl.hidden = block === null;
    syncBeside();
    contextEl.textContent = "";
    if (!block) return;
    const label = div("context-label");
    label.textContent = "Context";
    contextEl.appendChild(label);
    if (block.text) {
      const text = div("context-text");
      text.textContent = block.text;
      text.classList.toggle("clamped", block.long && !contextExpanded);
      contextEl.appendChild(text);
    }
    if (block.files.length > 0) {
      const files = div("context-files");
      files.textContent = `${block.files.length === 1 ? "File" : "Files"}: ${block.files.join(", ")}`;
      contextEl.appendChild(files);
    }
    if (block.long) {
      const toggle = button(contextExpanded ? "Show less" : "Show more", "context-toggle", () => {
        contextExpanded = !contextExpanded;
        renderContextBlock();
        contextEl.querySelector<HTMLElement>(".context-toggle")?.focus(); // the button was rebuilt: the keyboard stays on it
      });
      toggle.setAttribute("aria-expanded", String(contextExpanded));
      contextEl.appendChild(toggle);
    }
    if (stick) list.scrollTop = list.scrollHeight;
  }

  // `seenBox`: where the composer was on screen before the update that moves it began (the list render takes it before it touches the list)
  function renderFraming(seenBox: DOMRect | null = null): void {
    const reviewer = isReviewer();
    const framing = framingNow();
    const busy = !canSend(status());
    const before = ready && composerPlace(chatEmpty, reviewer) !== composerAt ? seenBox : null;
    renderContextBlock(framing);
    startCard.hidden = reviewer;
    emptyTitle.hidden = !reviewer; // the card's own heading is the title when the card shows
    contextWrap.hidden = reviewer || chatEmpty;
    if (contextWrap.hidden && popover === "context") {
      popover = null;
      showPopover();
    }
    contextChip.replaceChildren(icon(ICONS.paperclip, 14), document.createTextNode(contextChipLabel(framing)), icon(ICONS.chevronDown, 12));
    newConversation.hidden = reviewer || (chatEmpty && isFramingEmpty(framing));
    newConversation.disabled = busy;
    for (const form of framingForms) form.refresh();
    placeComposer(before); // last: the dock is final when the composer joins it
  }

  function renderList(): void {
    const merged = mergeLive((model.get("chat_items") as ChatItem[] | undefined) ?? [], model.get("chat_live") as ChatLive | undefined)
      .filter((item) => !(item.live && !item.text)); // a reply with no text yet shows as the dots
    // When this render ends or starts the conversation the composer moves; where it is on screen now is taken before the list is touched
    // (new items above the card push it down, and that is not where the move starts from)
    const seenBox = ready && chatEmpty === hasConversation(merged) ? composer.getBoundingClientRect() : null;
    const entries = foldItems(merged);
    const pending = pendingIndicator(entries, status());
    const last = entries[entries.length - 1];
    const liveGroup = pending === "group" && last?.kind === "steps" ? last.id : "";
    const liveNote = liveGroup ? `${status()}|${statusNote()}` : "";

    const wanted: { key: string; sig: string; fill: (node: HTMLElement) => void }[] = entries.map((entry: Entry) => {
      if (entry.kind === "steps") {
        const live = entry.id === liveGroup;
        const sig = JSON.stringify([
          "steps", entry.steps.map(itemSignature), live, live ? liveNote : "", openGroups.has(entry.id), entry.steps.map((s) => openDetails.has(s.id)),
        ]);
        return { key: entry.id, sig, fill: (node) => fillGroup(node, entry, live) };
      }
      const item = entry.item;
      const sig = JSON.stringify([itemSignature(item), isReviewer(), item.role === "plan" || item.role === "summary" ? canSend(status()) : null]);
      return { key: item.id, sig, fill: (node) => fillItem(node, item) };
    });
    if (pending === "dots") wanted.push({ key: "__pending__", sig: "dots", fill: fillDots });

    const seen = new Set<string>();
    wanted.forEach(({ key, sig, fill }, index) => {
      seen.add(key);
      let entry = nodes.get(key);
      if (!entry) {
        entry = { sig, node: div("msg") };
        fill(entry.node);
        nodes.set(key, entry);
      } else if (entry.sig !== sig) {
        entry.sig = sig;
        const node = entry.node;
        refill(node, () => fill(node));
      }
      const at = list.children[index + 1]; // the Context block is the first child
      if (at !== entry.node) list.insertBefore(entry.node, at ?? null);
    });
    for (const [key, entry] of nodes) {
      if (seen.has(key)) continue;
      entry.node.remove();
      nodes.delete(key);
    }
    const nowEmpty = !hasConversation(merged); // notices and the summary card are not the conversation
    const changed = chatEmpty !== nowEmpty;
    if (nowEmpty) showEmpty(true);
    // the card stays (fading) while the composer leaves it, so that it is measured where it was
    if (changed) {
      chatEmpty = nowEmpty;
      if (nowEmpty) contextExpanded = false; // a new conversation shows its Context block collapsed again
      renderFraming(seenBox);
    }
    if (!nowEmpty) showEmpty(false);
    syncBeside();
    if (stick) list.scrollTop = list.scrollHeight;
  }

  // ---- the model chip, the empty state, the locks ----
  function renderHeader(): void {
    const cfg = config();
    emptyNote.textContent = cfg.notice ?? "";
    emptyNote.hidden = !cfg.notice;
    renderPlanChip();
    const models = cfg.models ?? [];
    modelWrap.hidden = models.length === 0;
    const current = cfg.model ?? models[0] ?? "";
    modelChip.replaceChildren(icon(ICONS.sparkle, 14), document.createTextNode(modelLabel(current)), icon(ICONS.chevronDown, 12));
    modelPop.textContent = "";
    for (const name of models) {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "option";
      option.setAttribute("aria-pressed", String(name === current));
      const text = div("", "span");
      text.textContent = modelLabel(name);
      option.appendChild(text);
      if (name === current) option.appendChild(icon(["M3.5 8.5 6.5 11.5 12.5 5"], 14));
      option.addEventListener("click", () => {
        popover = null;
        showPopover();
        if (name !== current) request("model", { name });
      });
      modelPop.appendChild(option);
    }
    pendingLocks = settlePending(unlockedNow(), pendingLocks);
    syncLocks();
  }

  // "Plan first": the agent answers with a plan and waits for Go. Offered only when the provider says whether it is on.
  function renderPlanChip(): void {
    const on = config().plan_first;
    planChip.hidden = typeof on !== "boolean" || isReviewer();
    planChip.setAttribute("aria-checked", String(on === true));
    planChip.setAttribute("aria-label", "Plan first"); // role=switch and aria-checked say the state
    planChip.title = on === true ? "The agent shows a plan and waits for Go before it changes anything" : "The agent acts on your message at once";
    planChip.disabled = !canSend(status());
    planChip.replaceChildren(...(on === true ? [icon(ICONS.check, 12)] : []), document.createTextNode("Plan first"));
  }

  function renderStatus(): void {
    const current = status();
    const busy = !canSend(current);
    banner.hidden = current !== "error";
    if (current === "error") banner.textContent = statusLabel(current, statusNote());
    modelChip.disabled = busy;
    renderPlanChip();
    if (busy && popover === "model") {
      popover = null;
      showPopover();
    }
    renderSend();
    renderTableEdits();
    renderList();
    renderFraming();
    locks?.refresh();
    renderLocks();
    marks.refresh();
  }

  // ---- open and closed, and the room it takes from the page ----
  const key = storageKey(location.pathname, location.search);
  let open = shouldStartOpen(readStored(key), ((model.get("chat_items") as unknown[] | undefined) ?? []).length);
  let saved: { el: HTMLElement; props: SavedProperty[] }[] = [];
  let roomRun = 0;

  function restoreRoom(): void {
    for (const { el, props } of saved) {
      for (const { name, value, priority } of props) {
        if (value === "") el.style.removeProperty(name);
        else el.style.setProperty(name, value, priority);
      }
    }
    saved = [];
  }
  function narrow(el: HTMLElement, positioned: boolean): void {
    const names: SavedProperty["name"][] = positioned ? ["position", "width"] : ["width"];
    saved.push({
      el,
      props: names.map((name) => ({ name, value: el.style.getPropertyValue(name), priority: el.style.getPropertyPriority(name) })),
    });
    if (positioned) el.style.position = "relative";
    el.style.width = `calc(100% - ${width}px)`;
  }
  // The page is narrowed so nothing is covered. #root first (app mode has only that; edit mode keeps marimo's own buttons beside the
  // cells); when that did not move the cells of edit mode (#app), #app is narrowed instead. Narrow windows, or a page with neither:
  // the drawer overlays the page.
  function applyRoom(): void {
    roomRun += 1;
    const run = roomRun;
    restoreRoom();
    if (!open) return;
    const root = document.getElementById("root");
    const app = document.getElementById("app");
    const target = pickRoomTarget(window.innerWidth, root !== null, app !== null, false);
    if (target === "root" && root) {
      narrow(root, true);
      if (app) {
        requestAnimationFrame(() => {
          if (run !== roomRun || app.getBoundingClientRect().right <= window.innerWidth - width + 2) return;
          restoreRoom();
          if (pickRoomTarget(window.innerWidth, true, true, true) === "app") narrow(app, false);
        });
      }
    } else if (target === "app" && app) {
      narrow(app, false);
    }
  }

  function setOpen(next: boolean): void {
    open = next;
    try {
      localStorage.setItem(key, next ? "1" : "0");
    } catch {
      // the notebook just does not remember
    }
    show();
    if (open) input.focus();
  }
  function show(): void {
    panel.hidden = !open;
    handle.hidden = open;
    applyRoom();
    if (open) {
      stick = true;
      list.scrollTop = list.scrollHeight;
      autoGrow(input, INPUT_MAX_PX);
    }
  }

  // ---- theme, and following the window ----
  function applyTheme(): void {
    wrap.dataset.theme = themeIsDark() ? "dark" : "light";
    marks.refresh();
  }
  const themeObserver = new MutationObserver(applyTheme);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  themeObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  const onResize = (): void => applyRoom();
  window.addEventListener("resize", onResize);

  applyTheme();
  showPopover();
  renderHeader();
  renderStatus();
  document.body.appendChild(host);
  show();
  ready = true;

  return {
    mount,
    items: renderList,
    status: renderStatus,
    edits: () => marks.refresh(),
    tableEdits: renderTableEdits,
    framing: () => renderFraming(),
    config: () => {
      renderHeader();
      renderStatus();
    },
    destroy() {
      stopLeaving(); // the fade, its timer, a move still to be measured and the one running all end with the drawer
      flipRun += 1;
      cancelFlip(composer);
      roomRun += 1;
      restoreRoom();
      themeObserver.disconnect();
      window.removeEventListener("resize", onResize);
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("keydown", onEscape);
      locks?.stop(); // the icons live and die with the drawer's owner
      locks = null;
      marks.stop(); // and so do the marks on edited cells
      draft = input.value;
      for (const form of framingForms) form.destroy();
      chatRequests.flush(); // what the form just sent, and anything still waiting, is not lost with the drawer
      host.remove();
    },
  };
}

// The visible mount owns the drawer. Both mounts share one model, so when none is visible any live one will do (the drawer is the
// page's, not the sidebar's); when the owner is gone or another mount is the visible one, ownership moves and the drawer is rebuilt.
function reconcile(): void {
  const isVisible = (m: Mount): boolean => m.el.offsetParent !== null;
  for (const m of mounts) {
    if (m.el.isConnected) m.wasConnected = true;
    else if (m.wasConnected) m.stop(); // the widget was torn down (its cell ran again, or the page changed)
  }
  const live = [...mounts].filter((m) => m.el.isConnected && m.model.get("chat_enabled"));
  const visible = live.find(isVisible);
  let next: Mount | null = owner && live.includes(owner) ? owner : null;
  if (visible && (!next || !isVisible(next))) next = visible;
  if (!next) next = live[0] ?? null;
  if (next === owner) return;
  drawer?.destroy();
  drawer = null;
  owner = next;
  if (owner) drawer = createDrawer(owner);
}

function stopMount(mount: Mount): void {
  mount.stopped = true;
  mounts.delete(mount);
  reconcile();
}

// Started by every mount of the widget; returns what stops this mount. Only the owning mount shows the drawer. Without a chat provider
// (`chat_enabled` false) nothing is armed: no observer, no timer, no listener.
export function armChatDrawer(model: ChatModel, el: HTMLElement, root: HTMLElement): () => void {
  if (!model.get("chat_enabled")) return () => {};
  const mount: Mount = { model, el, root, stopped: false, wasConnected: false, stop };
  mounts.add(mount);
  const ifOwner = (update: (d: Drawer) => void) => (): void => {
    if (owner === mount && drawer) update(drawer);
  };
  const forwards: [string, () => void][] = [
    ["change:chat_items", ifOwner((d) => d.items())],
    ["change:chat_live", ifOwner((d) => d.items())],
    ["change:chat_status", ifOwner((d) => d.status())],
    ["change:chat_config", ifOwner((d) => d.config())],
    ["change:unlocked_cells", ifOwner((d) => d.config())],
    ["change:cell_edits", ifOwner((d) => d.edits())],
    ["change:table_edits", ifOwner((d) => d.tableEdits())],
    ["change:chat_framing", ifOwner((d) => d.framing())],
    ["change:chat_enabled", reconcile],
  ];
  for (const [event, callback] of forwards) model.on(event, callback);
  const observer = new ResizeObserver(reconcile);
  observer.observe(root);
  const timer = setInterval(reconcile, 1500);
  window.addEventListener("resize", reconcile);
  function stop(): void {
    if (mount.stopped) return;
    clearInterval(timer);
    observer.disconnect();
    window.removeEventListener("resize", reconcile);
    for (const [event, callback] of forwards) model.off?.(event, callback);
    stopMount(mount);
  }
  reconcile();
  return stop;
}
