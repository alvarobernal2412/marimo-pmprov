// Tests of what the summary card offers (chat-summary.ts), run with `npm test`.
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
const { summaryView, askMessage, ASK_LABEL } = await load("chat-summary.ts");
const { itemSignature } = await load("chat-items.ts");

test("the question for a summary is the fixed sentence with the time of the card", () => {
  assert.equal(askMessage("6 Dec 2026, 14:32"), "Summarise what changed since 6 Dec 2026, 14:32 and what is still open, citing the steps.");
  assert.equal(ASK_LABEL, "Ask the agent for a summary");
});

test("the card shows the lines it was given, without empty ones", () => {
  assert.deepEqual(summaryView({ lines: ["a", "", "  ", "b"] }, false, false).lines, ["a", "b"]);
  assert.deepEqual(summaryView({}, false, false).lines, []);
});

test("the button is there only when asked for, waits while the agent works, and is not for a reviewer", () => {
  assert.deepEqual(summaryView({ ask: true }, false, false), { lines: [], ask: true, disabled: false });
  assert.equal(summaryView({ ask: true }, true, false).disabled, true);
  assert.equal(summaryView({}, false, false).ask, false);
  assert.equal(summaryView({ ask: false }, false, false).ask, false);
  assert.equal(summaryView({ ask: true }, false, true).ask, false);
});

test("a change of the card's lines or time is a change of its signature", () => {
  const card = { id: "s", role: "summary", text: "Since", time: "t", lines: ["a"], since: "x", ask: true };
  assert.notEqual(itemSignature(card), itemSignature({ ...card, lines: ["a", "b"] }));
  assert.notEqual(itemSignature(card), itemSignature({ ...card, since: "y" }));
  assert.notEqual(itemSignature(card), itemSignature({ ...card, ask: false }));
});
