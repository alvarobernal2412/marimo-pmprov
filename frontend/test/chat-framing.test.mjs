// Tests of the pure logic behind the framing form (chat-framing.ts), run with `npm test`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

async function load(entry) {
  const bundled = await build({
    entryPoints: [new URL(`../src/${entry}`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
    bundle: true,
    format: "esm",
    write: false,
    logLevel: "silent",
  });
  return import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));
}
const {
  readFraming, isFramingEmpty, refuseFile, formatSize, describeFile, settlePending, contextChipLabel, framingChanged, extensionOf, safeFileName,
  PENDING_TIMEOUT_MS,
} = await load("chat-framing.ts");

test("a framing is read from the trait, whatever it holds", () => {
  assert.deepEqual(readFraming(undefined), { context: "", files: [] });
  assert.deepEqual(readFraming({}), { context: "", files: [] });
  assert.deepEqual(readFraming({ context: "goal", files: [{ name: "x.md" }] }), { context: "goal", files: [{ name: "x.md" }] });
  assert.deepEqual(readFraming({ context: 3, files: [{ name: "x.md" }, 5, null, {}] }), { context: "", files: [{ name: "x.md" }] });
  assert.equal(isFramingEmpty(readFraming({ context: "  " })), true);
  assert.equal(isFramingEmpty(readFraming({ context: "a" })), false);
  assert.equal(isFramingEmpty(readFraming({ files: [{ name: "x.md" }] })), false);
});

test("an older framing reads its question and assumptions as the context", () => {
  assert.equal(readFraming({ question: "Why?", assumptions: "UTC dates" }).context, "Why?\n\nUTC dates");
  assert.equal(readFraming({ question: "Why?", assumptions: "  " }).context, "Why?");
  assert.equal(readFraming({ question: "", assumptions: "UTC dates", files: [{ name: "x.md" }] }).context, "UTC dates");
  assert.equal(readFraming({ question: 4, assumptions: null }).context, "");
  assert.equal(readFraming({ question: "old", context: "new" }).context, "new", "a context wins over the old texts");
  assert.equal(isFramingEmpty(readFraming({ question: "Why?" })), false);
  assert.equal("question" in readFraming({ question: "Why?" }), false);
});

test("only text, markdown and pdf files up to 10 MB are accepted, at most ten", () => {
  assert.equal(refuseFile("a.TXT", 10, 0, false), null);
  assert.equal(refuseFile("a.markdown", 10, 0, false), null);
  assert.equal(refuseFile("a.pdf", 10 * 1024 * 1024, 0, false), null);
  assert.match(refuseFile("a.pdf", 10 * 1024 * 1024 + 1, 0, false), /at most 10 MB/);
  assert.match(refuseFile("a.docx", 10, 0, false), /\.txt, \.md, \.markdown and \.pdf/);
  assert.match(refuseFile("noext", 10, 0, false), /not attached/);
  assert.match(refuseFile("a.txt", 10, 10, false), /at most 10 files/);
  assert.equal(refuseFile("a.txt", 10, 10, true), null, "a file of the same name replaces one and takes no more room");
  assert.equal(extensionOf("archive.tar.MD"), ".md");
});

test("a file is described by size, pages and whether text could be read", () => {
  assert.equal(formatSize(300), "300 B");
  assert.equal(formatSize(2048), "2 KB");
  assert.equal(formatSize(1.5 * 1024 * 1024), "1.5 MB");
  assert.equal(describeFile({ name: "a.md", kind: "md", size: 2048, text_chars: 100 }), "2 KB");
  assert.equal(describeFile({ name: "a.pdf", kind: "pdf", size: 2048, text_chars: 100, pages: 3 }), "2 KB, 3 pages");
  assert.equal(describeFile({ name: "a.pdf", kind: "pdf", size: 2048, text_chars: 100, pages: 1 }), "2 KB, 1 page");
  assert.equal(describeFile({ name: "s.pdf", kind: "pdf", size: 2048, text_chars: 0, pages: 2 }), "2 KB, 2 pages, no text could be read");
  assert.equal(describeFile({ name: "r.pdf", kind: "pdf", size: 2048, text_chars: null }), "2 KB, reading…");
  assert.equal(
    describeFile({ name: "l.pdf", kind: "pdf", size: 2048, text_chars: 2000000, pages: 300, truncated: true }),
    "2 KB, 300 pages, long file, only the first part is readable",
  );
  assert.equal(describeFile({ name: "o.md", kind: "md", size: 10, truncated: false }), "10 B", "entries without the new keys are tolerated");
});

test("a file stays 'adding' until the framing lists it, and gives up after the timeout", () => {
  const pending = [{ name: "a.md", at: 1000 }, { name: "b.md", at: 1000 }];
  const listed = [{ name: "a.md", kind: "md", size: 1, sha256: "x" }];
  let settled = settlePending(pending, listed, 2000);
  assert.deepEqual(settled.pending.map((p) => p.name), ["b.md"]);
  assert.deepEqual(settled.failed, []);
  settled = settlePending(settled.pending, listed, 1000 + PENDING_TIMEOUT_MS);
  assert.deepEqual(settled.pending, []);
  assert.deepEqual(settled.failed, ["b.md"]);
});

test("a file replacing one of the same name is added once its digest changes", () => {
  const pending = [{ name: "a.md", at: 0, before: "old" }];
  assert.equal(settlePending(pending, [{ name: "a.md", kind: "md", size: 1, sha256: "old" }], 10).pending.length, 1);
  assert.equal(settlePending(pending, [{ name: "a.md", kind: "md", size: 1, sha256: "new" }], 10).pending.length, 0);
  const late = settlePending(pending, [{ name: "a.md", kind: "md", size: 1, sha256: "old" }], PENDING_TIMEOUT_MS);
  assert.deepEqual(late, { pending: [], failed: [] }, "the same file again is not a failure");
});

test("the chip counts the files, and a text is sent only when it changed", () => {
  assert.equal(contextChipLabel(readFraming({})), "Context");
  assert.equal(contextChipLabel(readFraming({ files: [{ name: "a.md" }] })), "Context, 1 file");
  assert.equal(contextChipLabel(readFraming({ files: [{ name: "a.md" }, { name: "b.md" }] })), "Context, 2 files");
  assert.equal(framingChanged("q", "q"), false);
  assert.equal(framingChanged("q", "b"), true);
  assert.equal(framingChanged("", ""), false);
});

const BS = String.fromCharCode(92);
// the same table as SAFE_NAMES in tests/test_chat.py
const SAFE_NAMES = [
  ["../x.md", "x.md"],
  [`C:${BS}a${BS}b${BS}Informe final.PDF`, "Informe final.pdf"],
  ["résumé ñ.md", "résumé ñ.md"],
  ["résumé.md", "résumé.md"],
  [".md", "file.md"],
  ["Data dictionary (v2).md", "Data dictionary (v2).md"],
  ["a/b:c*?.txt", "b_c_.txt"],
  ["x   y___z.txt", "x y_z.txt"],
  ["..  .hidden.markdown", "hidden.markdown"],
  ["a".repeat(300) + ".md", "a".repeat(97) + ".md"],
  ["notes.exe", null],
  ["noext", null],
  ["archive.txt.exe", null],
  ["", null],
];

test("a file name is reduced by the same rule as in the panel, and reducing it twice changes nothing", () => {
  for (const [given, wanted] of SAFE_NAMES) {
    assert.equal(safeFileName(given), wanted, given);
    if (wanted !== null) assert.equal(safeFileName(wanted), wanted);
  }
});

test("a file is refused by its reduced name's extension", () => {
  assert.equal(refuseFile(".md", 10, 0, false), null);
  assert.match(refuseFile("notes.exe", 10, 0, false), /not attached/);
});

const { echoValue, ECHO_STALE_MS } = await load("chat-framing.ts");
const echo = (over) => echoValue({ local: "", echo: "", sent: null, sentAt: 0, focused: false, now: 100000, ...over });

test("an echo fills a field that is idle, and only when it differs", () => {
  assert.equal(echo({ local: "", echo: "from the provider" }), "from the provider");
  assert.equal(echo({ local: "same", echo: "same" }), null);
});

test("an echo never overwrites a field that has the focus or holds text not sent yet", () => {
  assert.equal(echo({ local: "typing", echo: "", focused: true }), null);
  assert.equal(echo({ local: "newer", echo: "older", sent: "older" }), null);
  assert.equal(echo({ local: "q", echo: "", sent: "q", sentAt: 100000 - 10 }), null, "an echo of an earlier request, just after a send");
});

test("an echo that differs from what was sent is accepted once the moment has passed", () => {
  assert.equal(echo({ local: "q", echo: "", sent: "q", sentAt: 100000 - ECHO_STALE_MS }), "");
  assert.equal(echo({ local: "q", echo: "q", sent: "q", sentAt: 100000 - 10 }), null);
});

const { contextBlock, CONTEXT_CLAMP_LINES, CONTEXT_CLAMP_CHARS } = await load("chat-framing.ts");

test("the Context block shows the text and the file names, and is absent for an empty framing", () => {
  assert.equal(contextBlock(readFraming({})), null);
  assert.equal(contextBlock(readFraming({ context: "  \n " })), null);
  assert.deepEqual(contextBlock(readFraming({ context: "Loans, UTC dates" })), { text: "Loans, UTC dates", files: [], long: false });
  assert.deepEqual(contextBlock(readFraming({ files: [{ name: "a.md" }, { name: "b.pdf" }] })), { text: "", files: ["a.md", "b.pdf"], long: false });
  const both = contextBlock(readFraming({ context: "goal", files: [{ name: "a.md" }] }));
  assert.deepEqual(both, { text: "goal", files: ["a.md"], long: false });
});

test("the Context block keeps line breaks and indentation, and drops only blank lines around the text", () => {
  assert.equal(contextBlock(readFraming({ context: "\n\n  first\n    second  \n\n" })).text, "  first\n    second");
});

test("a long context is clamped, by lines or by characters", () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => `l${i}`).join("\n");
  assert.equal(contextBlock(readFraming({ context: lines(CONTEXT_CLAMP_LINES) })).long, false);
  assert.equal(contextBlock(readFraming({ context: lines(CONTEXT_CLAMP_LINES + 1) })).long, true);
  assert.equal(contextBlock(readFraming({ context: "x".repeat(CONTEXT_CLAMP_CHARS) })).long, false);
  assert.equal(contextBlock(readFraming({ context: "x".repeat(CONTEXT_CLAMP_CHARS + 1) })).long, true);
});

test("an older stored framing gives a Context block of its joined texts", () => {
  assert.equal(contextBlock(readFraming({ question: "Why?", assumptions: "UTC" })).text, "Why?\n\nUTC");
});

test("an older framing with two long texts is read whole, and is not empty", () => {
  const read = readFraming({ question: "q".repeat(3000), assumptions: "a".repeat(3000) });
  assert.equal(read.context, "q".repeat(3000) + "\n\n" + "a".repeat(3000));
  assert.equal(contextBlock(read).long, true);
});
