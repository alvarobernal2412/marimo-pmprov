// Tests of what the Plan card offers (chat-plan.ts), run with `npm test`.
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
const { planState, planView } = await load("chat-plan.ts");
const { itemSignature } = await load("chat-items.ts");

test("a plan without a known state is open", () => {
  assert.equal(planState({}), "open");
  assert.equal(planState({ state: "open" }), "open");
  assert.equal(planState({ state: "bogus" }), "open");
  assert.equal(planState({ state: "approved" }), "approved");
  assert.equal(planState({ state: "replaced" }), "replaced");
});

test("an open plan offers Go and Change, which wait while the agent works", () => {
  assert.deepEqual(planView({ state: "open" }, false, false), { state: "open", buttons: true, disabled: false, status: "" });
  assert.equal(planView({ state: "open" }, true, false).disabled, true);
});

test("an approved or replaced plan has no buttons and says its state quietly", () => {
  assert.deepEqual(planView({ state: "approved" }, false, false), { state: "approved", buttons: false, disabled: false, status: "Approved" });
  assert.deepEqual(planView({ state: "replaced" }, false, false), {
    state: "replaced", buttons: false, disabled: false, status: "Replaced by a later message",
  });
});

test("a reviewer never gets the buttons", () => {
  assert.equal(planView({ state: "open" }, false, true).buttons, false);
});

test("a change of the plan's state is a change of the item's signature", () => {
  const plan = { id: "p", role: "plan", text: "1. a", time: "t", state: "open", turn: 1 };
  assert.notEqual(itemSignature(plan), itemSignature({ ...plan, state: "approved" }));
});
