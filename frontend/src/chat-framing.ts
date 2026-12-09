// The logic of the analyst's framing (the Context text and files) of a conversation that needs no DOM (the form is chat-framing-view.ts): what a context file may be,
// how a file is described in the list, which files are still "adding…", and the label of the Context chip. Tested with `npm test`.

export interface FramingFile {
  name: string;
  kind: string;
  size: number;
  sha256?: string;
  // null while the provider is still reading the text of a PDF; 0 for a file with no text
  text_chars?: number | null;
  pages?: number;
  // the text was cut (a very long file): only the first part can be read
  truncated?: boolean;
}

export interface Framing {
  context: string;
  files: FramingFile[];
}

export const CONTEXT_EXTENSIONS = [".txt", ".md", ".markdown", ".pdf"];
export const CONTEXT_MAX_BYTES = 10 * 1024 * 1024;
export const CONTEXT_MAX_FILES = 10;
export const PENDING_TIMEOUT_MS = 30000;

// The framing as the trait holds it (it is {} until the provider says anything); anything malformed reads as empty. An older framing,
// with a "question" and "assumptions" instead of a "context", reads as its non-empty texts joined by a blank line.
export function readFraming(raw: unknown): Framing {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const files = Array.isArray(value.files) ? value.files : [];
  let context = "";
  if (typeof value.context === "string") context = value.context;
  else context = [value.question, value.assumptions].filter((t): t is string => typeof t === "string" && t.trim() !== "").join("\n\n");
  return {
    context,
    files: files.filter((f): f is FramingFile => !!f && typeof (f as FramingFile).name === "string"),
  };
}

export function isFramingEmpty(framing: Framing): boolean {
  return framing.context.trim() === "" && framing.files.length === 0;
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot).toLowerCase();
}

export const CONTEXT_NAME_MAX = 100;
const NAME_CHAR = /[\p{L}\p{N} ._()-]/u;

// The one rule for a context file's name (the same as safe_file_name in provenance_widget/chat_context.py, which the panel applies again
// and the provider too): the part after the last "/" or backslash; Unicode NFC; every character that is not a letter, a digit, a space,
// ".", "_", "-", "(" or ")" becomes "_"; runs of spaces and runs of underscores collapse; leading dots and spaces go; an empty stem becomes "file";
// the name is cut to 100 characters keeping the extension, which is lower-cased. null when the extension is not an accepted one.
export function safeFileName(name: string): string | null {
  const base = name.normalize("NFC").split(/[/\\]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = base.slice(dot).toLowerCase();
  if (!CONTEXT_EXTENSIONS.includes(ext)) return null;
  const stem = Array.from(base.slice(0, dot))
    .map((c) => (NAME_CHAR.test(c) ? c : "_"))
    .join("")
    .replace(/ +/g, " ")
    .replace(/_+/g, "_")
    .replace(/^[. ]+/, "");
  return Array.from(stem || "file").slice(0, CONTEXT_NAME_MAX - ext.length).join("") + ext;
}

// Why a file cannot be attached, in words for the analyst; null when it can. `taken` is the number of files already attached or being
// added, not counting one of the same name (which this one replaces).
export function refuseFile(name: string, size: number, taken: number, replaces: boolean): string | null {
  if (safeFileName(name) === null) return `${name} was not attached: only .txt, .md, .markdown and .pdf files are accepted.`;
  if (size > CONTEXT_MAX_BYTES) return `${name} was not attached: files can be at most 10 MB.`;
  if (!replaces && taken >= CONTEXT_MAX_FILES) return `${name} was not attached: at most ${CONTEXT_MAX_FILES} files can be attached.`;
  return null;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

// "12 KB, 3 pages" / "12 KB" / "12 KB, reading…" (text still being extracted) / "12 KB, no text could be read" (a PDF with nothing to
// extract is kept, and says so) / "12 KB, long file, only the first part is readable"; an entry without these keys is just its size
export function describeFile(file: FramingFile): string {
  const parts = [formatSize(file.size)];
  if (file.pages !== undefined && file.pages !== null) parts.push(`${file.pages} ${file.pages === 1 ? "page" : "pages"}`);
  if (file.text_chars === null) parts.push("reading…");
  else if (file.text_chars === 0) parts.push("no text could be read");
  if (file.truncated === true) parts.push("long file, only the first part is readable");
  return parts.join(", ");
}

export interface PendingFile {
  name: string;
  at: number;
  // the digest the list had under this name when the file was sent, so that a file replacing one of the same name is told apart
  before?: string;
}

// The files still being added, and the names that gave up (not listed after the timeout). A file is done once the framing lists it
// (under a new digest when it replaces one of the same name); one that is never listed is dropped after PENDING_TIMEOUT_MS.
export function settlePending(pending: readonly PendingFile[], files: readonly FramingFile[], now: number): { pending: PendingFile[]; failed: string[] } {
  const kept: PendingFile[] = [];
  const failed: string[] = [];
  for (const entry of pending) {
    const listed = files.find((f) => f.name === entry.name);
    if (listed && (entry.before === undefined || listed.sha256 !== entry.before)) continue;
    if (now - entry.at >= PENDING_TIMEOUT_MS) {
      if (!listed) failed.push(entry.name);
      continue;
    }
    kept.push(entry);
  }
  return { pending: kept, failed };
}

// The label of the chip under the composer
export function contextChipLabel(framing: Framing): string {
  const n = framing.files.length;
  return n === 0 ? "Context" : `Context, ${n} ${n === 1 ? "file" : "files"}`;
}

// What the analyst types in the Context field is sent when she pauses; the same text does not go twice
export function framingChanged(sent: string, context: string): boolean {
  return sent !== context;
}

export const CONTEXT_CLAMP_LINES = 4;
export const CONTEXT_CLAMP_CHARS = 300;

export interface ContextBlock {
  // the context text as written (leading blank lines and trailing space dropped; indentation and line breaks kept)
  text: string;
  // the names of the attached files, in the framing's order
  files: string[];
  // longer than a few lines: the block is clamped, with a Show more / Show less toggle
  long: boolean;
}

// What the read-only "Context" block at the start of the conversation shows; null (no block) when the framing is empty.
export function contextBlock(framing: Framing): ContextBlock | null {
  if (isFramingEmpty(framing)) return null;
  const text = framing.context.replace(/^\s*\n/, "").trimEnd();
  const long = text.split("\n").length > CONTEXT_CLAMP_LINES || text.length > CONTEXT_CLAMP_CHARS;
  return { text, files: framing.files.map((f) => f.name), long };
}

export const ECHO_STALE_MS = 3000;

export interface EchoCase {
  // what the field holds now, what the provider's framing says, and the text of this field in the last request sent (null: none sent)
  local: string;
  echo: string;
  sent: string | null;
  sentAt: number;
  focused: boolean;
  now: number;
}

// The value an echo of the framing may put into a field, or null to leave the field alone. A field is left alone while it has the focus,
// while it holds text newer than what was last sent (not sent yet), and for a moment after a send when the echo is not what was sent
// (an echo of an earlier request that is still on its way). Otherwise the provider's text wins.
export function echoValue(c: EchoCase): string | null {
  if (c.focused) return null;
  if (c.sent !== null && c.local !== c.sent) return null;
  if (c.sent !== null && c.echo !== c.sent && c.now - c.sentAt < ECHO_STALE_MS) return null;
  return c.echo !== c.local ? c.echo : null;
}
