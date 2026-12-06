// Tests of the line diff behind the agent-edit banners (line-diff.ts), run with `npm test`.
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
const { lineDiff, compactDiff } = await load("line-diff.ts");

const kinds = (rows) => rows.map((r) => `${r.kind}:${r.kind === "gap" ? r.count : r.text}`);

test("identical texts are all unchanged", () => {
  assert.deepEqual(kinds(lineDiff("a\nb", "a\nb")), ["same:a", "same:b"]);
});

test("a pure addition and a pure deletion", () => {
  assert.deepEqual(kinds(lineDiff("a\nc", "a\nb\nc")), ["same:a", "add:b", "same:c"]);
  assert.deepEqual(kinds(lineDiff("a\nb\nc", "a\nc")), ["same:a", "del:b", "same:c"]);
});

test("a changed line in the middle is a deletion and an addition", () => {
  assert.deepEqual(kinds(lineDiff("a\nold\nc", "a\nnew\nc")), ["same:a", "del:old", "add:new", "same:c"]);
});

test("CRLF input is treated as LF", () => {
  assert.deepEqual(kinds(lineDiff("a\r\nb\r\n", "a\nb\n")), ["same:a", "same:b", "same:"]);
  assert.deepEqual(kinds(lineDiff("a\r\nb", "a\nb")), ["same:a", "same:b"]);
});

test("an empty before (an added cell) is all additions, an empty after all deletions", () => {
  assert.deepEqual(kinds(lineDiff("", "x\ny")), ["add:x", "add:y"]);
  assert.deepEqual(kinds(lineDiff("x", "")), ["del:x"]);
  assert.deepEqual(lineDiff("", ""), []);
});

test("a long unchanged run collapses to a gap, keeping two lines of context", () => {
  const body = Array.from({ length: 20 }, (_, i) => `line ${i}`);
  const after = [...body];
  after[10] = "CHANGED";
  const rows = compactDiff(lineDiff(body.join("\n"), after.join("\n")));
  assert.deepEqual(kinds(rows), [
    "gap:8", "same:line 8", "same:line 9", "del:line 10", "add:CHANGED", "same:line 11", "same:line 12", "gap:7",
  ]);
});

test("nothing is left out when the changes are close together or at the ends", () => {
  const rows = compactDiff(lineDiff("a\nb\nc\nd", "x\nb\nc\ny"), 2);
  assert.deepEqual(kinds(rows), ["del:a", "add:x", "same:b", "same:c", "del:d", "add:y"]);
  assert.deepEqual(compactDiff([]), []);
  assert.deepEqual(kinds(compactDiff(lineDiff("a\nb", "a\nb"))), ["gap:2"]);
});
