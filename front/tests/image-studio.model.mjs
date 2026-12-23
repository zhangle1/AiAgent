// node --experimental-strip-types tests/image-studio.model.mjs
import assert from "node:assert/strict";
import {
  blank,
  decode,
  designPrompt,
  edited,
  historyStep,
  layer,
  matchesDesignRequest,
  priorDesignSource,
  projectReply,
  previewOnSheet,
  sheet,
  validate,
} from "../components/image-studio/document.ts";

const a = blank(),
  title = layer("text", { x: 200, y: 100, text: "春日" });
a.layers.push(title);
const doc = sheet("首页.kbdesign.json", a);
const lines = [
  { op: "update", id: title.id, props: { y: 76, fill: "#ffffff" } },
  { op: "add", kind: "ellipse", props: { name: "太阳", w: 60, h: 60 } },
].map((x) => JSON.stringify(x));
const prefix = "\x60\x60\x60kbdesign\n",
  end = "\n\x60\x60\x60";
const white = blank();
const face = { op: "add", kind: "ellipse", props: { name: "小熊", x: 640, y: 240, w: 600, h: 500, fill: "#ffedcc" } };
const cartoon = projectReply(white, prefix + JSON.stringify(face, null, 2) + end, true);
assert.equal(cartoon.art.layers[1].name, "小熊");
assert.equal(white.layers.length, 1);
const stars = Array.from({ length: 60 }, (_, i) => ({
  op: "add",
  kind: "ellipse",
  props: { x: 32 * i, y: 50, w: 12, h: 12, fill: "#ffcc44" },
}));
const picture = [face, ...stars].map((item) => JSON.stringify(item)).join("\n");
assert.equal(projectReply(white, prefix + picture + end, true).count, 61);
const original = sheet("测试1.kbdesign.json", white);
const request = designPrompt(original, true) + "\n用户需求：帮我生成一张卡通图";
assert.match(request, /当前只能使用 add/);
assert.equal(matchesDesignRequest(original, request), true);
assert.equal(matchesDesignRequest(sheet(original.path, white), request), false);
const legacyRequest = request.replace(`"sheet":"${original.id}",`, "");
assert.equal(matchesDesignRequest(original, legacyRequest), true);
assert.equal(matchesDesignRequest(edited(original, white), legacyRequest), false);
assert.equal(matchesDesignRequest(sheet(original.path, blank()), legacyRequest), false);
assert.equal(matchesDesignRequest(edited(original, white), request), false);
const newer = edited(original, cartoon.art);
const prior = priorDesignSource(newer, request);
assert.equal(prior.revision, 0);
assert.deepEqual(prior.art, white);
assert.notEqual(prior.revision, newer.revision);
assert.equal(priorDesignSource({ ...newer, path: "other" }, request), undefined);
assert.equal(priorDesignSource({ ...newer, id: "other" }, request), undefined);
assert.equal(priorDesignSource(newer, legacyRequest), undefined);
const clipped = sheet("long", { ...white, layers: [layer("text", { text: "x".repeat(300) })] });
assert.equal(priorDesignSource(edited(clipped, white), designPrompt(clipped, true) + "\n用户需求：画图"), undefined);

assert.equal(matchesDesignRequest(sheet(original.path, blank()), request), false);
const curved = { op: "add", kind: "text", props: { text: '星星 "} ] \\ { ```' } };
const formatted = prefix + JSON.stringify(curved, null, 2) + "\r\n" + JSON.stringify(face, null, 2);
assert.equal(projectReply(white, formatted.slice(0, -3), false).count, 1);
assert.equal(projectReply(white, formatted + end, true).art.layers[1].text, curved.props.text);
const arrayBlock = (items) => prefix + JSON.stringify(items, null, 2) + end;
assert.equal(projectReply(white, arrayBlock([face, ...stars]), true).count, 61);
assert.equal(projectReply(white, arrayBlock(Array(199).fill(face)), true).art.layers.length, 200);
assert.throws(() => projectReply(white, arrayBlock(Array(200).fill(face)), true), /第 200 条.*最多 200 层/);
assert.throws(() => projectReply(white, arrayBlock([face]) + "\n" + prefix + "{" + end, true), /第 2 条.*JSON/);
assert.throws(
  () => projectReply(white, arrayBlock([face, { op: "update", id: white.layers[0].id, props: { fill: "#000000" } }]), true),
  /第 2 条.*已锁定/,
);
assert.throws(() => projectReply(white, arrayBlock([face, { ...face, props: { blur: 100 } }]), true), /第 2 条.*blur/);
assert.throws(() => projectReply(white, prefix + "[]" + end, true), /为空/);
assert.equal(white.layers.length, 1);
assert.equal(white.layers[0].fill, "#ffffff");
const partial = prefix + lines[0] + "\n" + lines[1].slice(0, 12);
const projection = projectReply(a, partial, false);
assert.equal(projection.count, 1);
assert.equal(projection.art.layers[1].y, 76);
assert.equal(doc.art.layers[1].y, 100);
assert.throws(() => projectReply(a, partial, true));
const proposed = projectReply(a, prefix + lines.join("\n") + end, true);
assert.equal(proposed.count, 2);
const pending = { ...proposed, base: doc.art, revision: doc.revision, sheet: doc.id, done: true };
const manual = patch => edited(doc, { ...a, layers: [a.layers[0], { ...title, ...patch }] });
const combined = previewOnSheet(manual({ text: "人工改字" }), pending);
assert.equal(combined.art.layers[1].text, "人工改字");
assert.equal(combined.art.layers[1].y, 76);
assert.equal(combined.art.layers[2].name, "太阳");
assert.equal(combined.revision, 1);
assert.equal(previewOnSheet(manual({ y: 12 }), pending), null);
assert.equal(previewOnSheet(manual({ locked: true }), pending), null);
assert.equal(previewOnSheet(edited(doc, white), pending), null);
assert.equal(previewOnSheet(sheet(doc.path, a), pending), null);
assert.equal(previewOnSheet(edited(doc, { ...a, width: 100 }), pending), null);
const result = edited(doc, proposed.art);
assert.equal(result.revision, 1);
assert.equal(result.art.layers.length, 3);
const undo = historyStep(result, false);
assert.equal(undo.revision, 2);
assert.deepEqual(undo.art, a);
assert.deepEqual(historyStep(undo, true).art, result.art);
assert.deepEqual(decode(JSON.stringify(result.art)), result.art);
for (const command of [
  { op: "update", id: title.id, props: { src: "https://invalid.local/a.png" } },
  { op: "update", id: title.id, props: { locked: true } },
  { op: "update", id: title.id, props: { x: 1e10 } },
  { op: "update", id: title.id, props: { fill: "url(javascript:1)" } },
  { op: "update", id: a.layers[0].id, props: { visible: false } },
  { op: "update", id: "missing", props: { x: 42 } },
  { op: "add", kind: "image", props: { src: "file:///example" } },
  { op: "git", props: { name: "push" } },
])
  assert.throws(() => projectReply(a, prefix + lines[0] + "\n" + JSON.stringify(command) + end, true));
const group = layer("group", { locked: true });
assert.throws(() => projectReply({ ...a, layers: [group, { ...title, parent: group.id }] }, prefix + lines[0] + end, true));
assert.throws(() => validate({ ...a, layers: [{ ...group, parent: group.id }] }));
assert.throws(() => decode(JSON.stringify({ ...a, layers: [layer("image", { src: "https://invalid.local/untrusted" })] })));
console.log("Image studio model: streaming, round trip, atomic undo, locks and invalid payloads OK");
