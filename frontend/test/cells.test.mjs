// Tests of how a table cell is recorded (resolvers.ts) and where the page a table shows starts, run with `npm test`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

globalThis.Element ??= class {};
globalThis.NodeFilter ??= { SHOW_TEXT: 4 };
const bundled = await build({
  entryPoints: [new URL("../src/resolvers.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
});
const { cellDetail, firstRowOfPage, parseCellDetail } = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));

const tableOn = (page, size, host = {}, pager = page !== null) => ({
  getRootNode: () => ({
    host,
    querySelector: (selector) => (selector.includes("page-select") ? page !== null && { textContent: page } : pager) || null,
    querySelectorAll: () => ["Columns", size].map((textContent) => ({ textContent })),
  }),
});

test("rows are counted over all pages of a marimo table", () => {
  assert.equal(firstRowOfPage(tableOn("1", "15 / page")), 0);
  assert.equal(firstRowOfPage(tableOn("3", " 15 / page ")), 30);
  assert.equal(firstRowOfPage(tableOn("1.234", "10 / page")), 12330); // a page number as it is written in Spanish
});

test("a table without pages starts at its first row; a pager that cannot be read gives no answer", () => {
  assert.equal(firstRowOfPage(tableOn(null, "")), 0);
  assert.equal(firstRowOfPage(tableOn("1", "fifteen")), 0);
  assert.equal(firstRowOfPage(tableOn("2", "fifteen")), null);
  assert.equal(firstRowOfPage(tableOn("", "15 / page")), null);
  assert.equal(firstRowOfPage(tableOn(null, "", {}, true)), null); // buttons to turn the page, and no page number
  assert.equal(firstRowOfPage(tableOn("2", "15 / page", null)), 0); // a plain HTML table of the page itself
});

test("a row counted over all pages is told from one counted on the page shown", () => {
  assert.equal(cellDetail(2, "amount", "30", 30), "table row 32, column amount = 30");
  assert.equal(cellDetail(2, "amount", "30", null), "row 2, column amount = 30");
  assert.deepEqual(parseCellDetail("table row 32, column amount = 30"), { row: 32, onPage: false, column: "amount", value: "30" });
  assert.deepEqual(parseCellDetail("row 2, column amount = 30"), { row: 2, onPage: true, column: "amount", value: "30" }); // 0.17.0
});
