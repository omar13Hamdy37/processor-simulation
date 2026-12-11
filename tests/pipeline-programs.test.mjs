import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createProgramTrace } from "../src/trace.mjs";
import { programs } from "../src/programs.mjs";
import { reportRoutes } from "../src/schematic.mjs";

const run = id => createProgramTrace(programs[id]);
const clockEdges = trace => trace.steps.filter(step => step.clockEdge);
const forwardingAt = (trace, address) => trace.steps.find(step => step.forwarding && step.before.DE1?.pc === address);
const accessEdges = trace => clockEdges(trace).filter(step => step.before.lastMemory !== step.after.lastMemory);
const original = number => "NmHi5bf_lsRqVBC_j_y9-" + number;

test("each fixed preset drains or halts and every highlighted path is mapped", async () => {
  const source = JSON.parse(await readFile(new URL("../assets/schematic-inventory.json", import.meta.url), "utf8"));
  assert.equal(Object.keys(programs).length, 10);
  for (const [id, program] of Object.entries(programs)) {
    const trace = createProgramTrace(program);
    assert.equal(trace.final.fsm, program.stopAt === undefined ? "HALTED" : "RUN", id);
    assert.ok(trace.code.every(row => row.assembly?.startsWith(row.name)), id);
    if (program.stopAt !== undefined) {
      assert.equal(trace.final.pc, program.stopAt, id);
      assert.ok(!trace.steps.some(step => step.instruction?.endsWith(" @ 0x" +
        program.stopAt.toString(16).toUpperCase().padStart(3, "0"))), id);
    }
    assert.equal(clockEdges(trace).length, trace.cycles, id);
    assert.ok(["FD", "DE1", "E1E2", "E2M", "MWB"].every(slot => !trace.final[slot]), id);
    for (const step of trace.steps) {
      for (const cell of step.cells) assert.ok(source.cells[cell]?.svgSelector, id + " cell " + cell);
      for (const route of step.routes) {
        assert.ok(route.id.startsWith("report:") ?
          reportRoutes[route.id.slice(7)]?.d : source.cells[route.id]?.route?.selector, id + " route " + route.id);
        if (route.endAt) assert.match(source.cells[route.id].route.d, /L [-.0-9]+ [-.0-9]+ L [-.0-9]+ [-.0-9]+$/);
      }
    }
  }
});

test("newest matching EX2 producer wins, operands forward separately, and WB bypasses ID", () => {
  const trace = run("forwarding");
  assert.deepEqual(trace.final.registers.slice(3), [8, 13, 21, 13, 15]);
  const first = forwardingAt(trace, 0x12);
  assert.equal(first.before.E2M.rd, 3);
  assert.equal(first.before.E2M.result, 2);
  assert.deepEqual([first.forwarding.A.pin, first.forwarding.A.value, first.forwarding.B.pin], [1, 8, 0]);
  const second = forwardingAt(trace, 0x13);
  assert.deepEqual([second.forwarding.A.pin, second.forwarding.B.pin], [1, 2]);
  const third = forwardingAt(trace, 0x14);
  assert.deepEqual([third.forwarding.A.pin, third.forwarding.B.pin], [0, 3]);
  const bypass = trace.steps.find(step => step.title.includes("Bypass WB") && step.before.FD.pc === 0x15);
  assert.equal(bypass.before.registers[3], 2);
  assert.equal(bypass.before.MWB.value, 8);
  assert.equal(forwardingAt(trace, 0x15).forwarding.A.value, 8);
  assert.equal(forwardingAt(trace, 0x15).forwarding.A.pin, 0);
});

test("LDD and POP hold for exactly one cycle before MEM forwarding", () => {
  for (const [id, value, address] of [["ldd", 0x25, 0x21], ["pop", 0x2a, 0xfff]]) {
    const trace = run(id);
    assert.deepEqual(trace.code.map(row => row.assembly), [
      id === "ldd" ? "LDD R1, 0(R4)" : "POP R1",
      "ADD R3, R1, R2",
    ]);
    assert.equal(trace.cycles, 8, id);
    const stalls = trace.steps.filter(step => step.hazard === "load-use");
    assert.equal(stalls.length, 1, id);
    const stall = stalls[0];
    assert.equal(stall.cycle, 3, id);
    const end = clockEdges(trace).find(step => step.cycle === stall.cycle).after;
    assert.equal(end.pc, stall.before.pc, id);
    assert.deepEqual(end.FD, stall.before.FD, id);
    assert.equal(end.DE1, null, id);
    assert.equal(end.E1E2.pc, 0x10, id);
    assert.equal(trace.final.registers[1], value, id);
    assert.equal(trace.final.registers[3], value + 7, id);
    const forwarded = forwardingAt(trace, 0x11);
    assert.equal(forwarded.cycle, stall.cycle + 2, id);
    assert.deepEqual([forwarded.forwarding.A.pin, forwarded.forwarding.A.value, forwarded.before.E2M.request.address], [2, value, address], id);
  }
});

test("taken branch flushes pending OUT and STD while fall-through executes them", () => {
  const taken = run("taken");
  const fall = run("fall");
  const cut = taken.steps.find(step => step.hazard === "branch-flush");
  assert.equal(cut.before.DE1.name, "OUT");
  assert.equal(cut.before.FD.name, "STD");
  assert.deepEqual(cut.slotActions, { FD: "flushed", DE1: "flushed" });
  assert.equal(cut.after.pc, 0x14);
  assert.equal(cut.after.DE1, null);
  assert.equal(cut.after.E1E2, null);
  assert.equal(taken.final.output, 0);
  assert.equal(taken.final.memory[0x21], 0);
  assert.equal(taken.final.pc, 0x15);
  assert.equal(fall.steps.some(step => step.hazard === "branch-flush"), false);
  assert.equal(fall.final.output, 7);
  assert.equal(fall.final.memory[0x21], 7);
  assert.equal(fall.final.pc, 0x15);
});

test("same-address collision commits Port B and replays Port A without reissuing F/D", () => {
  const trace = run("collision");
  const replay = trace.steps.find(step => step.hazard === "fetch-replay");
  assert.equal(replay.before.pc, 0x13);
  assert.equal(replay.after.pc, 0x13);
  assert.equal(replay.after.lastMemory.action, "write");
  assert.equal(replay.after.lastMemory.address, 0x13);
  assert.equal(replay.before.FD.name, "INC");
  assert.equal(replay.after.DE1.name, "INC");
  assert.equal(replay.after.FD, null);
  assert.ok(replay.routes.every(route => route.kind === "report"));
  const next = clockEdges(trace).find(step => step.cycle === replay.cycle + 1);
  assert.equal(next.after.FD.word, next.after.memory[0x13]);
  assert.equal(trace.final.memory[0x13], 0x95000042);
  assert.equal(trace.final.registers[5], 0x42);
  assert.equal(trace.final.registers[6], 1);
  assert.equal(trace.replacement.assembly, "LDM R5, 0x0042");
});

test("SWAP ignores only its paired micro-op and forwards both swapped operands", () => {
  const trace = run("swap");
  const second = trace.steps.find(step => step.before.DE1?.ctl.swap2 && step.forwarding);
  assert.equal(second.before.E1E2.ctl.swap1, true);
  assert.equal(second.forwarding.A.skippedPair, true);
  assert.deepEqual([second.forwarding.A.pin, second.forwarding.A.value], [2, 9]);
  const consumer = forwardingAt(trace, 0x12);
  assert.deepEqual([consumer.forwarding.A.pin, consumer.forwarding.A.value, consumer.forwarding.B.pin,
    consumer.forwarding.B.value], [1, 9, 2, 7]);
  assert.deepEqual(trace.final.registers.slice(1, 5), [7, 9, 0, 16]);
});

test("software INT pushes its sequential link and RTI restores the stack and flags", () => {
  const trace = run("interrupt");
  const [push, vector, pop] = accessEdges(trace);
  assert.deepEqual([push.after.lastMemory.action, push.after.lastMemory.address, push.after.lastMemory.value],
    ["write", 0xfff, 0x11]);
  assert.equal(push.after.E2M, null);
  assert.deepEqual([vector.after.lastMemory.action, vector.after.lastMemory.address], ["read", 2]);
  assert.equal(vector.cycle, push.cycle + 1);
  assert.equal(pop.before.flags.C, 1);
  assert.equal(pop.after.flags.C, 0);
  assert.equal(trace.final.sp, 0xfff);
  assert.equal(trace.final.registers[5], 0x42);
  assert.equal(trace.final.pc, 0x12);
});

test("reset loads vector 0 and hardware IRQ drains before pushing the resolved PC", () => {
  const trace = run("irq");
  const [reset, push, vector, pop] = accessEdges(trace);
  assert.deepEqual(reset.after.lastMemory, { action: "read", address: 0, value: 0x10 });
  assert.deepEqual(reset.after.registers, Array(8).fill(0));
  assert.equal(clockEdges(trace)[1].after.pc, 0x10);
  const branch = trace.steps.find(step => step.hazard === "branch-flush");
  assert.equal(branch.before.irqPending, true);
  assert.equal(branch.after.pc, 0x14);
  assert.ok(push.cycle > branch.cycle);
  assert.ok(["FD", "DE1", "E1E2", "E2M", "MWB"].every(slot => !push.before[slot]));
  assert.deepEqual(push.after.lastMemory, { action: "write", address: 0xfff, value: 0x14 });
  assert.deepEqual(vector.after.lastMemory, { action: "read", address: 1, value: 0x30 });
  assert.equal(vector.cycle, push.cycle + 1);
  assert.equal(pop.after.lastMemory.value, 0x14);
  assert.equal(trace.final.irqPending, false);
  assert.equal(trace.final.registers[6], 1);
  assert.equal(trace.final.pc, 0x15);
  assert.equal(trace.final.sp, 0xfff);
  assert.equal(trace.final.output, 0);
});

test("an IRQ arriving during a split SWAP waits for both halves and uses the next PC", () => {
  const trace = createProgramTrace({
    ...programs.swap, irqCycle: 3,
    seed: { memory: { 1: 0x30 } },
    code: [...programs.swap.code, { address: 0x30, name: "RTI" }],
  });
  const push = accessEdges(trace)[0];
  assert.deepEqual(push.before.registers.slice(1, 3), [7, 9]);
  assert.equal(push.after.lastMemory.value, 0x12);
  assert.equal(trace.final.registers[4], 16);
});


test("CALL redirects in ID, pushes its own link, and RET resumes the caller", () => {
  const trace = run("call");
  const clocks = clockEdges(trace);
  assert.equal(clocks[1].after.pc, 0x20);
  const [push, pop] = accessEdges(trace);
  assert.deepEqual(push.after.lastMemory, { action: "write", address: 0xfff, value: 0x11 });
  assert.deepEqual(pop.after.lastMemory, { action: "read", address: 0xfff, value: 0x11 });
  assert.ok(trace.steps.some(step => step.key === "MEM" && step.before.pc !== step.after.pc && step.after.pc === 0x11));
  assert.equal(trace.final.sp, 0xfff);
  assert.equal(trace.final.registers[5], 0x2f);
});

test("a younger direct jump loses to an older taken branch", () => {
  const trace = createProgramTrace({
    ...programs.taken,
    code: programs.taken.code.map(row => row.address === 0x13 ?
      { address: 0x13, name: "JMP", fields: { imm: 0x40 } } : row),
  });
  const redirect = trace.steps.find(step => step.hazard === "branch-flush");
  assert.equal(redirect.before.FD.name, "JMP");
  assert.equal(redirect.after.pc, 0x14);
  assert.equal(trace.final.pc, 0x15);
});
