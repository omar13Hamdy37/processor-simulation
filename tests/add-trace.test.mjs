import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { add32, createAddTrace, encodeAdd, stages } from "../src/trace.mjs";

test("ADD encoding and unsigned flags match 32-bit hardware", () => {
  assert.equal(encodeAdd(3, 1, 2), 0x4b280000);
  assert.throws(() => encodeAdd(8, 1, 2), RangeError);
  assert.deepEqual(add32(0xffffffff, 1), { result: 0, flags: { Z: 1, N: 0, C: 1 } });
  assert.deepEqual(add32(0x7fffffff, 1), { result: 0x80000000, flags: { Z: 0, N: 1, C: 0 } });
});

test("one tracked instruction crosses all six stages in order", () => {
  const { steps, final } = createAddTrace();
  const commits = steps.filter(step => step.clockEdge);
  assert.deepEqual(commits.map(step => step.key), stages.map(stage => stage.key));
  assert.deepEqual(commits.map(step => step.cycle), [1, 2, 3, 4, 5, 6]);
  assert.equal(commits[0].before.pc, 0x10);
  assert.equal(commits[0].after.pc, 0x11);
  assert.equal(commits[0].after.FD.word, 0x4b280000);
  assert.equal(commits[1].after.DE1.tag, 9);
  assert.deepEqual([commits[1].after.DE1.a, commits[1].after.DE1.b], [5, 7]);
  assert.equal(commits[2].after.E1E2.result, 12);
  assert.deepEqual(commits[2].after.flags, { Z: 1, N: 0, C: 1 });
  assert.deepEqual(commits[3].after.flags, { Z: 0, N: 0, C: 0 });
  assert.equal(commits[4].after.MWB.value, 12);
  assert.deepEqual(steps.slice(0, -1).map(step => step.after.registers[3]), Array(steps.length - 1).fill(0));
  assert.equal(final.registers[3], 12);
  assert.equal(final.MWB, null);
});

test("every pulse resolves to a drawn wire and the selected input is 0", async () => {
  const inventory = JSON.parse(await readFile(new URL("../assets/schematic-inventory.json", import.meta.url), "utf8"));
  const prefix = "";
  const { steps } = createAddTrace();
  for (const step of steps) {
    for (const route of step.routes) assert.ok(inventory.cells[route.id]?.route?.selector, route.id);
    for (const id of step.cells) assert.ok(inventory.cells[id]?.svgSelector, id);
  }
  const routeIds = new Set(steps.flatMap(step => step.routes.map(route => route.id)));
  for (const inactive of [179, 263, 266, 380, 381, 215, 216]) assert.ok(!routeIds.has(prefix + inactive));
  for (const id of ["pcReq","14","f38","muxM","259","RFdata"]) assert.ok(routeIds.has(id));
});
