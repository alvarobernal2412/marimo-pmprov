// The analyst's framing form, built from the logic in chat-framing.ts: two growing text fields (Question, Assumptions), an "Attach files"
// button that also takes files dropped on the form, and the list of attached files with a remove button each. The drawer shows one in
// the empty chat (the "Before you start" card) and one in the popover of the Context chip. What is shared between them lives at module
// level: the files still being added, the last notice and the last texts sent. Text goes in through textContent and value only.
import { autoGrow, button, div, icon, ICONS } from "./chat-dom";
import {
  PENDING_TIMEOUT_MS, describeFile, echoValue, framingChanged, refuseFile, safeFileName, settlePending, type Framing, type PendingFile,
} from "./chat-framing";

export interface FramingFormOptions {
  framing(): Framing;
  // true while the agent works: nothing can be changed then
  busy(): boolean;
  sendFraming(question: string, assumptions: string): void;
  addFile(name: string, base64: string): void;
  removeFile(name: string): void;
}

export interface FramingForm {
  node: HTMLElement;
  refresh(): void;
  focus(): void;
  destroy(): void;
}

const LINE_PX = 21;
const GROW_MAX_PX = 5 * LINE_PX + 16;
const SEND_DELAY_MS = 600;

export const FRAMING_STYLES = `
.start-card { box-sizing: border-box; width: 100%; margin-top: 16px; padding: 12px; border: 1px solid var(--line); border-radius: 12px; text-align: left; }
.start-title { font-weight: 600; }
.start-note { margin: 0 0 8px; font-size: 13px; color: var(--muted); }
.frame { display: flex; flex-direction: column; gap: 8px; }
.frame.drop { outline: 2px dashed var(--accent); outline-offset: 4px; border-radius: 8px; }
.frame-row { display: flex; flex-direction: column; gap: 4px; }
.frame-label { font-size: 12px; font-weight: 600; color: var(--muted); }
.frame-field { display: block; width: 100%; box-sizing: border-box; resize: none; overflow: hidden; padding: 8px; border: 1px solid var(--line);
  border-radius: 8px; background: var(--bg); line-height: ${LINE_PX}px; }
.frame-field:disabled { opacity: 0.55; }
.frame-attach { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.frame-attach .text-btn { display: inline-flex; align-items: center; gap: 4px; }
.frame-hint { font-size: 12px; color: var(--muted); }
.frame-files { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
.frame-file { display: flex; align-items: center; gap: 8px; min-height: 28px; }
.frame-file-text { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.frame-file-detail { display: block; font-size: 12px; color: var(--muted); }
.frame-notice { font-size: 12px; color: var(--danger); }
`;

// ---- shared by every form of the drawer ----
const forms = new Set<{ refresh(): void }>();
let pending: PendingFile[] = [];
let notice = "";
let sent: { question: string; assumptions: string; at: number } | null = null;
let expiry: ReturnType<typeof setTimeout> | null = null;
// files are read and sent one after another: ten 10 MB files are not ten 14 MB messages at once
let reading: Promise<void> = Promise.resolve();

function refreshAll(): void {
  for (const form of forms) form.refresh();
}

function scheduleExpiry(): void {
  if (expiry) clearTimeout(expiry);
  expiry = pending.length > 0 ? setTimeout(refreshAll, PENDING_TIMEOUT_MS + 100) : null;
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const result = String(reader.result ?? "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}

const isFocused = (field: HTMLElement): boolean => (field.getRootNode() as ShadowRoot | Document).activeElement === field;

export function createFramingForm(options: FramingFormOptions): FramingForm {
  const node = div("frame");
  node.setAttribute("role", "group");
  node.setAttribute("aria-label", "Framing of the analysis");

  const field = (label: string, placeholder: string): { row: HTMLElement; input: HTMLTextAreaElement } => {
    const row = div("frame-row", "label");
    const text = div("frame-label", "span");
    text.textContent = label;
    const input = document.createElement("textarea");
    input.className = "frame-field";
    input.rows = 2;
    input.placeholder = placeholder;
    input.setAttribute("aria-label", label);
    row.append(text, input);
    return { row, input };
  };
  const question = field("Question", "What do you want to find out?");
  const assumptions = field("Assumptions", "What should the agent take as given?");
  const grow = (input: HTMLTextAreaElement): void => {
    if (input.isConnected && input.clientWidth > 0) autoGrow(input, GROW_MAX_PX); // a hidden form has no height to measure
  };

  const attach = div("frame-attach");
  const picker = document.createElement("input");
  picker.type = "file";
  picker.multiple = true;
  picker.accept = ".txt,.md,.markdown,.pdf";
  picker.hidden = true;
  picker.setAttribute("aria-hidden", "true");
  picker.tabIndex = -1;
  const attachButton = button("", "text-btn", () => picker.click());
  attachButton.append(icon(ICONS.paperclip, 14), document.createTextNode("Attach files"));
  attachButton.setAttribute("aria-label", "Attach files");
  const hint = div("frame-hint", "span");
  hint.textContent = ".txt, .md, .pdf, up to 10 MB each";
  attach.append(attachButton, hint, picker);

  const list = document.createElement("ul");
  list.className = "frame-files";
  list.setAttribute("aria-label", "Attached files");
  const notices = div("frame-notice");
  notices.setAttribute("role", "status");
  node.append(question.row, assumptions.row, attach, list, notices);

  // ---- the texts: sent when she pauses or leaves the field, and only when they changed ----
  let timer: ReturnType<typeof setTimeout> | null = null;
  function flush(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    if (options.busy()) return;
    const f = options.framing();
    const base = sent ?? { question: f.question, assumptions: f.assumptions };
    if (!framingChanged(base, question.input.value, assumptions.input.value)) return;
    // both fields always go together, whichever one changed
    sent = { question: question.input.value, assumptions: assumptions.input.value, at: Date.now() };
    options.sendFraming(sent.question, sent.assumptions);
  }
  for (const input of [question.input, assumptions.input]) {
    input.addEventListener("input", () => {
      grow(input);
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, SEND_DELAY_MS);
    });
    input.addEventListener("blur", () => {
      flush();
      refresh(); // what the provider made of the text (trimmed, say) is shown now that the field is left
    });
  }

  // ---- the files ----
  function addFiles(files: File[]): void {
    if (files.length === 0) return;
    if (options.busy()) {
      notice = "Wait until the agent has finished.";
      refreshAll();
      return;
    }
    const known = new Set([...options.framing().files.map((f) => f.name), ...pending.map((p) => p.name)]);
    const messages: string[] = [];
    for (const file of files) {
      const name = safeFileName(file.name) ?? file.name; // the name the file will have, so "adding..." is matched against the list
      const reason = refuseFile(file.name, file.size, known.size, known.has(name));
      if (reason) {
        messages.push(reason);
        continue;
      }
      known.add(name);
      const before = options.framing().files.find((f) => f.name === name)?.sha256;
      pending = [...pending.filter((p) => p.name !== name), { name, at: Date.now(), before }];
      reading = reading.then(() =>
        readAsBase64(file).then(
          (data) => options.addFile(name, data),
          () => {
            pending = pending.filter((p) => p.name !== name);
            notice = `${file.name} could not be read.`;
            refreshAll();
          },
        ),
      );
    }
    notice = messages.join(" ");
    scheduleExpiry();
    refreshAll();
  }
  picker.addEventListener("change", () => {
    addFiles([...(picker.files ?? [])]);
    picker.value = "";
  });
  const hasFiles = (event: DragEvent): boolean => [...(event.dataTransfer?.types ?? [])].includes("Files");
  node.addEventListener("dragover", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault(); // always: a drop that is not cancelled makes the browser open the file and leave the notebook
    node.classList.toggle("drop", !options.busy());
  });
  node.addEventListener("dragleave", (event) => {
    if (!node.contains(event.relatedTarget as Node | null)) node.classList.remove("drop");
  });
  node.addEventListener("drop", (event) => {
    node.classList.remove("drop");
    if (!hasFiles(event)) return;
    event.preventDefault();
    addFiles([...(event.dataTransfer?.files ?? [])]);
  });

  function fileRow(name: string, detail: string, removable: boolean, busy: boolean): HTMLElement {
    const row = document.createElement("li");
    row.className = "frame-file";
    const text = div("frame-file-text", "span");
    const title = div("", "span");
    title.textContent = name;
    const small = div("frame-file-detail", "span");
    small.textContent = detail;
    text.append(title, small);
    row.appendChild(text);
    if (removable) {
      const remove = button("", "icon-btn", () => options.removeFile(name));
      remove.append(icon(ICONS.close, 14));
      remove.title = `Remove ${name}`;
      remove.setAttribute("aria-label", `Remove ${name}`);
      remove.dataset.name = name;
      remove.disabled = busy;
      row.appendChild(remove);
    }
    return row;
  }

  function refresh(): void {
    const framing = options.framing();
    const busy = options.busy();
    const settled = settlePending(pending, framing.files, Date.now());
    if (settled.pending.length !== pending.length) {
      pending = settled.pending;
      if (settled.failed.length > 0) notice = `${settled.failed.join(", ")} could not be added.`;
    }
    for (const [form, value, which] of [[question, framing.question, "question"], [assumptions, framing.assumptions, "assumptions"]] as const) {
      form.input.disabled = busy;
      const next = echoValue({
        local: form.input.value, echo: value, sent: sent ? sent[which] : null, sentAt: sent?.at ?? 0, focused: isFocused(form.input), now: Date.now(),
      });
      if (next !== null) {
        form.input.value = next;
        if (sent) sent = { ...sent, [which]: next }; // this field is what the provider holds again
      }
      if (!isFocused(form.input)) grow(form.input); // typing grows it already; measuring again would reset a long field's scroll
    }
    attachButton.disabled = busy;
    // a file being replaced shows once, as "adding…"; focus stays at the same place in the list when a row goes away
    const adding = new Set(pending.map((p) => p.name));
    const active = (node.getRootNode() as ShadowRoot | Document).activeElement as HTMLElement | null;
    const focusedName = active && list.contains(active) ? active.dataset.name : undefined;
    const before = [...list.querySelectorAll<HTMLElement>("button[data-name]")].findIndex((b) => b.dataset.name === focusedName);
    list.replaceChildren(
      ...framing.files.filter((f) => !adding.has(f.name)).map((f) => fileRow(f.name, describeFile(f), true, busy)),
      ...pending.map((p) => fileRow(p.name, "adding…", false, busy)),
    );
    list.hidden = list.childElementCount === 0;
    if (focusedName !== undefined) {
      const buttons = [...list.querySelectorAll<HTMLElement>("button[data-name]")];
      (buttons.find((b) => b.dataset.name === focusedName) ?? buttons[Math.min(before, buttons.length - 1)] ?? attachButton).focus();
    }
    notices.textContent = notice;
    notices.hidden = notice === "";
    scheduleExpiry();
  }

  const handle = { refresh };
  forms.add(handle);
  refresh();
  return {
    node,
    refresh,
    focus: () => question.input.focus(),
    destroy() {
      flush();
      forms.delete(handle);
    },
  };
}
