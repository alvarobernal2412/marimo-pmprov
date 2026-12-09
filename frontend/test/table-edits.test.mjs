// Tests of the pure logic behind the table-edits strip in the chat drawer (table-edits.ts), run with `npm test`.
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
const { readTableEdits, pruneState, stripSignature, decisionRequest, MAX_TABLE_EDITS, MAX_LABEL_CHARS } = await load("table-edits.ts");

test("only well-formed entries are read, labels are trimmed and capped", () => {
  const edits = readTableEdits([
    { id: "table:a", kind: "chart", label: "  Chart added  " },
    { id: "", kind: "x", label: "no id" },
    { id: 3, label: "bad id" },
    null,
    "text",
    { id: "table:a", kind: "chart", label: "duplicate" },
    { id: "table:b", kind: 5, label: "y".repeat(500) },
    { id: "table:c" },
  ]);
  assert.deepEqual(edits.map((e) => e.id), ["table:a", "table:b", "table:c"]);
  assert.equal(edits[0].label, "Chart added");
  assert.equal(edits[1].kind, "");
  assert.equal(edits[1].label.length, MAX_LABEL_CHARS);
  assert.equal(edits[2].label, "Change to a table");
  assert.deepEqual(readTableEdits("nope"), []);
  assert.deepEqual(readTableEdits(undefined), []);
});

test("the list is capped", () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ id: `table:${i}`, kind: "view", label: "l" }));
  assert.equal(readTableEdits(many).length, MAX_TABLE_EDITS);
});

test("state of edits that left the list is forgotten", () => {
  const state = { asking: new Map([["table:a", "why"], ["table:z", ""]]), sent: new Set(["table:a", "table:z"]) };
  pruneState([{ id: "table:a", kind: "view", label: "l" }], state);
  assert.deepEqual([...state.asking.keys()], ["table:a"]);
  assert.deepEqual([...state.sent], ["table:a"]);
});

test("the signature changes with busy, asking and sent", () => {
  const edits = [{ id: "table:a", kind: "view", label: "l" }];
  const state = { asking: new Map(), sent: new Set() };
  const base = stripSignature(edits, false, state);
  assert.notEqual(stripSignature(edits, true, state), base);
  state.asking.set("table:a", "");
  const asking = stripSignature(edits, false, state);
  assert.notEqual(asking, base);
  state.sent.add("table:a");
  assert.notEqual(stripSignature(edits, false, state), asking);
});

test("Keep carries the id only; Undo carries a cleaned reason", () => {
  assert.deepEqual(decisionRequest("edit_keep", "table:a", "ignored"), { cell_id: "table:a" });
  assert.deepEqual(decisionRequest("edit_undo", "table:a", "  too narrow "), { cell_id: "table:a", reason: "too narrow" });
  assert.deepEqual(decisionRequest("edit_undo", "table:a"), { cell_id: "table:a", reason: "" });
  assert.equal(decisionRequest("edit_undo", "table:a", "x".repeat(900)).reason.length, 500);
});
