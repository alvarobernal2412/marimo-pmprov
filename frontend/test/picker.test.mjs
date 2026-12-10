// Tests of picker.ts's readSnapshot, run with `npm test`. Elements are stood in for by plain objects: it only reads `dataset` and
// asks the page for one element.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: [new URL("../src/picker.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
});
const { readSnapshot, pickedAs, askSnapshot, pictureForPick } = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));

const picture = { kind: "image", png: "abc" };
const page = (found) => ({ asked: [], querySelector(selector) { this.asked.push(selector); return found; }, querySelectorAll: () => [] });

test("an element's own snapshot is used", () => {
  const element = { dataset: { pwArtifactId: "s1", pwSnapshot: JSON.stringify(picture) } };
  assert.deepEqual(readSnapshot(element, page(null)), picture);
});

test("a chart shown without a picture finds the one made for it afterwards", () => {
  const holder = { dataset: { pwSnapshotFor: "s1", pwSnapshot: JSON.stringify(picture) } };
  const root = page(holder);
  assert.deepEqual(readSnapshot({ dataset: { pwArtifactId: "s1" } }, root), picture);
  assert.match(root.asked[0], /data-pw-snapshot-for="s1"/);
});

test("no picture anywhere is null, and so is one that cannot be read", () => {
  assert.equal(readSnapshot({ dataset: { pwArtifactId: "s1" } }, page(null)), null);
  assert.equal(readSnapshot({ dataset: { pwArtifactId: "s1", pwSnapshot: "{not json" } }, page(null)), null);
});

// a page with the elements the notebook made for artifacts (`now_as`), found by `[data-pw-now-for]`
const withNow = (...elements) => ({ asked: [], querySelector: () => null, querySelectorAll: (s) => (s === "*" ? [] : elements) });

test("a table picked after the notebook changed it is picked as what it is now, at the moment of picking", () => {
  const now = { dataset: { pwNowFor: "s1", pwArtifactId: "s2", pwArtifactName: "case_log (filtered)", pwSnapshot: JSON.stringify(picture) } };
  const table = { dataset: { pwArtifactId: "s1", pwArtifactName: "case_log", pwSnapshot: JSON.stringify({ kind: "table" }) } };
  assert.deepEqual(pickedAs(table, null, withNow(now)), { artifactId: "s2", artifactName: "case_log (filtered)", snapshot: picture });
});

test("an element nothing was said about, and one in a watched figure, is picked as it is", () => {
  const now = { dataset: { pwNowFor: "s1", pwArtifactId: "s2", pwArtifactName: "x" } };
  const table = { dataset: { pwArtifactId: "s1", pwArtifactName: "case_log", pwSnapshot: JSON.stringify(picture) } };
  assert.deepEqual(pickedAs(table, null, withNow()), { artifactId: "s1", artifactName: "case_log", snapshot: picture });
  assert.deepEqual(pickedAs(table, "chart-1", withNow(now)), { artifactId: "s1", artifactName: "case_log", snapshot: picture });
});

// a model that records what is set and, when `answer` is given, replies to a snapshot_request as the kernel would
function fakeModel(answer) {
  const listeners = [];
  const model = {
    sets: [],
    get: () => undefined,
    set(key, value) {
      this.sets.push([key, value]);
      if (key === "snapshot_request" && answer) {
        const reply = answer(value);
        setTimeout(() => this.reply(reply), 0);
      }
    },
    save_changes() {},
    on: (event, fn) => { listeners.push([event, fn]); },
    off(event, fn) { const i = listeners.findIndex(([e, f]) => e === event && f === fn); if (i >= 0) listeners.splice(i, 1); },
    reply(value) { this.get = (key) => (key === "snapshot_reply" ? value : undefined); for (const [e, f] of [...listeners]) if (e === "change:snapshot_reply") f(); },
  };
  return model;
}
const hostPick = { artifactId: "h1", artifactName: "fines#ab12cd34", granularity: "dataset", detail: null, snapshot: null };

test("a host-tagged pick asks the kernel for its picture", async () => {
  const text = { kind: "text", text: "fines" };
  const model = fakeModel((req) => ({ id: req.id, snapshot: text }));
  const element = { dataset: { pwHost: "1", pwArtifactName: "fines#ab12cd34" } };
  const filled = [];
  const done = pictureForPick(model, element, hostPick, (picked, snapshot) => filled.push({ ...picked, snapshot }));
  assert.equal(model.sets[0][0], "snapshot_request");
  assert.equal(model.sets[0][1].name, "fines#ab12cd34");
  await done;
  assert.deepEqual(filled[0].snapshot, text);
});

test("a pick whose picture does not come in time has none", async () => {
  const model = fakeModel(null);
  const element = { dataset: { pwHost: "1", pwArtifactName: "fines" } };
  const filled = [];
  await pictureForPick(model, element, hostPick, (p, s) => filled.push(s), 50);
  assert.deepEqual(filled, []);
  assert.equal(await askSnapshot(fakeModel(null), "fines", 20), null);
});

test("a reply for another request is ignored", async () => {
  const model = fakeModel((req) => ({ id: req.id + "x", snapshot: { kind: "text", text: "no" } }));
  assert.equal(await askSnapshot(model, "fines", 30), null);
});

test("a show_table element is picked as before, without asking", async () => {
  const model = fakeModel((req) => ({ id: req.id, snapshot: { kind: "text" } }));
  const element = { dataset: { pwHost: "1", pwArtifactName: "t", pwSnapshot: JSON.stringify(picture) } };
  await pictureForPick(model, element, hostPick, () => assert.fail("filled"));
  await pictureForPick(model, { dataset: { pwArtifactName: "t" } }, hostPick, () => assert.fail("filled"));
  assert.deepEqual(model.sets, []);
});
