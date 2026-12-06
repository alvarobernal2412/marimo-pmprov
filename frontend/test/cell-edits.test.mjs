// Tests of the small logic of the banner on an edited cell (cell-edits.ts), run with `npm test`.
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
const { cleanReason, REASON_MAX_CHARS } = await load("cell-edits.ts");

test("the reason for an undo is trimmed, may be empty, and is kept to a length", () => {
  assert.equal(cleanReason("  it broke the filter \n"), "it broke the filter");
  assert.equal(cleanReason("   "), "");
  assert.equal(cleanReason("x".repeat(REASON_MAX_CHARS + 50)).length, REASON_MAX_CHARS);
});
