// The chat drawer: one host on document.body with its own shadow root, fixed at the right edge of the page, outside the sidebar the
// panel lives in. marimo mounts the widget twice (desktop and mobile), so the visible mount owns the drawer and ownership can move;
// the drawer is rebuilt from the traits then, and only the unsent text is kept outside them. The logic that needs no DOM is in
// chat-items.ts (tested); this file builds and patches nodes.
import { startCellLocks, type CellLocks } from "./cell-locks";
import { clean, isUnlocked, knownCells, lockAll, toggleCell, unlockAll } from "./lock-set";
import {
  canSend, followBottom, itemSignature, lockSummary, mergeLive, newRequestId, pickRoomTarget, shouldStartOpen, splitSegments,
  statusLabel, storageKey,
  type ChatConfig, type ChatItem, type ChatLive,
} from "./chat-items";

interface ChatModel {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  save_changes(): void;
  on(event: string, callback: () => void): void;
  off?(event: string, callback: () => void): void;
}

const WIDTH_PX = 360;
const HOST_ID = "pmprov-chat-host";
// below marimo's toasts (z-index 100)
const Z_INDEX = "40";

// The page's chat styles: the widget's own stylesheet is scoped to its shadow root and does not reach this one.
const CSS = `
.wrap { --bg:#F8FAFC; --fg:#0F172A; --muted:#64748B; --border:#E2E8F0; --card:#FFFFFF; --accent:#0EA5E9; --user:#E0F2FE; --deny:#B91C1C;
  --code:#E2E8F0; --note-bg:#EDE9FE; --note-fg:#6D28D9;
  font: 13px/1.45 ui-sans-serif, system-ui, sans-serif; color: var(--fg); }
.wrap[data-theme="dark"] { --bg:#0F172A; --fg:#F8FAFC; --muted:#94A3B8; --border:#334155; --card:#1E293B; --user:#0C4A6E; --deny:#FCA5A5;
  --code:#334155; --note-bg:#4C1D95; --note-fg:#DDD6FE; }
[hidden] { display: none !important; }
button, select, textarea { font: inherit; color: inherit; }
.drawer { pointer-events: auto; width: ${WIDTH_PX}px; max-width: 100vw; height: 100%; box-sizing: border-box; display: flex; flex-direction: column;
  background: var(--bg); border-left: 1px solid var(--border); box-shadow: -4px 0 12px rgba(15, 23, 42, 0.08); }
.handle { pointer-events: auto; position: absolute; right: 0; top: 40%; writing-mode: vertical-rl; padding: 10px 6px; cursor: pointer;
  background: var(--bg); border: 1px solid var(--border); border-right: none; border-radius: 8px 0 0 8px; }
.head { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-bottom: 1px solid var(--border); flex: 0 0 auto; }
.title { font-weight: 700; flex: 1 1 auto; }
.model { max-width: 140px; border: 1px solid var(--border); border-radius: 6px; background: var(--card); padding: 2px 4px; }
.model:disabled { opacity: 0.55; }
.close { border: none; background: transparent; cursor: pointer; font-size: 18px; line-height: 1; padding: 2px 6px; }
.lock { font-size: 12px; color: var(--muted); padding: 4px 10px 0; flex: 0 0 auto; }
.bulk { display: flex; gap: 6px; padding: 4px 10px 0; flex: 0 0 auto; }
.bulk button { border: 1px solid var(--border); background: var(--card); border-radius: 6px; padding: 2px 8px; cursor: pointer; font-size: 12px; }
.bulk button:disabled, .checklist input:disabled { opacity: 0.55; cursor: default; }
.checklist { margin: 4px 10px 0; padding: 4px 8px; max-height: 120px; overflow-y: auto; border: 1px solid var(--border); border-radius: 6px;
  background: var(--card); flex: 0 0 auto; font-size: 12px; }
.checklist label { display: flex; gap: 6px; align-items: center; padding: 1px 0; overflow-wrap: anywhere; }
.status { font-size: 12px; color: var(--muted); padding: 4px 10px; flex: 0 0 auto; }
.status.error { color: var(--deny); }
.list { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 8px; }
.empty { color: var(--muted); font-style: italic; padding: 16px 12px; }
.msg { border: 1px solid var(--border); border-radius: 10px; padding: 6px 10px; background: var(--card); min-width: 0; overflow-wrap: anywhere; }
.msg.user { background: var(--user); margin-left: 24px; }
.msg.agent { margin-right: 24px; }
.msg.live::after { content: "\\2026"; color: var(--muted); }
.msg.notice { border-style: dashed; background: transparent; color: var(--muted); font-style: italic; text-align: center; }
.msg.tool { padding: 3px 8px; font-size: 12px; background: transparent; }
.msg.note { border-left: 4px solid var(--note-fg); }
.line { white-space: pre-wrap; }
.time { display: block; font-size: 10px; color: var(--muted); margin-top: 2px; }
code { background: var(--code); border-radius: 4px; padding: 0 3px; font-family: ui-monospace, monospace; font-size: 12px; }
pre { background: var(--code); border-radius: 6px; padding: 6px 8px; margin: 4px 0; overflow-x: auto; font-family: ui-monospace, monospace; font-size: 12px; white-space: pre; }
.tool-row { display: flex; gap: 6px; align-items: baseline; cursor: default; }
.tool-row.has-detail { cursor: pointer; }
.tool-name { font-weight: 600; flex: 0 0 auto; }
.tool-text { color: var(--muted); min-width: 0; }
.denied { color: var(--deny); font-weight: 600; flex: 0 0 auto; }
.msg.tool.is-denied { border-color: var(--deny); }
.note-label { display: inline-block; font-size: 10px; font-weight: 600; padding: 2px 6px; border-radius: 999px; background: var(--note-bg); color: var(--note-fg); margin-bottom: 4px; }
.mark { font-size: 11px; font-style: italic; color: var(--muted); margin-top: 4px; }
.actions { display: flex; gap: 6px; margin-top: 6px; }
.actions button, .send { border: 1px solid var(--border); background: var(--card); border-radius: 6px; padding: 3px 10px; cursor: pointer; }
.send { background: var(--accent); border-color: var(--accent); color: white; font-weight: 600; }
.send.stop { background: var(--deny); border-color: var(--deny); }
.send:disabled { opacity: 0.55; cursor: default; }
.edit { width: 100%; box-sizing: border-box; min-height: 60px; resize: vertical; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); padding: 4px 6px; }
.foot { display: flex; gap: 8px; align-items: flex-end; padding: 8px 10px; border-top: 1px solid var(--border); flex: 0 0 auto; }
.input { flex: 1 1 auto; min-width: 0; box-sizing: border-box; resize: none; height: 54px; border: 1px solid var(--border); border-radius: 8px; background: var(--card); padding: 6px 8px; }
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
  destroy(): void;
}

const mounts = new Set<Mount>();
let owner: Mount | null = null;
let drawer: Drawer | null = null;
// the typed-but-unsent text: the one thing kept outside the traits, so that it survives an ownership move
let draft = "";

function div(className: string, tag = "div"): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
}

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

// Text as plain text with line breaks, `code` spans and fenced blocks, all through textContent
function renderText(into: HTMLElement, text: string): void {
  for (const segment of splitSegments(text)) {
    if (segment.kind === "text") {
      const line = div("line", "span");
      line.textContent = segment.text;
      into.appendChild(line);
    } else {
      const node = document.createElement(segment.kind === "code" ? "code" : "pre");
      node.textContent = segment.text;
      into.appendChild(node);
    }
  }
}

function createDrawer(mount: Mount): Drawer {
  const model = mount.model;
  document.getElementById(HOST_ID)?.remove(); // never a second host
  const host = document.createElement("div");
  host.id = HOST_ID;
  Object.assign(host.style, { position: "fixed", top: "0", right: "0", bottom: "0", zIndex: Z_INDEX, pointerEvents: "none" });
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = CSS;
  shadow.appendChild(style);
  const wrap = div("wrap");
  wrap.style.height = "100%";
  shadow.appendChild(wrap);

  const handle = button("Chat", "handle", () => setOpen(true));
  handle.title = "Open the chat";
  const panel = div("drawer", "section");
  wrap.append(handle, panel);

  const head = div("head");
  const title = div("title", "span");
  title.textContent = "Chat";
  const modelPicker = document.createElement("select");
  modelPicker.className = "model";
  modelPicker.setAttribute("aria-label", "Model");
  modelPicker.addEventListener("change", () => request("model", { name: modelPicker.value }));
  const close = button("×", "close", () => setOpen(false));
  close.title = "Close the chat";
  close.setAttribute("aria-label", "Close the chat");
  head.append(title, modelPicker, close);
  const lock = div("lock");
  const bulk = div("bulk");
  const unlockAllButton = button("Unlock all", "", () => sendLocks(unlockAll(knownIds())));
  const lockAllButton = button("Lock all", "", () => sendLocks(lockAll()));
  bulk.append(unlockAllButton, lockAllButton);
  const checklist = div("checklist");
  checklist.setAttribute("role", "group");
  checklist.setAttribute("aria-label", "Cells the agent may edit");
  const statusLine = div("status");
  const list = div("list");
  const empty = div("empty");
  const foot = div("foot");
  const input = document.createElement("textarea");
  input.className = "input";
  input.placeholder = "Ask the agent (Enter sends, Shift+Enter for a new line)";
  input.value = draft;
  const send = button("Send", "send", onSendOrStop);
  foot.append(input, send);
  panel.append(head, lock, bulk, checklist, statusLine, list, empty, foot);

  function request(kind: string, extra: Record<string, unknown> = {}): void {
    model.set("chat_request", { id: newRequestId(), kind, ...extra });
    model.save_changes();
  }

  // ---- cell locks: icons on the page's cells (cell-locks.ts), or a checklist when the page has no cell elements ----
  const unlockedNow = (): string[] => (model.get("unlocked_cells") as string[] | undefined) ?? [];
  const knownIds = (): string[] => knownCells((config().cells ?? []).map((c) => c.id), locks?.pageIds() ?? []);
  function sendLocks(ids: string[]): void {
    if (!canSend(status())) return;
    request("locks", { cell_ids: clean(ids, knownIds()) });
  }
  let locks: CellLocks | null = null;
  let iconsAvailable: boolean | null = null; // null: still looking for the cells
  function syncLocks(): void {
    const wantIcons = config().lock_ui === "cells";
    if (wantIcons && !locks) {
      locks = startCellLocks({
        state: () => ({ unlocked: unlockedNow(), busy: !canSend(status()) }),
        onToggle: (id) => sendLocks(toggleCell(unlockedNow(), knownIds(), id)),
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
    bulk.hidden = !cellsMode;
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
          sendLocks(toggleCell(unlockedNow(), knownIds(), cell.id));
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

  const status = (): string => ((model.get("chat_status") as { status?: string } | undefined)?.status ?? "idle");
  const config = (): ChatConfig => (model.get("chat_config") as ChatConfig | undefined) ?? {};

  function doSend(): void {
    const text = input.value.trim();
    if (!text || !canSend(status())) return;
    input.value = "";
    draft = "";
    stick = true;
    request("send", { text });
  }
  function onSendOrStop(): void {
    if (canSend(status())) doSend();
    else if (status() !== "stopping") request("stop");
  }
  input.addEventListener("input", () => {
    draft = input.value;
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
  const expanded = new Set<string>(); // tool lines whose detail is open

  function fillItem(node: HTMLElement, item: ChatItem): void {
    node.textContent = "";
    node.className = `msg ${item.role}${item.live ? " live" : ""}${item.role === "tool" && item.allowed === false ? " is-denied" : ""}`;
    if (item.role === "tool") {
      const row = div("tool-row");
      const name = div("tool-name", "span");
      name.textContent = item.tool ?? "tool";
      const text = div("tool-text", "span");
      text.textContent = item.text;
      row.append(name, text);
      if (item.allowed === false) {
        const denied = div("denied", "span");
        denied.textContent = "denied";
        row.appendChild(denied);
      }
      node.appendChild(row);
      if (item.detail) {
        row.classList.add("has-detail");
        const detail = document.createElement("pre");
        detail.textContent = item.detail;
        detail.hidden = !expanded.has(item.id);
        row.addEventListener("click", () => {
          if (expanded.has(item.id)) expanded.delete(item.id);
          else expanded.add(item.id);
          detail.hidden = !expanded.has(item.id);
        });
        node.appendChild(detail);
      }
      return;
    }
    if (item.role === "note") {
      const label = div("note-label", "span");
      label.textContent = "Note";
      node.appendChild(label);
    }
    const body = div("body");
    renderText(body, item.text);
    node.appendChild(body);
    if (item.role === "note") {
      if (item.detail) {
        const mark = div("mark");
        mark.textContent = item.detail;
        node.appendChild(mark);
      }
      if (item.annotation_id && model.get("mode") !== "reviewer") {
        const actions = div("actions");
        const annotationId = item.annotation_id;
        actions.append(
          button("Edit", "", () => editNote(node, item, annotationId)),
          button("Delete", "", () => request("note_delete", { annotation_id: annotationId })),
        );
        node.appendChild(actions);
      }
    }
    if (item.time && item.role !== "notice") {
      const time = div("time", "span");
      time.textContent = item.time;
      node.appendChild(time);
    }
  }

  function editNote(node: HTMLElement, item: ChatItem, annotationId: string): void {
    node.textContent = "";
    const field = document.createElement("textarea");
    field.className = "edit";
    field.value = item.text;
    field.setAttribute("aria-label", "Note text");
    const actions = div("actions");
    actions.append(
      button("Save", "", () => {
        const text = field.value.trim();
        if (text) request("note_edit", { annotation_id: annotationId, text });
        else fillItem(node, item);
      }),
      button("Cancel", "", () => fillItem(node, item)),
    );
    node.append(field, actions);
    field.focus();
  }

  function renderList(): void {
    const merged = mergeLive((model.get("chat_items") as ChatItem[] | undefined) ?? [], model.get("chat_live") as ChatLive | undefined);
    const seen = new Set<string>();
    merged.forEach((item, index) => {
      seen.add(item.id);
      const sig = itemSignature(item);
      let entry = nodes.get(item.id);
      if (!entry) {
        entry = { sig, node: div("msg") };
        fillItem(entry.node, item);
        nodes.set(item.id, entry);
      } else if (entry.sig !== sig || entry.node.classList.contains("live") !== Boolean(item.live)) {
        entry.sig = sig;
        fillItem(entry.node, item);
      }
      const at = list.children[index];
      if (at !== entry.node) list.insertBefore(entry.node, at ?? null);
    });
    for (const [id, entry] of nodes) {
      if (seen.has(id)) continue;
      entry.node.remove();
      nodes.delete(id);
    }
    empty.hidden = merged.length > 0;
    if (stick) list.scrollTop = list.scrollHeight;
  }

  function renderHeader(): void {
    const cfg = config();
    empty.textContent = cfg.notice ?? "";
    const models = cfg.models ?? [];
    modelPicker.hidden = models.length === 0;
    if (modelPicker.dataset.models !== models.join("\n")) {
      modelPicker.dataset.models = models.join("\n");
      modelPicker.textContent = "";
      for (const name of models) {
        const option = document.createElement("option");
        option.value = name;
        option.textContent = name;
        modelPicker.appendChild(option);
      }
    }
    if (cfg.model !== undefined) modelPicker.value = cfg.model;
    const unlocked = (model.get("unlocked_cells") as string[] | undefined) ?? [];
    const summary = lockSummary(cfg, unlocked);
    lock.textContent = summary;
    lock.hidden = summary === "";
    syncLocks();
  }

  function renderStatus(): void {
    const state = (model.get("chat_status") as { status?: string; note?: string } | undefined) ?? {};
    const current = state.status ?? "idle";
    const label = statusLabel(current, state.note ?? "");
    statusLine.textContent = label;
    statusLine.hidden = label === "";
    statusLine.className = `status${current === "error" ? " error" : ""}`;
    modelPicker.disabled = !canSend(current);
    send.textContent = canSend(current) ? "Send" : "Stop";
    send.className = `send${canSend(current) ? "" : " stop"}`;
    send.disabled = current === "stopping";
    locks?.refresh();
    renderLocks();
  }

  // ---- open and closed, and the room it takes from the page ----
  const key = storageKey(location.pathname, location.search);
  let open = shouldStartOpen(readStored(key), ((model.get("chat_items") as unknown[] | undefined) ?? []).length);
  let saved: { el: HTMLElement; style: string | null }[] = [];
  let roomRun = 0;

  function restoreRoom(): void {
    for (const { el, style } of saved) {
      if (style === null) el.removeAttribute("style");
      else el.setAttribute("style", style);
    }
    saved = [];
  }
  function narrow(el: HTMLElement, positioned: boolean): void {
    saved.push({ el, style: el.getAttribute("style") });
    if (positioned) el.style.position = "relative";
    el.style.width = `calc(100% - ${WIDTH_PX}px)`;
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
          if (run !== roomRun || app.getBoundingClientRect().right <= window.innerWidth - WIDTH_PX + 2) return;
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
  }
  function show(): void {
    panel.hidden = !open;
    handle.hidden = open;
    applyRoom();
    if (open) {
      stick = true;
      list.scrollTop = list.scrollHeight;
    }
  }

  // ---- theme, and following the window ----
  function applyTheme(): void {
    wrap.dataset.theme = themeIsDark() ? "dark" : "light";
  }
  const themeObserver = new MutationObserver(applyTheme);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  themeObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  const onResize = (): void => applyRoom();
  window.addEventListener("resize", onResize);

  applyTheme();
  renderHeader();
  renderStatus();
  renderList();
  show();
  document.body.appendChild(host);

  return {
    mount,
    items: renderList,
    status: renderStatus,
    config: () => {
      renderHeader();
      renderStatus();
    },
    destroy() {
      roomRun += 1;
      restoreRoom();
      themeObserver.disconnect();
      window.removeEventListener("resize", onResize);
      locks?.stop(); // the icons live and die with the drawer's owner
      locks = null;
      draft = input.value;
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

// Started by every mount of the widget; returns what stops this mount. Only the owning mount shows the drawer.
export function armChatDrawer(model: ChatModel, el: HTMLElement, root: HTMLElement): () => void {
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
