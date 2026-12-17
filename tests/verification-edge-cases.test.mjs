import assert from "node:assert/strict";
import test from "node:test";
import { calculate, encodeInstruction } from "../src/isa.mjs";
import { advanceProgramClock, createProgramTrace, createTrace } from "../src/trace.mjs";
import { programs } from "../src/programs.mjs";

const code = (address, name, fields) => ({ address, name, fields });
const run = (code, seed) => createProgramTrace({ name: "Verification program", code, seed });
const mask32 = 0xffffffffn;

test("ALU arithmetic and logical shifts match a bit-level reference", () => {
  const samples = [0, 1, 2, 0x55555555, 0x7fffffff, 0x80000000, 0x80000001, 0xfffffffe, 0xffffffff];
  for (const a of samples) {
    for (const b of samples) {
      const A = BigInt(a), B = BigInt(b);
      for (const [op, expected, carry] of [
        [0, A + B, Number(A + B > mask32)], [1, A - B, Number(A < B)],
        [2, A & B, undefined], [3, ~A, undefined], [6, A, undefined], [7, B, undefined],
      ]) {
        const value = Number(expected & mask32);
        assert.deepEqual(calculate(op, a, b), {
          result: value, flags: { Z: Number(value === 0), N: Number(value >= 0x80000000), C: carry }, shiftZero: false,
        });
      }
    }
    for (let amount = 0; amount <= 63; amount++) {
      const A = BigInt(a);
      const count = BigInt(amount % 32);
      for (const [op, result, shiftedOut] of [
        [4, (A << count) & mask32, (A >> (32n - count)) & 1n],
        [5, A >> count, count ? (A >> (count - 1n)) & 1n : 0n],
      ]) {
        assert.deepEqual(calculate(op, a, amount), {
          result: Number(result),
          flags: { Z: Number(result === 0n), N: Number(result >= 0x80000000n), C: count ? Number(shiftedOut) : undefined },
          shiftZero: count === 0n,
        });
      }
    }
  }
});

test("each reserved opcode becomes a side-effect-free decode bubble", () => {
  const trace = run([code(0x13, "INC", { rd: 3 }), code(0x14, "HLT")], {
    memory: { 0x10: 0xe800ffff, 0x11: 0xf000ffff, 0x12: 0xf800ffff },
  });
  const bubbles = trace.steps.filter(step => step.title === "Decode the reserved word as a bubble");
  assert.deepEqual(bubbles.map(step => step.signals[0][1]), ["11101", "11110", "11111"]);
  assert.ok(bubbles.every(step => step.slotActions.DE1 === "bubble"));
  assert.ok(!trace.steps.some(step => step.before.DE1?.name === "Reserved"));
  assert.equal(trace.final.registers[3], 1);
  assert.equal(trace.final.sp, 0xfff);
  assert.equal(trace.final.output, 0);
});

test("taken branch releases HOLD from each wrong-path serializing opcode", () => {
  for (const name of ["HLT", "RET", "INT", "RTI"]) {
    const trace = run([
      code(0x10, "JZ", { imm: 0x18 }),
      code(0x11, name), code(0x12, "STD", { rs1: 1, rs2: 2 }),
      code(0x18, "LDM", { rd: 5, imm: 42 }), code(0x19, "HLT"),
    ], { flags: { Z: 1 } });
    const flush = trace.steps.find(step => step.hazard === "branch-flush");
    assert.equal(flush.before.fsm, "HOLD", name);
    assert.equal(flush.before.DE1.name, name);
    const edge=trace.steps.find(e=>e.cycle===flush.cycle && e.clockEdge);
    assert.equal(edge.after.fsm, "RUN", name);
    assert.equal(edge.after.FD.pc, 0x18, name);
    assert.equal(trace.final.lastMemory, null, name);
    assert.equal(trace.final.registers[5], 42, name);
    assert.equal(trace.final.sp, 0xfff, name);
    assert.equal(trace.final.flags.Z, 0, name);
  }
});

test("an older MEM redirect suppresses all same-clock younger EX2 and ID side effects", () => {
  const beforeSlot = (name, key) => createTrace(name).steps.find(step => step.before[key])?.before[key];
  const start = createProgramTrace(programs.call).steps[0].before;
  for (const name of ["STD", "OUT", "SETC", "PUSH", "INT", "RTI", "JZ", "HLT"]) {
    const state = {
      ...start, fsm: "HOLD", qb:beforeSlot("RET","E2M").request.value, FD: beforeSlot("JMP", "FD"), DE1: beforeSlot("ADD", "DE1"),
      E1E2: beforeSlot(name, "E1E2"), E2M: beforeSlot("RET", "E2M"), MWB: beforeSlot("LDM", "MWB"),
    };
    const { next, events } = advanceProgramClock(state);
    assert.equal(next.FD.pc, state.E2M.request.value, name);
    assert.equal(next.fsm, "RUN", name);
    assert.equal(next.registers[state.MWB.rd], state.MWB.value, name);
    for (const field of ["sp", "flags", "shadow", "output", "memory", "lastMemory"]) {
      assert.equal(next[field], state[field], name + " " + field);
    }
    for (const slot of ["DE1", "E1E2", "E2M"]) assert.equal(next[slot], null, name);
    assert.deepEqual(events.find(e=>e.hazard==="mem-redirect").slotActions, { FD: "flushed", DE1: "flushed", E1E2: "flushed" });
    assert.ok(events.some(e=>e.routes.some(route => route.id === "memK")));
  }
});

test("PC and SP retain 32 bits while the RAM address wraps to 12", () => {
  const trace = run([
    code(0xffe, "PUSH", { rs1: 1 }), code(0xfff, "POP", { rd: 3 }), code(0x000, "HLT"),
  ], { pc: 0xfffffffe, sp: 0, registers: { 1: 0xdeadbeef } });
  const accesses = trace.steps.filter(step => step.clockEdge && step.before.lastMemory !== step.after.lastMemory);
  assert.equal(accesses[0].after.sp, 0xffffffff);
  assert.equal(accesses[0].after.lastMemory.address, 0);
  // The push replaces the word that was already fetched into F/D.
  assert.equal(accesses[1].after.lastMemory.address, 0);
  assert.equal(trace.final.registers[3], 0xdeadbeef);
  assert.equal(trace.final.sp, 0);
  assert.equal(trace.final.pc, 1);
  assert.equal(trace.final.memory[0], 0xdeadbeef);
  assert.equal(trace.steps[0].before.memory[0], encodeInstruction("HLT"));
});

test("a pending load is matched only against used register fields", () => {
  const trace = run([
    code(0x10, "LDD", { rd: 3, rs1: 1 }),
    code(0x11, "LDM", { rd: 3, rs1: 3, rs2: 3, imm: 8 }),
    code(0x12, "HLT"),
  ], { registers: { 1: 0x21 }, memory: { 0x21: 0x25 } });
  assert.ok(!trace.steps.some(step => step.hazard === "load-use"));
  assert.equal(trace.final.registers[3], 8);
});

