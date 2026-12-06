// Tests of the pure logic behind the cell locks (lock-set.ts), run with `npm test`.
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
const { clean, knownCells, isUnlocked, toggleCell, unlockAll, lockAll, baseSet, settlePending, sameSet, cellName, cellPhrase } = await load("lock-set.ts");

const known = ["a", "b", "c"];

test("toggling a locked cell unlocks it, and toggling it again locks it", () => {
  const once = toggleCell([], known, "b");
  assert.deepEqual(once, ["b"]);
  assert.equal(isUnlocked(once, "b"), true);
  assert.deepEqual(toggleCell(once, known, "b"), []);
});

test("the set keeps the order of the notebook's cells", () => {
  assert.deepEqual(toggleCell(["c"], known, "a"), ["a", "c"]);
});

test("unlock all opens every known cell once, lock all closes them", () => {
  assert.deepEqual(unlockAll(["a", "b", "a", "c"]), ["a", "b", "c"]);
  assert.deepEqual(lockAll(), []);
});

test("ids that are not in the cells are dropped", () => {
  assert.deepEqual(clean(["a", "gone", "c"], known), ["a", "c"]);
  assert.deepEqual(toggleCell(["a", "gone"], known, "b"), ["a", "b"]);
  assert.deepEqual(toggleCell(["a"], known, "unknown"), ["a"]);
});

test("a cell that is new to the notebook is locked", () => {
  const withNew = knownCells(known, ["d"]);
  assert.deepEqual(withNew, ["a", "b", "c", "d"]);
  assert.equal(isUnlocked(["a"], "d"), false);
  assert.deepEqual(clean(["a"], withNew), ["a"]);
});

test("known cells merge the lists without repeats", () => {
  assert.deepEqual(knownCells(["a", "b"], ["b", "c"], []), ["a", "b", "c"]);
});

test("a second click before the echo starts from the set that was sent, so both intents stay", () => {
  const echoed = [];
  let pending = null;
  const click = (id, now) => {
    const next = toggleCell(baseSet(echoed, pending, now), known, id);
    pending = { ids: next, at: now };
    return next;
  };
  assert.deepEqual(click("a", 1000), ["a"]);
  assert.deepEqual(click("b", 1100), ["a", "b"], "without the pending set this would be ['b']");
  assert.deepEqual(click("a", 1200), ["b"], "and a third click can undo the first");
});

test("an echo that is not yet the set asked for keeps the pending set; the matching echo settles it", () => {
  const pending = { ids: ["a", "b"], at: 1000 };
  assert.equal(settlePending(["a"], pending), pending);
  assert.equal(settlePending(["b", "a"], pending), null);
  assert.equal(settlePending(["a"], null), null);
  assert.equal(sameSet(["a", "b"], ["b", "a"]), true);
  assert.equal(sameSet(["a"], ["a", "b"]), false);
});

test("a pending set that was never echoed is dropped after a while, so a refusal cannot stick", () => {
  const pending = { ids: ["a", "b"], at: 1000 };
  assert.deepEqual(baseSet(["a"], pending, 1500), ["a", "b"]);
  assert.deepEqual(baseSet(["a"], pending, 1000 + 3000), ["a"]);
  assert.deepEqual(baseSet(["a"], null, 1500), ["a"]);
});

test("a lock button names its cell by label, else by id", () => {
  const cells = [{ id: "c1", label: "load the log" }, { id: "c2", label: " " }, { id: "c3" }];
  assert.equal(cellName(cells, "c1"), "load the log");
  assert.equal(cellName(cells, "c2"), "c2");
  assert.equal(cellName(cells, "c3"), "c3");
  assert.equal(cellName(cells, "zzz"), "zzz");
  assert.equal(cellName(undefined, "c1"), "c1");
});

test("a lock button speaks of cell 1, or cell 1 (name) when the cell has a real name", () => {
  const cells = [{ id: "a", label: "1. _" }, { id: "b", label: "2. load_log" }, { id: "c", label: "3." }, { id: "d", label: "odd label" }, { id: "e" }];
  assert.equal(cellPhrase(cells, "a"), "cell 1");
  assert.equal(cellPhrase(cells, "b"), "cell 2 (load_log)");
  assert.equal(cellPhrase(cells, "c"), "cell 3");
  assert.equal(cellPhrase(cells, "d"), "cell odd label");
  assert.equal(cellPhrase(cells, "e"), "cell e");
  assert.equal(cellPhrase(undefined, "zz"), "cell zz");
});
