import test from "node:test";
import assert from "node:assert/strict";
import { createProgramTrace, createTrace } from "../src/trace.mjs";
import { programs } from "../src/programs.mjs";

const normal = number => "NmHi5bf_lsRqVBC_j_y9-" + number;
const forward = number => "JPLLOwBmRaoEZWfui3SV-" + number;
const find = (trace, title) => {
  const step = trace.steps.find(item => item.title === title);
  assert.ok(step, title);
  return step;
};
const route = (step, id) => {
  const item = step.routes.find(path => path.id === id);
  assert.ok(item, step.title + " is missing " + id);
  return item;
};
const ordered = (step, ...ids) => {
  const phases = ids.map(id => route(step, typeof id === "number" ? normal(id) : id).phase);
  for (let index = 1; index < phases.length; index++) {
    assert.ok(phases[index - 1] < phases[index], step.title + " must order routes " + ids.join(", "));
  }
};

test("the full instruction arrives before any decode branch and the register muxes pass their selected addresses", () => {
  const add = createTrace("ADD");
  ordered(find(add, "Select the sequential PC"), 10, 14, 9);
  ordered(find(add, "Select the sequential PC"), 333, 9);
  const split = find(add, "Split the instruction fields");
  for (const branch of [60, 66, 67, 68]) ordered(split, 51, branch);
  const inputs = find(add, "Select register file inputs");
  ordered(inputs, 312, 100, 112);
  ordered(inputs, 313, 103);
  assert.equal(route(inputs, normal(100)).label, "R1");
  assert.equal(route(inputs, normal(103)).label, "R2");
  assert.deepEqual(route(inputs, normal(103)).endAt, [1916.6, 911.2]);
  assert.equal(route(find(add, "Latch inputs in D/E1"), normal(106)).label, "R3");
});

test("execute and memory routes show mux inputs before the dependent output", () => {
  ordered(find(createTrace("IADD"), "Run the ALU"), 173, 175, 159);
  ordered(find(createTrace("ADD"), "Run the ALU"), 363, 159);
  ordered(find(createTrace("SETC"), "Select and commit flags"), 243, 229);
  ordered(find(createTrace("LDD"), "Select the Port B address"), 197, 201, 213, 222);
  ordered(find(createTrace("POP"), "Select the Port B address"), 376, 222);
  ordered(find(createTrace("RET"), "Load PC from the RAM response"), forward(9), 266, 9);
  const add = createTrace("ADD");
  assert.ok(add.steps.indexOf(find(add, "Select write-back mux input 0")) <
    add.steps.indexOf(find(add, "Write the result to the register file")));
});

test("Decode and EX1 label each original register operand, including a forwarded load", () => {
  const add = createTrace("ADD");
  const expectOperands = (step, a, b) => {
    assert.equal(route(step, a).label, "R1");
    assert.equal(route(step, b).label, "R2");
  };
  expectOperands(find(add, "Latch inputs in D/E1"), normal(114), normal(116));
  expectOperands(find(add, "Use the latched operands"), normal(136), normal(139));
  expectOperands(find(add, "Run the ALU"), normal(151), normal(159));

  const loadUse = createProgramTrace(programs.ldd);
  const addSteps = { steps: loadUse.steps.filter(step => step.instruction === "ADD @ 0x011") };
  expectOperands(find(addSteps, "Latch inputs in D/E1"), normal(114), normal(116));
  expectOperands(find(addSteps, "Forward the newest ready operands"), forward(47), normal(139));
  expectOperands(find(addSteps, "Run the ALU"), normal(151), normal(159));
});

test("only unchanged register values retain their labels after execution", () => {
  for (const name of ["ADD", "SUB", "AND", "IADD", "INC", "NOT", "CMP", "SHL", "SHR", "IN", "LDM", "CALL"]) {
    const result = route(find(createTrace(name), "Latch the ALU outputs"), normal(165));
    assert.equal(result.label, undefined, name);
  }

  const checks = [
    ["ADD", "Write the result to the register file", 275, undefined],
    ["MOV", "Write the result to the register file", 275, "R1"],
    ["SWAP", "Write the result to the register file", 275, "R2"],
    ["SWAP", "Write the result to the register file", 276, "R1"],
    ["OUT", "Commit the output port", 225, "R1"],
    ["PUSH", "Write the RAM word", 196, "R1"],
    ["STD", "Write the RAM word", 196, "R1"],
    ["STD", "Select the Port B address", 197, "R2"],
    ["STD", "Select the Port B address", 213, undefined],
    ["LDD", "Latch the write-back inputs", 263, undefined],
    ["POP", "Latch the write-back inputs", 263, undefined],
  ];
  for (const [name, title, wire, expected] of checks) {
    assert.equal(route(find(createTrace(name), title), normal(wire)).label, expected, name + " " + title);
  }
});

test("overlapping stages identify their own instruction and both SWAP destinations", () => {
  const swap = createTrace("SWAP");
  const first = find(swap, "Select register file inputs");
  assert.equal(first.instruction, "SWAP µ1 · R1 ← old R2 @ 0x010");
  assert.equal(route(first, normal(103)).label, "R2");
  const second = find(swap, "Decode SWAP µ2");
  assert.equal(second.instruction, "SWAP µ2 · R2 ← old R1 @ 0x010");
  const concurrent = swap.steps.filter(step => step.cycle === second.cycle && step.key === "EX1");
  assert.ok(concurrent.length);
  assert.ok(concurrent.every(step => step.instruction === first.instruction));
  const latch = swap.steps.find(step => step.cycle === second.cycle && step.title === "Latch inputs in D/E1");
  assert.equal(route(latch, normal(106)).label, "R2");

  const load = createProgramTrace(programs.ldd);
  const stall = find(load, "Stall for the load result");
  assert.equal(stall.instruction, "ADD @ 0x011");
  assert.ok(load.steps.some(step => step.cycle === stall.cycle && step.key === "EX1" &&
    step.instruction === "LDD @ 0x010"));

  const irq = createProgramTrace(programs.irq);
  assert.equal(find(irq, "Read the reset vector").instruction, "Reset");
  assert.equal(find(irq, "Enter the IRQ handler").instruction, "Hardware IRQ");
  assert.ok(irq.steps.some(step => step.instruction === "HLT @ 0x014"));
});
