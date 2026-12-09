// Tests of the pure logic behind the chat drawer (chat-items.ts), run with `npm test`.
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
  mergeLive, replaceItem, parseMarkdown, parseInlines, foldItems, foldSummary, stepMark, pendingIndicator, followBottom, newRequestId,
  shouldStartOpen, storageKey, pickRoomTarget, clampChatWidth, itemSignature, lockSummary, canSend, statusLabel, modelLabel,
} = await load("chat-items.ts");

const item = (id, text = "hi", role = "agent") => ({ id, role, text, time: "10:00" });

test("a live item is appended as an agent message", () => {
  const merged = mergeLive([item("a")], { id: "b", text: "partial" });
  assert.deepEqual(merged.map((i) => i.id), ["a", "b"]);
  assert.equal(merged[1].role, "agent");
  assert.equal(merged[1].text, "partial");
  assert.equal(merged[1].live, true);
});

test("a finished item wins over a live one with the same id", () => {
  const items = [item("a"), item("b", "final")];
  const merged = mergeLive(items, { id: "b", text: "partial" });
  assert.deepEqual(merged, items);
});

test("no live text leaves the list as it is", () => {
  const items = [item("a")];
  assert.deepEqual(mergeLive(items, null), items);
  assert.deepEqual(mergeLive(items, {}), items);
  assert.deepEqual(mergeLive(items, { id: "", text: "x" }), items);
});

test("replaceItem swaps by id and keeps the position, else appends", () => {
  const items = [item("a", "1"), item("b", "2"), item("c", "3")];
  const replaced = replaceItem(items, item("b", "two"));
  assert.deepEqual(replaced.map((i) => i.text), ["1", "two", "3"]);
  assert.equal(items[1].text, "2", "the input is not mutated");
  assert.deepEqual(replaceItem(items, item("d")).map((i) => i.id), ["a", "b", "c", "d"]);
});

const paragraphOf = (text) => {
  const [block] = parseMarkdown(text);
  assert.equal(block.kind, "paragraph");
  return block.inlines;
};

test("bold, italic and inline code become inlines", () => {
  assert.deepEqual(paragraphOf("a **bold** and *slanted* and `df.head()` end"), [
    { kind: "text", text: "a " },
    { kind: "bold", text: "bold" },
    { kind: "text", text: " and " },
    { kind: "italic", text: "slanted" },
    { kind: "text", text: " and " },
    { kind: "code", text: "df.head()" },
    { kind: "text", text: " end" },
  ]);
  assert.deepEqual(parseInlines("_one_ two"), [{ kind: "italic", text: "one" }, { kind: "text", text: " two" }]);
});

test("snake_case names are not italics", () => {
  assert.deepEqual(parseInlines("set log_picker_value now"), [{ kind: "text", text: "set log_picker_value now" }]);
});

test("a fenced block keeps its language line and its text", () => {
  assert.deepEqual(parseMarkdown("before\n```python\nx = 1\nprint(x)\n```\nafter"), [
    { kind: "paragraph", inlines: [{ kind: "text", text: "before" }] },
    { kind: "code", lang: "python", text: "x = 1\nprint(x)" },
    { kind: "paragraph", inlines: [{ kind: "text", text: "after" }] },
  ]);
  assert.deepEqual(parseMarkdown("```\nplain\n```"), [{ kind: "code", lang: "", text: "plain" }]);
  assert.deepEqual(parseMarkdown("```sql\nselect 1"), [{ kind: "code", lang: "sql", text: "select 1" }], "still streaming");
});

test("bullet and numbered lists, kept apart", () => {
  assert.deepEqual(parseMarkdown("- one\n- **two**\n\n1. first\n2) second"), [
    { kind: "list", ordered: false, items: [[{ kind: "text", text: "one" }], [{ kind: "bold", text: "two" }]] },
    { kind: "list", ordered: true, items: [[{ kind: "text", text: "first" }], [{ kind: "text", text: "second" }]] },
  ]);
});

test("a heading is a heading block", () => {
  assert.deepEqual(parseMarkdown("## Findings\ntext"), [
    { kind: "heading", inlines: [{ kind: "text", text: "Findings" }] },
    { kind: "paragraph", inlines: [{ kind: "text", text: "text" }] },
  ]);
});

test("markup in the text stays text", () => {
  const html = "<script>alert(1)</script> and <b>bold</b>";
  assert.deepEqual(parseMarkdown(html), [{ kind: "paragraph", inlines: [{ kind: "text", text: html }] }]);
  assert.deepEqual(parseInlines("`<script>`"), [{ kind: "code", text: "<script>" }]);
  assert.deepEqual(parseMarkdown("```html\n<script>x</script>\n```"), [{ kind: "code", lang: "html", text: "<script>x</script>" }]);
});

test("unbalanced markers stay text", () => {
  assert.deepEqual(parseInlines("**not closed"), [{ kind: "text", text: "**not closed" }]);
  assert.deepEqual(parseInlines("a ` b"), [{ kind: "text", text: "a ` b" }]);
  assert.deepEqual(parseInlines("2 * 3 * 4"), [{ kind: "text", text: "2 * 3 * 4" }]);
  assert.deepEqual(parseMarkdown(""), []);
});

const tool = (id, turn, extra = {}) => ({ id, role: "tool", text: `step ${id}`, time: "", turn, ...extra });

test("consecutive tool items of one turn fold into one group; other items and turns break it", () => {
  const entries = foldItems([item("u1", "q", "user"), tool("t1", 1), tool("t2", 1), item("a1", "mid"), tool("t3", 1), tool("t4", 2)]);
  assert.deepEqual(entries.map((e) => (e.kind === "steps" ? e.steps.map((s) => s.id) : e.item.id)), [
    "u1", ["t1", "t2"], "a1", ["t3"], ["t4"],
  ]);
});

test("a group keeps its id and counts refused and failed steps as steps arrive", () => {
  const first = foldItems([tool("t1", 1)])[0];
  const later = foldItems([tool("t1", 1), tool("t2", 1, { allowed: false }), tool("t3", 1, { ok: false }), tool("t4", 1, { allowed: false, ok: false })])[0];
  assert.equal(first.id, later.id, "the open/closed state of a group survives new items");
  assert.deepEqual([later.steps.length, later.refused, later.failed], [4, 2, 1]);
  assert.equal(foldSummary(later), "Worked through 4 steps, 2 refused, 1 failed");
  assert.equal(foldSummary(first), "Worked through 1 step");
});

test("a step is marked refused or failed", () => {
  assert.equal(stepMark(tool("a", 1)), null);
  assert.equal(stepMark(tool("a", 1, { allowed: false })), "refused");
  assert.equal(stepMark(tool("a", 1, { ok: false })), "failed");
});

test("the busy indicator: spinner on a trailing group, dots before the reply, nothing while it is written or when idle", () => {
  const group = foldItems([item("u", "q", "user"), tool("t", 1)]);
  assert.equal(pendingIndicator(group, "working"), "group");
  assert.equal(pendingIndicator(foldItems([item("u", "q", "user")]), "starting"), "dots");
  assert.equal(pendingIndicator(foldItems([item("u", "q", "user"), { ...item("a", "par"), live: true }]), "working"), "none");
  assert.equal(pendingIndicator(group, "idle"), "none");
  assert.equal(pendingIndicator(group, "error"), "none");
  assert.equal(pendingIndicator([], "working"), "dots");
});

test("a status label is the provider's words, else a plain word", () => {
  assert.equal(statusLabel("working", "Reading cell 14"), "Reading cell 14");
  assert.equal(statusLabel("working", ""), "Working");
  assert.equal(statusLabel("stopping", "Reading cell 14"), "Stopping");
  assert.equal(statusLabel("error", "no login"), "Error: no login");
  assert.equal(statusLabel("idle", ""), "");
});

test("a model name reads as a short label", () => {
  assert.equal(modelLabel("claude-opus-5-5"), "Opus 5.5");
  assert.equal(modelLabel("claude-fable-5-2"), "Fable 5.2");
  assert.equal(modelLabel("something-else"), "something-else");
});

test("the view follows the bottom only when it is at (or near) the bottom", () => {
  assert.equal(followBottom(600, 400, 1000), true);
  assert.equal(followBottom(590, 400, 1000), true);
  assert.equal(followBottom(100, 400, 1000), false);
  assert.equal(followBottom(0, 400, 300), true, "content shorter than the view");
});

test("request ids are unique", () => {
  const ids = new Set(Array.from({ length: 500 }, () => newRequestId()));
  assert.equal(ids.size, 500);
});

test("the drawer starts open only with a conversation unless the notebook remembered", () => {
  assert.equal(shouldStartOpen(null, 0), false);
  assert.equal(shouldStartOpen(null, 3), true);
  assert.equal(shouldStartOpen("0", 3), false);
  assert.equal(shouldStartOpen("1", 0), true);
});

test("the storage key is per notebook", () => {
  assert.notEqual(storageKey("/", "?file=a.py"), storageKey("/", "?file=b.py"));
  assert.equal(storageKey("/x", ""), storageKey("/x", ""));
  assert.equal(storageKey("/", "?file=a.py&token=secret"), storageKey("/", "?file=a.py"), "only the file counts");
});

test("room: overlay when narrow or with nothing to narrow, else #root then #app", () => {
  assert.equal(pickRoomTarget(800, true, true, false), "overlay");
  assert.equal(pickRoomTarget(1400, false, false, false), "overlay");
  assert.equal(pickRoomTarget(1400, true, true, false), "root");
  assert.equal(pickRoomTarget(1400, true, true, true), "app");
  assert.equal(pickRoomTarget(1400, true, false, true), "overlay");
  assert.equal(pickRoomTarget(1400, false, true, false), "app");
});

test("an item's signature changes with what is shown", () => {
  assert.equal(itemSignature(item("a", "x")), itemSignature(item("a", "x")));
  assert.notEqual(itemSignature(item("a", "x")), itemSignature(item("a", "y")));
  assert.notEqual(itemSignature({ ...item("a"), detail: "d" }), itemSignature(item("a")));
  assert.notEqual(itemSignature({ ...item("a"), ok: false }), itemSignature(item("a")));
});

test("lock summary follows the lock_ui mode", () => {
  assert.equal(lockSummary({ lock_ui: "all_locked" }, []), "All cells locked");
  assert.equal(lockSummary({ lock_ui: "off" }, []), "");
  assert.equal(lockSummary({}, []), "");
  assert.equal(lockSummary({ lock_ui: "cells", cells: [{ id: "a" }, { id: "b" }] }, ["a"]), "1 of 2 cells unlocked");
  assert.equal(lockSummary({ lock_ui: "cells", cells: [] }, ["a", "b"]), "2 cells unlocked");
});

test("sending is possible when idle or after an error only", () => {
  assert.equal(canSend("idle"), true);
  assert.equal(canSend("error"), true);
  for (const s of ["starting", "working", "stopping"]) assert.equal(canSend(s), false);
});

test("items without a turn (old conversations) fold by adjacency, and a turn change shows in the signature", () => {
  const entries = foldItems([tool("t1", undefined), tool("t2", undefined), item("a"), tool("t3", undefined)]);
  assert.deepEqual(entries.map((e) => (e.kind === "steps" ? e.steps.length : 0)), [2, 0, 1]);
  assert.notEqual(itemSignature(tool("t1", 1)), itemSignature(tool("t1", 2)));
});

test("a heading keeps a trailing # that belongs to the text", () => {
  assert.deepEqual(parseMarkdown("# C#")[0].inlines, [{ kind: "text", text: "C#" }]);
  assert.deepEqual(parseMarkdown("## Findings ##")[0].inlines, [{ kind: "text", text: "Findings" }]);
});

test("the chat width stays between what the composer needs and 70% of the window", () => {
  assert.equal(clampChatWidth(500, 1600), 500);
  assert.equal(clampChatWidth(100, 1600), 320);
  assert.equal(clampChatWidth(5000, 1600), 1120);
  assert.equal(clampChatWidth(500.6, 1600), 501);
  assert.equal(clampChatWidth(900, 400), 320); // a narrow window: the minimum wins
  assert.equal(clampChatWidth(NaN, 1600), 380);
  assert.equal(clampChatWidth(0, 1600), 380);
});

const { hasConversation } = await load("chat-items.ts");

test("the conversation has begun only with a message, a step, a plan or an annotation, never with notices or a summary card", () => {
  const item = (role) => ({ id: role, role, text: "x", time: "" });
  assert.equal(hasConversation([]), false);
  assert.equal(hasConversation([item("notice"), item("summary"), item("notice")]), false);
  for (const role of ["user", "agent", "tool", "plan", "note"]) assert.equal(hasConversation([item("summary"), item(role)]), true, role);
});
