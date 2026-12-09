// Tests of the pure logic behind the composer's move (chat-composer-flip.ts), run with `npm test`.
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
const { composerPlace, flipDelta, flipTransform, FLIP_MS, LEAVE_MS } = await load("chat-composer-flip.ts");

test("the composer is in the card only in an empty conversation, and never for a reviewer", () => {
  assert.equal(composerPlace(true, false), "card");
  assert.equal(composerPlace(false, false), "dock");
  assert.equal(composerPlace(true, true), "dock");
  assert.equal(composerPlace(false, true), "dock");
});

test("the delta puts the element back where it was", () => {
  const box = { width: 300, height: 40 };
  assert.deepEqual(flipDelta({ left: 20, top: 100, ...box }, { left: 16, top: 700, ...box }), { dx: 4, dy: -600 });
  assert.deepEqual(flipDelta({ left: 16, top: 700, ...box }, { left: 20, top: 100, ...box }), { dx: -4, dy: 600 });
});

test("nothing is animated when it did not move or one place was not on screen", () => {
  const box = { width: 300, height: 40 };
  assert.equal(flipDelta({ left: 16, top: 700, ...box }, { left: 16.2, top: 700.3, ...box }), null);
  assert.equal(flipDelta({ left: 0, top: 0, width: 0, height: 0 }, { left: 16, top: 700, ...box }), null);
  assert.equal(flipDelta({ left: 16, top: 700, ...box }, { left: 0, top: 0, width: 0, height: 0 }), null);
  assert.deepEqual(flipDelta({ left: 1, top: 2 }, { left: 3, top: 9 }), { dx: -2, dy: -7 }, "points without a size are measured");
});

test("the transform is a translate, rounded to a tenth of a pixel, and the timings are light", () => {
  assert.equal(flipTransform({ dx: 4.04, dy: -600.26 }), "translate(4px, -600.3px)");
  assert.ok(FLIP_MS >= 220 && FLIP_MS <= 280);
  assert.ok(LEAVE_MS < FLIP_MS);
});
