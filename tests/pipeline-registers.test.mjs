import assert from "node:assert/strict";
import test from "node:test";
import {
  createProgramTrace, createTrace, examples, pipelineRegisterFields, pipelineRegisters,
} from "../src/trace.mjs";
import { programs } from "../src/programs.mjs";

const fields = (snapshot, key) => Object.fromEntries(pipelineRegisterFields(key, snapshot[key]));
const before = (trace, cycle) => trace.steps.find(step => step.cycle === cycle).before;
const after = (trace, cycle) => trace.steps.find(step => step.cycle === cycle && step.clockEdge).after;

test("ADD inspection follows actual clock edges from fetch to retirement", () => {
  const trace = createTrace("ADD");
  assert.equal(fields(before(trace, 1), "FD")["instr[31:0]"], "—");
  assert.equal(fields(before(trace, 2), "FD")["instr[31:0]"], "0x4B280000");
  assert.deepEqual(fields(before(trace, 3), "DE1"), {
    Valid: "1",
    "Ctrl[31:0]": "0xB00E0001",
    "OpA[31:0]": "0x00000005",
    "OpB[31:0]": "0x00000007",
    "Imm[15:0]": "0x0000",
    "SrcA[2:0]": "R1 (0b001)",
    "SrcB[2:0]": "R2 (0b010)",
    "Rdst[2:0]": "R3 (0b011)",
  });
  const cycle4 = before(trace, 4);
  assert.equal(fields(cycle4, "E1E2")["Result[31:0]"], "0x0000000C");
  assert.equal(fields(cycle4, "E1E2")["Flags[3:0]"], "0000");
  assert.equal(fields(cycle4, "E2M").Valid, "0");
  assert.equal(fields(after(trace, 4), "E1E2").Valid, "0");
  assert.equal(fields(after(trace, 4), "E2M")["Result[31:0]"], "0x0000000C");
  assert.equal(fields(before(trace, 6), "MWB")["Ctrl[1:0]"], "0b01");
  assert.equal(fields(before(trace, 6), "MWB")["dout_B[31:0]"], "—");
  assert.equal(fields(after(trace, 6), "MWB").Valid, "0");
});

test("loads, interrupts, shifts and SWAP expose their own latched values", () => {
  const load = createTrace("LDD");
  assert.equal(fields(before(load, 6), "MWB")["dout_B[31:0]"], "0x0000004D");
  assert.equal(fields(before(load, 6), "MWB")["Ctrl[1:0]"], "0b11");
  const interrupt = createTrace("INT");
  assert.equal(fields(before(interrupt, 5), "E1E2").Valid, "1");
  assert.equal(fields(before(interrupt, 5), "E2M").Valid, "0");
  assert.equal(fields(before(interrupt, 7), "MWB")["dout_B[31:0]"], "0x00000040");
  assert.equal(fields(before(createTrace("SHR", 1), 4), "E1E2")["Flags[3:0]"], "00–1");
  const swap = before(createTrace("SWAP"), 4);
  assert.equal(fields(swap, "E1E2")["Rdst[2:0]"], "R1 (0b001)");
  assert.equal(fields(swap, "DE1")["Rdst[2:0]"], "R2 (0b010)");
});

test("register fields are defined for every snapshot and never reuse flushed payloads", () => {
  const traces = [
    ...Object.entries(examples).flatMap(([name, variants]) => variants.map((_, index) => createTrace(name, index))),
    ...Object.values(programs).map(createProgramTrace),
  ];
  const counts = [2, 8, 7, 4, 5];
  for (const trace of traces) {
    for (const step of trace.steps) {
      for (const snapshot of [step.before, step.after]) {
        pipelineRegisters.forEach(({ key }, index) => {
          const rows = pipelineRegisterFields(key, snapshot[key]);
          const context = trace.name + ", cycle " + step.cycle + ", " + key;
          assert.equal(rows.length, counts[index], context);
          assert.equal(rows[0][1], snapshot[key] ? "1" : "0", context);
          for (const [, value] of rows.slice(1)) {
            assert.match(value, /^(—|0x[\dA-F]+|0b[01]+|R[0-7] \(0b[01]{3}\)|[01–]{4})$/, context);
            if (!snapshot[key]) assert.equal(value, "—", context);
          }
        });
      }
    }
  }
});
