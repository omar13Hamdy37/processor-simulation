import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { examples, createTrace } from "../src/trace.mjs";
import { opcodeNames, decodeInstruction, encodeInstruction } from "../src/isa.mjs";

const expected = {
  NOP: {}, HLT: { fsm: "HALTED" }, SETC: { flags: [1, 0, 1] },
  NOT: { regs: { 1: 0xfffffffa }, flags: [0, 1, 1] },
  INC: { regs: { 1: 0 }, flags: [1, 0, 1] },
  OUT: { output: 0x53 }, IN: { regs: { 3: 0x2a } }, MOV: { regs: { 3: 5 } },
  SWAP: { regs: { 1: 7, 2: 5 }, cycles: 7 },
  ADD: { regs: { 3: 12 }, flags: [0, 0, 0] },
  SUB: { regs: { 3: 0xfffffffe }, flags: [0, 1, 1] },
  AND: { regs: { 3: 5 }, flags: [0, 0, 1] },
  IADD: { regs: { 3: 3 }, flags: [0, 0, 1] },
  CMP: { flags: [0, 1, 1] },
  SHR: { regs: { 1: 2 }, flags: [0, 0, 1] },
  SHL: { regs: { 1: 10 }, flags: [0, 0, 1] },
  PUSH: { sp: 0xffe, memory: { 0xfff: 5 } },
  POP: { sp: 0xfff, regs: { 3: 0xa5 } },
  LDM: { regs: { 3: 0xff80 } },
  LDD: { regs: { 3: 0x4d } },
  STD: { memory: { 2: 5 } },
  JZ: { pc: 0x24, flags: [0, 0, 1] },
  JN: { pc: 0x24, flags: [0, 0, 1] },
  JC: { pc: 0x24, flags: [1, 0, 0] },
  JMP: { pc: 0x24 }, CALL: { pc: 0x24, sp: 0xffe, memory: { 0xfff: 0x11 } },
  RET: { pc: 0x35, sp: 0xfff },
  INT: { pc: 0x40, sp: 0xffe, shadow: [1, 0, 1], memory: { 0xfff: 0x11 }, cycles: 7 },
  RTI: { pc: 0x35, sp: 0xfff, flags: [0, 1, 0] },
};

const flags = flags => [flags.Z, flags.N, flags.C];
const defaultWords = [
  0x00000000, 0x08000000, 0x10000000, 0x19000000, 0x21000000, 0x28200000,
  0x33000000, 0x3b200000, 0x41400000, 0x4b280000, 0x53280000, 0x5b280000,
  0x6320fffe, 0x68280000, 0x71000001, 0x79000001, 0x80200000, 0x8b000000,
  0x9300ff80, 0x9b20fffe, 0xa0280003, 0xa8000024, 0xb0000024, 0xb8000024,
  0xc0000024, 0xc8000024, 0xd0000000, 0xd8000000, 0xe0000000,
];

test("all 29 default examples encode and retire with exactly the expected state changes", () => {
  assert.equal(Object.keys(examples).length, 29);
  assert.deepEqual(Object.keys(examples), opcodeNames);
  for (const [index, name] of opcodeNames.entries()) {
    const { steps, final, instruction, cycles } = createTrace(name);
    const start = steps[0].before;
    const effect = expected[name];
    assert.equal(instruction, defaultWords[index], name);
    assert.equal(decodeInstruction(instruction).name, name);
    assert.equal(cycles, effect.cycles ?? 6, name);
    assert.equal(steps.filter(step => step.clockEdge).length, cycles, name);
    assert.deepEqual([...new Set(steps.map(step => step.key))].sort(), ["EX1", "EX2", "ID", "IF", "MEM", "WB"], name);
    assert.equal(final.pc, effect.pc ?? 0x11, name);
    assert.equal(final.sp, effect.sp ?? start.sp, name);
    assert.equal(final.fsm, effect.fsm ?? "RUN", name);
    assert.deepEqual(flags(final.flags), effect.flags ?? flags(start.flags), name);
    assert.deepEqual(flags(final.shadow), effect.shadow ?? flags(start.shadow), name);
    assert.equal(final.output, effect.output ?? start.output, name);
    const registers = start.registers.slice();
    for (const [id, value] of Object.entries(effect.regs ?? {})) registers[id] = value;
    assert.deepEqual(final.registers, registers, name);
    const ram = start.memory.slice();
    for (const [address, value] of Object.entries(effect.memory ?? {})) ram[address] = value;
    assert.deepEqual(final.memory, ram, name);
    assert.ok(["FD", "DE1", "E1E2", "E2M", "MWB"].every(key => final[key] === null), name);
  }
  assert.throws(() => decodeInstruction(0xf8000000), /Reserved opcode/);
  assert.throws(() => encodeInstruction("INT", { imm: 2 }), RangeError);
});

test("taken branch, fall-through, zero shift and interrupt index variants", () => {
  for (const key of ["JZ", "JN", "JC"]) {
    const taken = createTrace(key);
    const fall = createTrace(key, 1);
    assert.equal(taken.final.pc, 0x24);
    assert.equal(fall.final.pc, 0x11);
    assert.deepEqual(fall.final.flags, fall.steps[0].before.flags);
    assert.equal(taken.steps.find(step => step.before.pc !== step.after.pc && step.after.pc === 0x24).key, "IF");
  }
  for (const key of ["SHL", "SHR"]) {
    const zero = createTrace(key, 1);
    assert.equal(zero.final.flags.C, zero.steps[0].before.flags.C);
    assert.equal(zero.final.registers[1], zero.steps[0].before.registers[1]);
  }
  assert.equal(createTrace("INT", 1).final.pc, 0x50);
});

test("stage timing, SWAP overlap, and the two INT Port B operations", () => {
  const edges = trace => trace.steps.filter(step => step.clockEdge).map(step => step.after);
  const swap = createTrace("SWAP");
  const swapEdges = edges(swap);
  assert.ok(swapEdges[1].FD?.secondSwap);
  assert.ok(swapEdges[2].DE1?.tag===29 && swapEdges[2].E1E2?.tag===8);
  assert.deepEqual(swapEdges[4].registers.slice(1, 3), [5, 7]);
  assert.deepEqual(swapEdges[5].registers.slice(1, 3), [7, 7]);
  assert.deepEqual(swapEdges[6].registers.slice(1, 3), [7, 5]);

  const interrupt = edges(createTrace("INT"));
  assert.equal(interrupt[3].memory[0xfff], 0x11);
  assert.equal(interrupt[3].E2M, null);
  assert.ok(interrupt[3].E1E2?.tag===30);
  assert.equal(interrupt[4].lastMemory.action, "read");
  assert.equal(interrupt[4].lastMemory.address, 2);
  assert.equal(interrupt[4].pc, 0x11);
  assert.equal(interrupt[5].pc, 0x40);

  for (const name of ["LDD", "POP"]) {
    const load = edges(createTrace(name));
    assert.equal(load[3].lastMemory.action, "read", name);
    assert.equal(load[4].registers[3], 0, name);
    assert.notEqual(load[5].registers[3], 0, name);
  }
  for (const name of ["JMP", "CALL"]) assert.equal(edges(createTrace(name))[1].pc, 0x24, name);
  for (const name of ["RET", "RTI"]) assert.equal(edges(createTrace(name))[4].pc, 0x35, name);
  assert.equal(edges(createTrace("HLT"))[3].fsm, "HALTED");
});

test("all trace variants point to verified SVG wires and activate the right selectors", async () => {
  const { cells } = JSON.parse(await readFile(new URL("../assets/schematic-inventory.json", import.meta.url), "utf8"));
  const prefix = "";
  const paths = trace => new Set(trace.steps.flatMap(step => step.routes.map(route => route.id)));
  for (const [name, variants] of Object.entries(examples)) {
    for (const index of variants.keys()) {
      for (const step of createTrace(name, index).steps) {
        for (const { id } of step.routes) assert.ok(cells[id]?.route?.selector, name + " edge " + id);
        for (const id of step.cells) assert.ok(cells[id]?.svgSelector, name + " vertex " + id);
      }
    }
  }
  const routes = (name, included, excluded, variant = 0) => {
    const actual = paths(createTrace(name, variant));
    for (const id of included) assert.ok(actual.has(prefix + id), name + " should use " + id);
    for (const id of excluded) assert.ok(!actual.has(prefix + id), name + " should omit " + id);
  };
  routes("LDD", [213, 380, "f41"], [381, "f38"]);
  routes("STD", [213, 381, 196], [380, "f41"]);
  routes("PUSH", [215, 381], [216, 380]);
  routes("POP", [216, 380, "f41"], [215, 381]);
  routes("JZ", [249, 244], [], 0);
  routes("JZ", [386, 231], [249, 244], 1);
  routes("JMP", [96, 320], [249, 266]);
  routes("RET", [216, 266], [233, "f41"]);
  routes("RTI", [216, 266, 233], ["f41"]);
  routes("INT", [215, 219, 380, 381, 266, 390], ["f41"]);
  routes("CMP", [164, 229], [275, "weRF", "f41"]);
  routes("IN", [179, "f38"], [195, 380]);
  routes("OUT", [195, 225], [179, "weRF", 381]);
});

