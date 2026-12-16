import {
  aluNames, bits, calculate, controlFor, decodeInstruction, encodeInstruction, hex,
  isRegister, packControl, packMemoryControl, selections, signed16, vectorRead,
} from "#processor-isa";
import { examples } from "#processor-examples";

export { examples };

export const stages = [
  { key: "IF", name: "Fetch", color: "#6bb6ff" },
  { key: "ID", name: "Decode", color: "#54ddd0" },
  { key: "EX1", name: "Execute 1", color: "#85e6aa" },
  { key: "EX2", name: "Execute 2", color: "#d5a3ff" },
  { key: "MEM", name: "Memory", color: "#f0c178" },
  { key: "WB", name: "Write-back", color: "#f0a9a2" },
];

const [IF, ID, EX1, EX2, MEM, WB] = stages;
const normalId = number => "NmHi5bf_lsRqVBC_j_y9-" + number;
const forwardingId = number => "JPLLOwBmRaoEZWfui3SV-" + number;
const wires = (prefix, kind, numbers) => numbers.map(number => ({ id: prefix(number), kind }));
const data = (...numbers) => wires(normalId, "data", numbers);
const control = (...numbers) => wires(normalId, "control", numbers);
const forwarding = (kind, ...numbers) => wires(forwardingId, kind, numbers);
const trunk = (number, x, y) => ({ id: forwardingId(number), kind: "data", endAt: [x, y] });
const phases = (...groups) => groups.flatMap((routes, offset) =>
  routes.map(route => ({ ...route, phase: (route.phase ?? 0) + offset })));
const registerRoutes = (register, routes) => register == null ? routes :
  routes.map(route => ({ ...route, label: reg(register) }));
const registerData = (register, ...numbers) => registerRoutes(register, data(...numbers));
function distinctRoutes(paths) {
  const unique = new Map();
  for (const path of paths) {
    if (!unique.has(path.id) || !path.endAt) unique.set(path.id, path);
  }
  return [...unique.values()];
}

const reportWires = (...ids) => ids.map(id => ({ id: "report:" + id, kind: "report" }));
const reg = number => "R" + number;
const mux = (pin, width) => bits(pin, width) + " · input " + pin;
const znc = flags => [flags.Z, flags.N, flags.C].join(" / ");
const wordAddr = value => value & 0xfff;
const packedWB = ctrl => bits(ctrl, 2);

export const pipelineRegisters = [
  { key: "FD", label: "F/D" },
  { key: "DE1", label: "D/E1" },
  { key: "E1E2", label: "E1/E2" },
  { key: "E2M", label: "E2/M" },
  { key: "MWB", label: "M/WB" },
];

const fieldHex = (value, digits) => value == null ? "—" : hex(value, digits);
const fieldBits = (value, width) => value == null ? "—" : "0b" + bits(value, width);
const registerField = value => value == null ? "—" : reg(value) + " (" + fieldBits(value, 3) + ")";

function pipelineFlags({ flags, shiftZero }) {
  if (flags?.Z === undefined) return "—";
  return [flags.Z, flags.N, flags.C ?? "–", Number(shiftZero)].join("");
}

const pipelineFields = {
  FD: slot => [["instr[31:0]", fieldHex(slot.word)]],
  DE1: slot => [
    ["Ctrl[31:0]", fieldHex(slot.ctrl)],
    ["OpA[31:0]", fieldHex(slot.a)],
    ["OpB[31:0]", fieldHex(slot.b)],
    ["Imm[15:0]", fieldHex(slot.imm, 4)],
    ["SrcA[2:0]", registerField(slot.srcA)],
    ["SrcB[2:0]", registerField(slot.srcB)],
    ["Rdst[2:0]", registerField(slot.rd)],
  ],
  E1E2: slot => [
    ["Ctrl[21:0]", fieldHex(slot.ctrl, 6)],
    ["DataA[31:0]", fieldHex(slot.dataA)],
    ["Result[31:0]", fieldHex(slot.result)],
    ["Imm[15:0]", fieldHex(slot.imm, 4)],
    ["Flags[3:0]", pipelineFlags(slot), "Z, N, C, ShiftZero"],
    ["Rdst[2:0]", registerField(slot.rd)],
  ],
  E2M: slot => [
    ["Ctrl[5:0]", fieldBits(slot.ctrl, 6)],
    ["Result[31:0]", fieldHex(slot.result)],
    ["Rdst[2:0]", registerField(slot.rd)],
  ],
  MWB: slot => [
    ["Ctrl[1:0]", fieldBits(slot.ctrl, 2)],
    ["Result[31:0]", fieldHex(slot.result)],
    ["dout_B[31:0]", fieldHex(slot.ctl?.ram === "read" ? slot.request?.value : null)],
    ["Rdst[2:0]", registerField(slot.rd)],
  ],
};

export function pipelineRegisterFields(key, slot) {
  return [["Valid", slot ? "1" : "0"], ...pipelineFields[key](slot ?? {})];
}

function resultRegister(slot) {
  // Pass A and Pass B preserve the operand through the ALU.
  if (slot.ctl.alu === 6) return slot.srcA;
  if (slot.ctl.alu === 7) return slot.srcB;
  return null;
}

const writeValueRegister = slot => slot.sel.wb ? null : resultRegister(slot);

function event(stage, title, detail, signals, routes = [], cells = []) {
  const timing = [...new Set(routes.map(route => route.phase ?? 0))].sort((a, b) => a - b);
  return {
    ...stage, title, detail, signals, phases: Math.max(1, timing.length),
    routes: routes.map(route => ({ ...route, phase: timing.indexOf(route.phase ?? 0) })),
    cells: cells.map(cell => typeof cell === "number" ? normalId(cell) : cell),
  };
}

function labelEvents(events, start, label) {
  for (let index = start; index < events.length; index++) events[index].instruction = label;
}

export function instructionLabel(slot, fetching = false) {
  const suffix = " @ " + hex(wordAddr(slot.pc), 3);
  if (slot.name === "SWAP" && !fetching) {
    const second = slot.ctl?.swap2 ?? slot.secondSwap;
    const fields = slot.word === undefined ? slot : decodeInstruction(slot.word);
    const destination = slot.ctl ? slot.rd : second ? fields.rs1 : fields.rd;
    const source = slot.ctl ? second ? slot.srcA : slot.srcB : second ? fields.rd : fields.rs1;
    return "SWAP µ" + (second ? "2" : "1") + " · " + reg(destination) + " ← old " + reg(source) + suffix;
  }
  return slot.name + (slot.intSecond ? " · vector read" : "") + suffix;
}

function routePC(input, wire, value) {
  return { signals: [["PCSel", mux(input, 2)], ["PC_Write", "1"], ["Next PC", hex(value)]],
    routes: phases([...data(wire), ...control(333, 330)], data(9)), cells: [4, 7] };
}

function fetch(state, next, events) {
  const start = events.length;
  const address = wordAddr(state.pc);
  const word = state.memory[address];
  next.pc = (state.pc + 1) >>> 0;
  next.FD = { word, pc: state.pc, secondSwap: false, name: decodeInstruction(word, { allowReserved: true }).name };
  const pc = routePC(0, 14, next.pc);
  events.push(
    event(IF, "Present the fetch address", "The low 12 bits of PC tell memory which word to fetch through Port A.",
      [["PC", hex(state.pc)], ["addr_A", hex(address, 3)], ["PortA_Ena", "1"]],
      [...data(20), ...control(337)], [7, 280, 335]),
    event(IF, "Select the sequential PC", "The adder adds one word. The accepted fetch enables the PC update.",
      pc.signals, phases(data(10, 13), pc.routes), [8, ...pc.cells]),
    event(IF, "Latch the instruction in F/D", "On the fetch edge, Port A presents the registered instruction word and F/D becomes valid.",
      [["instr[31:0]", hex(word)], ["F/D valid", "1"], ["PC after edge", hex(next.pc)]], data(23), [28, 3]),
  );
  labelEvents(events, start, instructionLabel(next.FD, true));
}

function decode(state, next, events) {
  const { word, pc, secondSwap } = state.FD;
  const decoded = decodeInstruction(word, { allowReserved: true });
  if (decoded.name === "Reserved") {
    const step = event(ID, "Decode the reserved word as a bubble",
      "The reserved opcode clears the D/E1 valid bit and all side-effect enables. Fetch can continue.",
      [["Opcode", bits(decoded.opcode, 5)], ["D/E1 valid", "0"]],
      phases([...data(26), ...control(340)], data(51), data(60), control(321)), [24, 298, 300]);
    step.slotActions = { DE1: "bubble" };
    events.push(step);
    return;
  }
  const ctl = controlFor(decoded.name, secondSwap);
  const sel = selections(ctl);
  const link = (pc + 1) >>> 0;
  const srcA = sel.srcA ? decoded[ctl.a] : null;
  const srcB = sel.srcB ? decoded[ctl.b] : null;
  // WB is evaluated before ID on the same edge, implementing the register-file bypass.
  const a = ctl.a === "link" ? link : srcA === null ? 0 : next.registers[srcA];
  const b = srcB === null ? 0 : next.registers[srcB];
  const rd = ctl.dest ? decoded[ctl.dest] : null;
  const ctrl = packControl(ctl);
  next.DE1 = { ...decoded, ctl, sel, pc, link, rd, srcA, srcB, a, b, ctrl };

  if (!secondSwap) {
    events.push(event(ID, "Select flush mux input 0", "With flush_FD at 0, input 0 sends the fetched instruction to Decode.",
      [["flush_FD", "0 · input 0"], ["F/D instruction", hex(word)]], [...data(26), ...control(340)], [3, 24]));
  }

  const fields = [["Opcode", bits(decoded.opcode, 5) + " · " + decoded.name]];
  const fieldWires = data(60);
  for (const [field, wire] of [["rs1", 66], ["rs2", 68], ["rd", 67]]) {
    if (![ctl.a, ctl.b, ctl.dest].includes(field)) continue;
    fields.push([{ rd: "Rdst", rs1: "Rsrc1", rs2: "Rsrc2" }[field], reg(decoded[field])]);
    fieldWires.push(...registerData(decoded[field], wire));
  }
  if (ctl.immediate) {
    fields.push(["Imm[15:0]", hex(decoded.imm, 4)]);
    fieldWires.push(...data(70));
  }
  events.push(event(ID, secondSwap ? "Decode SWAP µ2" : "Split the instruction fields",
    secondSwap ? "F/D releases the held instruction after issuing its second micro-op." : "The opcode reaches the control unit. The fields used by this instruction go to their selectors.",
    fields, phases(data(51), fieldWires), [298]));

  const inputSignals = [];
  const selectors = [];
  const readAddresses = [];
  const operand = [];
  const inputCells = [];
  if (sel.srcA) {
    inputSignals.push(["RegASel", mux(sel.regA, 1)], ["ReadAddrA", reg(srcA)], ["ReadDataA", hex(a)], ["OpASel", mux(0, 1)]);
    selectors.push(...registerData(srcA, sel.regA ? 85 : 77), ...control(312, 317));
    readAddresses.push(...registerData(srcA, 100));
    operand.push(...registerData(srcA, 112));
    inputCells.push(41, 44, 31);
  } else if (sel.opA) {
    inputSignals.push(["OpASel", mux(1, 1)], ["Link", hex(link)]);
    selectors.push(...data(32), ...control(317));
    inputCells.push(31);
  }
  if (sel.srcB) {
    inputSignals.push(["RegBSel", mux(sel.regB, 1)], ["ReadAddrB", reg(srcB)], ["ReadDataB", hex(b)]);
    selectors.push(...registerData(srcB, sel.regB ? 80 : 68), ...control(313));
    // The SVG overshoots the ReadAddrB port and turns upward after the pin.
    const [address] = registerData(srcB, 103);
    readAddresses.push({ ...address, endAt: [1916.6, 911.2] });
    inputCells.push(42, 44);
  }
  if (rd !== null) {
    inputSignals.push(["DestSel", mux(sel.dest, 1)], ["Destination", reg(rd)]);
    selectors.push(...registerData(rd, sel.dest ? 83 : 87), ...control(316));
    inputCells.push(43);
  }
  const wb = state.MWB;
  const bypass = ["A", "B"].filter(input => wb?.sel.write && (input === "A" ? srcA : srcB) === wb.rd);
  if (bypass.length) {
    events.push(event(ID, "Bypass WB to the register-file reads",
      "The matching same-edge write supplies Decode's read value before D/E1 latches it.",
      [["WB register", reg(wb.rd)], ["WB data", hex(wb.value)], ["Read ports", bypass.join(" / ")]],
      [...registerData(writeValueRegister(wb), 275), ...registerData(wb.rd, 276),
        ...forwarding("control", 7)], [44, 273, 274]));
  }
  if (inputSignals.length) {
    events.push(event(ID, sel.opA ? "Capture the return address" : "Select register file inputs",
      sel.opA ? "The link is this instruction's address plus one, captured before any redirect." :
        secondSwap ? "Read the original Rd before the first micro-op writes it." :
          "The selectors choose which registers to read and where to write the result.",
      inputSignals, phases(selectors, readAddresses, operand), inputCells));
  }

  if (ctl.jump) {
    next.pc = wordAddr(decoded.imm);
    const pc = routePC(1, 96, next.pc);
    events.push(event(ID, "Redirect from Decode", "ID_Jump selects PC mux input 1. The absolute target is the zero-extended low 12 bits.",
      [["ID_Jump", "1"], ["flush_FD", "1"], ...pc.signals], phases(control(320, 340), pc.routes), pc.cells));
  }
  if (ctl.hold || ctl.swap1) {
    if (ctl.hold) next.fsm = "HOLD";
    if (ctl.swap1) next.FD = { ...state.FD, secondSwap: true };
    const hold = event(ID, ctl.swap1 ? "Hold F/D for SWAP µ2" : "Hold the front end",
      ctl.swap1 ? "Issue Rs1 → Rd first. Hold PC and F/D so the second micro-op can issue on the next cycle." :
        "ID_HoldReq disables acceptance of the next fetch while the instruction proceeds.",
      [[ctl.swap1 ? "Swap1_Stall" : "ID_HoldReq", "1"], ["PortA_Ena", "0"]],
      control(ctl.swap1 ? 319 : 318), [299]);
    if (ctl.swap1) hold.slotActions = { FD: "held" };
    events.push(hold);
  }

  const fieldsToLatch = [["Ctrl[31:0]", hex(ctrl)]];
  const dataWires = [];
  const latchCells = [300];
  if (ctl.a) { dataWires.push(...registerData(srcA, 114)); latchCells.push(45); fieldsToLatch.push(["OpA", hex(a)]); }
  if (sel.srcA) { dataWires.push(...registerData(srcA, 101)); latchCells.push(48); }
  if (sel.srcB) { dataWires.push(...registerData(srcB, 116, 104)); latchCells.push(46, 49); fieldsToLatch.push(["OpB", hex(b)]); }
  if (rd !== null) { dataWires.push(...registerData(rd, 106)); latchCells.push(50); fieldsToLatch.push(["Rdst", reg(rd)]); }
  if (ctl.immediate) latchCells.push(47);
  events.push(event(ID, "Latch inputs in D/E1", "D/E1 stores the decoded controls and inputs for Execute 1.",
    fieldsToLatch, [...dataWires, ...control(321)], latchCells));
}

function forwardOperand(state, slot, register, latched) {
  if (register === null) return { pin: 0, value: latched, source: "D/E1" };
  let skippedPair = false;
  for (const [candidate, pin, source] of [
    [state.E1E2, 1, "EX2"], [state.E2M, 2, "MEM"], [state.MWB, 3, "WB"],
  ]) {
    if (!candidate?.sel.write || candidate.rd !== register) continue;
    if (source === "EX2" && slot.ctl.swap2 && candidate.ctl.swap1 && candidate.pc === slot.pc) {
      skippedPair = true;
      continue;
    }
    if (source === "EX2" && candidate.ctl.ramToReg) {
      throw new Error("An EX2 load reached the forwarding mux before its data was ready.");
    }
    const value = pin === 3 ? candidate.value : candidate.ctl.ramToReg ? candidate.request.value : candidate.result;
    return { pin, value, source, skippedPair };
  }
  return { pin: 0, value: latched, source: "D/E1", skippedPair };
}

function execute1(state, next, events) {
  const slot = state.DE1;
  const { ctl, sel, srcA, srcB } = slot;
  const fwdA = forwardOperand(state, slot, srcA, slot.a);
  const fwdB = forwardOperand(state, slot, srcB, slot.b);
  const a = fwdA.value;
  let b = fwdB.value;
  if (ctl.b === "one") b = 1;
  if (ctl.b === "input") b = state.input;
  if (ctl.b === "imm") b = sel.ext ? signed16(slot.imm) >>> 0 : slot.imm;
  const calc = ctl.alu === undefined ? { result: 0, flags: {}, shiftZero: false } : calculate(ctl.alu, a, b);
  next.E1E2 = { ...slot, ...calc, b, dataA: a, ctrl: slot.ctrl & 0x3fffff };

  if (ctl.a || sel.srcB) {
    const signals = [];
    const paths = [];
    const cells = [];
    if (ctl.a) {
      signals.push(["FwdASel", mux(fwdA.pin, 2)], ["FwdA · " + fwdA.source, hex(a)]);
      const selected = fwdA.pin === 3 ? phases([trunk(55, 2737, 1190)], forwarding("data", 56)) :
        fwdA.pin ? forwarding("data", [0, 33, 47][fwdA.pin]) : data(136);
      paths.push(...registerRoutes(srcA, selected), ...forwarding("control", 90));
      cells.push(130);
    }
    if (sel.srcB) {
      signals.push(["FwdBSel", mux(fwdB.pin, 2)], ["FwdB · " + fwdB.source, hex(b)]);
      const selected = fwdB.pin === 1 ? phases([trunk(33, 2797, 920)], forwarding("data", 35)) :
        fwdB.pin === 2 ? phases([trunk(47, 2767, 940)], forwarding("data", 48)) :
          fwdB.pin === 3 ? forwarding("data", 55) : data(139);
      paths.push(...registerRoutes(srcB, selected), ...forwarding("control", 91));
      cells.push(131);
    }
    const forwarded = fwdA.pin || fwdB.pin;
    const selected = event(EX1, forwarded ? "Forward the newest ready operands" : "Use the latched operands",
      fwdA.skippedPair ? "SWAP µ2 excludes only its paired µ1 write. An older ready writer can still supply the original Rd." :
        forwarded ? "Check EX2, MEM, then WB for a newer value for each operand. The first match replaces the value read in Decode." :
          "Input 0 on each forwarding mux selects the operand saved in D/E1.",
      signals, distinctRoutes(paths), cells);
    selected.forwarding = { A: fwdA, B: fwdB };
    events.push(selected);
  }

  if (ctl.alu !== undefined) {
    const signals = [["ALUOp", bits(ctl.alu, 3) + " · " + aluNames[ctl.alu]]];
    const paths = control(366);
    const cells = [134];
    if (ctl.a) {
      signals.push(["A", hex(a)]);
      paths.push(...phases(registerData(srcA, 148), registerData(srcA, 151)));
    }
    if (ctl.b) {
      signals.push(["ALUSrcBSel", mux(sel.b, 2)], ["B", hex(b)]);
      const selectedInput = registerData(srcB, [157, 175, 177, 179][sel.b]);
      const output = registerData(srcB, 159);
      paths.push(...(ctl.b === "imm" ? phases(control(363), selectedInput, output) :
        phases([...selectedInput, ...control(363)], output)));
      cells.push(132);
    }
    if (ctl.b === "imm") {
      signals.push(["ExtMode", sel.ext ? "1 · sign extend" : "0 · zero extend"]);
      paths.push(...data(173), ...control(361));
      cells.push(170);
    }
    if (ctl.immediate === "shift") signals.push(["B[4:0]", String(b & 31)]);
    events.push(event(EX1, "Run the ALU",
      ctl.b === "input" ? "IN.PORT is sampled in EX1. The B selector routes it to the ALU's Pass B output." :
        "The highlighted inputs supply the values this ALU operation uses.", signals, paths, cells));
  }

  const dataWires = [];
  const cells = [301];
  const signals = [["Ctrl[21:0]", hex(next.E1E2.ctrl, 6)]];
  if (ctl.alu !== undefined) { dataWires.push(...registerData(resultRegister(slot), 165)); cells.push(126); signals.push(["Result", hex(calc.result)]); }
  if (ctl.ram === "write" || ctl.out) { dataWires.push(...registerData(srcA, 152)); cells.push(124); signals.push(["DataA", hex(a)]); }
  if (ctl.flags && ctl.alu !== undefined) {
    dataWires.push(...data(164));
    cells.push(128);
    signals.push(["ALU Z / N / C", znc({ ...calc.flags, C: calc.flags.C ?? "—" })]);
    if (calc.shiftZero) signals.push(["ShiftZero", "1"]);
  }
  if (slot.rd !== null) { dataWires.push(...registerData(slot.rd, 163)); cells.push(129); }
  if (ctl.immediate) { dataWires.push(...data(169)); cells.push(127); }
  events.push(event(EX1, ctl.alu === undefined ? "Carry control through EX1" : "Latch the ALU outputs",
    ctl.alu === undefined ? "The instruction has no EX1 ALU work. Its controls and remaining inputs still move into E1/E2." :
      "The next boundary captures the result, control, and other fields used by EX2.",
    signals, phases(ctl.immediate && ctl.b !== "imm" ? [{ ...data(173)[0], until: normalId(169) }] : [],
      [...dataWires, ...control(359)]), cells));
}

function branch(state, next, events, slot) {
  const flag = slot.ctl.branch;
  const taken = state.flags[flag] === 1;
  const target = wordAddr(slot.imm);
  events.push(event(EX2, "Test the " + flag + " flag",
    "The conditional branch was predicted not taken. EX2 checks the selected CCR flag.",
    [["BrType", bits(slot.sel.branch, 2)], [flag, String(state.flags[flag])], ["Target", hex(target, 3)], ["Taken", String(Number(taken))]],
    phases([...data(203, 231), ...control(386)], data(207)), [188, 189]));
  if (taken) {
    next.pc = target;
    const pc = routePC(2, 249, target);
    events.push(event(EX2, "Redirect to the branch target",
      "The taken decision redirects PC through input 2 and invalidates younger slots.",
      [["E2_BrTaken", "1"], ["flush_FD", "1"], ...pc.signals],
      phases([...control(403, 340), ...forwarding("control", 116, 120)], pc.routes), pc.cells));
  }
  return taken;
}

function commitFlags(state, next, events, slot, taken) {
  const { ctl } = slot;
  if (!ctl.flags || (ctl.branch && !taken)) return;
  const source = ctl.flagSource ?? 0;
  const mask = slot.shiftZero ? ctl.flags.replace("C", "") : ctl.flags;
  const value = [slot.flags, { C: 1 }, { [ctl.branch]: 0 }, state.shadow][source];
  const updated = { ...state.flags };
  for (const flag of mask) updated[flag] = value[flag];
  next.flags = updated;
  const description = [
    slot.shiftZero ? "A zero shift preserves C. The Z and N enables remain active." : "Only the enabled flags are written at the EX2 edge.",
    "SETC selects the constant one and writes C.",
    "Only the flag tested by the taken branch is cleared.",
    "RTI restores Z, N and C from Shadow CCR at the EX2 edge.",
  ][source];
  const enables = ["Z", "N", "C"].map(flag => Number(mask.includes(flag))).join(" / ");
  events.push(event(EX2, "Select and commit flags", description,
    [["FlagSrcSel", mux(source, 2)], ["Z_WE / N_WE / C_WE", enables], ["CCR after edge", znc(updated)]],
    phases([...data([226, 243, 244, 233][source]), ...control(388, 394),
      ...(ctl.branch ? forwarding("control", 17) : [])], data(229)), source === 3 ? [191, 190, 189] : [190, 189]));
}

function accessMemory(state, next, events, slot) {
  const { ctl, sel, imm, result, dataA } = slot;
  if (!ctl.ram) return undefined;
  const address = wordAddr([result + (imm & 0xfff), state.sp, state.sp + 1, 2 + (imm & 1)][ctl.addr]);
  const write = ctl.ram === "write";
  const value = write ? dataA : state.memory[address];
  const addressPaths = [
    phases([...registerData(resultRegister(slot), 197), ...data(203), ...control(376)], data(201, 206), data(213), data(222)),
    phases([...data(215), ...control(376)], data(222)),
    phases([...data(216), ...control(376)], data(222)),
    phases([...data(211), ...control(372, 376)], data(219), data(222)),
  ][ctl.addr];
  const addressCells = [[184], [185], [185], [208]][ctl.addr];
  const signals = [["MemAddrSel", mux(ctl.addr, 2)], ["addr_B", hex(address, 3)]];
  if (ctl.addr === 0) signals.push(["Result[11:0] / imm[11:0]", hex(wordAddr(result), 3) + " / " + hex(wordAddr(imm), 3)]);
  if (ctl.addr === 3) signals.push(["VecSel", "10 · software INT"], ["Index", String(imm & 1)]);
  events.push(event(EX2, "Select the Port B address",
    ["EX2 adds the low 12 bits of the base and offset, then discards carry.",
      "The address mux selects the current stack pointer.",
      "The address mux selects SP + 1 to read the top stack word.",
      "Software INT vector index selects RAM word 2 + index."][ctl.addr],
    signals, addressPaths, [...addressCells, 186, 221]));

  if (ctl.sp) next.sp = (state.sp + ctl.sp) >>> 0;
  next.lastMemory = { address, action: ctl.ram, value };
  if (write) {
    next.memory = state.memory.slice();
    next.memory[address] = value;
  }
  const operationSignals = [["MemRead / MemWrite", write ? "0 / 1" : "1 / 0"], ["addr_B", hex(address, 3)]];
  if (write) operationSignals.push(["din_B", hex(value)]);
  if (ctl.sp) operationSignals.push(["SP_Op", bits(sel.sp, 2)], ["SP after edge", hex(next.sp)]);
  events.push(event(EX2, write ? "Write the RAM word" : "Request a synchronous RAM read",
    write ? "Port B writes DataA at the EX2 clock edge." : "Port B samples the address at the EX2 clock edge. The registered word is available in MEM.",
    operationSignals, phases([...control(write ? 381 : 380, ...(ctl.sp ? [374] : [])), ...(write ? registerData(slot.srcA, 193) : [])],
      write ? registerData(slot.srcA, 196) : []),
    [write ? 379 : 378, ...(ctl.sp ? [185] : [])]));
  return { address, value };
}

function execute2(state, next, events) {
  const original = state.E1E2;
  const firstINT = original.ctl.interrupt && !original.intSecond;
  const slot = original.intSecond ? { ...original, ctl: vectorRead, sel: selections(vectorRead) } : original;
  const { ctl, sel, rd, result, dataA } = slot;
  const request = accessMemory(state, next, events, slot);

  if (ctl.out) {
    next.output = dataA;
    events.push(event(EX2, "Commit the output port", "OutWE captures DataA in OUT.PORT at the EX2 edge.",
      [["OutWE", "1"], ["OUT.PORT after edge", hex(dataA)]],
      phases([...registerData(slot.srcA, 193), ...control(370)], registerData(slot.srcA, 195), registerData(slot.srcA, 225)), [187, 224]));
  }
  if (ctl.halt) {
    next.fsm = "HALTED";
    events.push(event(EX2, "Enter the halted state", "The front end remains stopped once HLT reaches EX2. The pipeline can finish older work.",
      [["IsHLT", "1"], ["PortA_Ena", "0"], ["Front end after edge", "HALTED"]], control(407), [299]));
  }
  const taken = ctl.branch ? branch(state, next, events, slot) : false;
  commitFlags(state, next, events, slot, taken);

  if (firstINT) {
    next.shadow = { ...state.flags };
    next.E1E2 = { ...original, intSecond: true };
    const hold = event(EX2, "Save flags and hold INT", "The first EX2 edge pushes the return address and snapshots CCR. Hold E1/E2 for the vector read and leave E2/M empty.",
      [["SaveFlags", "1"], ["Shadow CCR after edge", znc(next.shadow)], ["E2/M valid", "0"]],
      [...data(232), ...control(390)], [189, 191, 125]);
    hold.slotActions = { E1E2: "held", E2M: "bubble" };
    events.push(hold);
    return false;
  }

  const ctrl = packMemoryControl(ctl);
  next.E2M = { ...slot, ctrl, request };
  const kept = [];
  let resultPath = [];
  const cells = [302];
  const signals = [["Ctrl[5:0]", bits(ctrl, 6)]];
  if (sel.write) {
    kept.push(...registerData(rd, 252));
    cells.push(183);
    signals.push(["Rdst", reg(rd)]);
  }
  if (sel.write && !sel.wb) {
    kept.push(...registerData(resultRegister(slot), 197));
    resultPath = registerData(resultRegister(slot), 199);
    cells.push(182);
    signals.push(["Result", hex(result)]);
  }
  if (ctl.pcLoad) signals.push(["MEM_PC_Load", "1"]);
  events.push(event(EX2, "Advance to E2/M", "E2/M stores the fields Memory needs. Any Execute 2 changes commit at this clock edge.",
    signals, phases([...kept, ...control(368)], resultPath), cells));
  return taken;
}

function memoryStage(state, next, events) {
  const slot = state.E2M;
  const { ctl, sel, rd, result, request } = slot;
  const ctrl = slot.ctrl & 3;
  const value = sel.wb ? request.value : result;
  next.MWB = { ...slot, value, ctrl };
  if (ctl.pcLoad) {
    next.pc = request.value;
    next.fsm = "RUN";
    const pc = routePC(3, 266, next.pc);
    events.push(event(MEM, "Load PC from the RAM response", "A valid Port B response requests a redirect. The PC mux selects dout_B on input 3.",
      [["dout_B", hex(request.value)], ["MEM_PC_Load", "1"], ["flush_FD", "1"], ...pc.signals],
      phases([{ ...forwarding("control", 2)[0], until: forwardingId(9) }],
        [...forwarding("control", 9), ...control(340)], pc.routes), [262, ...pc.cells]));
  } else if (sel.write) {
    // A shared bus reaches its tap once. Both destinations then see the same word.
    const buses = [...forwarding("control", 2), ...(sel.wb ? data(263) : [])];
    const tap = bus => forwardingId(bus.kind === "control" ? 45 : 41);
    events.push(event(MEM, "Bring the write-back signals to the junctions",
      sel.wb ? "The registered Port B word and WB_Sel reach their taps before the paths split." :
        "The E2/M control bus carries WB_Sel to its tap. The ALU result has separate outputs.",
      [["WB_Sel", mux(sel.wb, 1)], [sel.wb ? "dout_B" : "Result", hex(value)]],
      buses.map(bus => ({ ...bus, until: tap(bus) })), [302]));

    events.push(event(MEM, "Latch the write-back inputs",
      "M/WB receives the write-back inputs while the MEM mux selects " + (sel.wb ? "dout_B" : "Result") +
        ". Only a dependent EX1 operand uses this forwarding value.",
      [["MEM forwarding", hex(value)], ["WB_Sel", mux(sel.wb, 1)],
        [sel.wb ? "dout_B" : "Result", hex(value)], ["Rdst", reg(rd)], ["Ctrl[1:0]", packedWB(ctrl)]],
      [...buses.map(bus => ({ ...bus, from: tap(bus) })), ...forwarding("control", 45),
        ...registerRoutes(writeValueRegister(slot), forwarding("data", sel.wb ? 41 : 38)),
        ...(sel.wb ? [] : registerData(writeValueRegister(slot), 259)), ...registerData(rd, 271)],
      [forwardingId(29), sel.wb ? 297 : 296, 256, 303]));
  } else {
    events.push(event(MEM, "Advance with register write disabled",
      ctl.ram === "write" ? "The memory write already committed in EX2. No register data is selected." :
        "This operation has no Port B read or general-purpose register result.",
      [["Ctrl[1:0]", packedWB(ctrl)], ["RegWrite", "0"]], forwarding("control", 2), [303]));
  }
}

function writeBack(state, next, events) {
  const slot = state.MWB;
  const { sel, rd, value } = slot;
  if (!sel.write) {
    events.push(event(WB, "Retire without a register write",
      "RegWrite is low. There is no general-purpose register write at this edge.",
      [["RegWrite", "0"]], forwarding("control", 7), [303]));
    return;
  }
  next.registers = state.registers.slice();
  next.registers[rd] = value;
  events.push(
    event(WB, "Select write-back mux input " + sel.wb,
      sel.wb ? "The WB mux selects the registered RAM response." : "The WB mux selects the value from M/WB.Result.",
      [["WB_Sel", mux(sel.wb, 1)], ["WB_Data", hex(value)]],
      [...registerData(writeValueRegister(slot), sel.wb ? 286 : 285), ...forwarding("control", 4)], [sel.wb ? 297 : 296, 281]),
    event(WB, "Write the result to the register file",
      "With RegWrite enabled, the register at WriteAddr takes the value on WriteData at the clock edge.",
      [["RegWrite", "1"], ["WriteAddr", reg(rd)], ["WriteData", hex(value)]],
      [...registerData(writeValueRegister(slot), 275), ...registerData(rd, 276), ...forwarding("control", 7)], [273, 274, 44]),
  );
}

const passes = [["MWB", writeBack], ["E2M", memoryStage], ["E1E2", execute2], ["DE1", execute1], ["FD", decode]];

// EX2 taps in physical order along each control bus. Feed the furthest
// active tap once, then continue the upper bus to E2/M at the latch step.
const ex2Buses = [
  [368, [372, 370, 376, 374]],
  [384, [380, 381, 407, 388, 386, 390, 394]],
];
function sequenceEx2Controls(events, start) {
  const routes = events.slice(start).flatMap(step => step.routes);
  const active = new Set(routes.map(r => r.id));
  const inputs = [];
  for (const [bus, taps] of ex2Buses) {
    const last = taps.findLast(n => active.has(normalId(n)));
    if (!last) continue;
    const until = normalId(last);
    inputs.push({ ...control(bus)[0], until });
    const continuation = routes.find(r => r.id === normalId(bus));
    if (continuation) continuation.from = until;
  }
  if (!inputs.length) return;
  const first = events[start];
  first.routes = phases(inputs, first.routes);
  first.phases++;
}

function runStage(state, next, events, boundary, advance) {
  const start = events.length;
  const result = advance(state, next, events);
  if (advance === execute2) sequenceEx2Controls(events, start);
  labelEvents(events, start, instructionLabel(state[boundary]));
  return result;
}

function runExample(name, example) {
  const { assembly, fields, seed } = example;
  const instruction = encodeInstruction(name, fields);
  const pc = (seed.pc ?? 0x10) >>> 0;
  const memory = new Uint32Array(4096);
  for (const [address, value] of Object.entries(seed.memory ?? {})) memory[wordAddr(Number(address))] = value;
  memory[wordAddr(pc)] = instruction;
  const registers = [0, 5, 7, 0, 0, 0, 0, 0];
  for (const [index, value] of Object.entries(seed.registers ?? {})) registers[index] = value >>> 0;
  const slots = { FD: null, DE1: null, E1E2: null, E2M: null, MWB: null };
  let state = {
    ...slots, memory, pc, registers, sp: seed.sp ?? 0xfff, fsm: "RUN", input: seed.input ?? 0, output: 0,
    flags: { Z: 1, N: 0, C: 1, ...seed.flags }, shadow: { Z: 0, N: 0, C: 0, ...seed.shadow }, lastMemory: null,
  };
  const steps = [];
  let cycle = 0;
  do {
    cycle++;
    const next = { ...state, ...slots };
    const events = [];
    if (cycle === 1) fetch(state, next, events);
    else {
      for (const [boundary, advance] of passes) {
        if (state[boundary]) runStage(state, next, events, boundary, advance);
      }
    }
    for (const [index, item] of events.entries()) {
      const clockEdge = index === events.length - 1;
      steps.push({ ...item, cycle, clockEdge, before: state, after: clockEdge ? next : state });
    }
    state = next;
  } while (passes.some(([key]) => state[key]));

  const activeRegisters = [...new Set([fields.rs1, fields.rs2, fields.rd].filter(value => value !== undefined))].sort();
  return { name: assembly, opcode: name, instruction, steps, cycles: cycle, final: state, activeRegisters,
    usesStack: Boolean(controlFor(name)?.sp), usesInput: name === "IN", usesOutput: name === "OUT",
    showsShadow: name === "INT" || name === "RTI" };
}

export function createTrace(name, variant = 0) {
  const selected = examples[name]?.[variant];
  if (!selected) throw new RangeError("Unknown instruction example: " + name);
  return runExample(name, selected);
}

export const encodeAdd = (rd, rs1, rs2) => encodeInstruction("ADD", { rd, rs1, rs2 });
export const add32 = (a, b) => {
  const { result, flags } = calculate(0, a >>> 0, b >>> 0);
  return { result, flags };
};

export function createAddTrace({ pc = 0x10, rd = 3, rs1 = 1, rs2 = 2, registers = [0, 5, 7, 0, 0, 0, 0, 0] } = {}) {
  if (registers.length !== 8) throw new Error("The register file requires eight values.");
  return runExample("ADD", { assembly: "ADD " + [rd, rs1, rs2].map(reg).join(", "), fields: { rd, rs1, rs2 },
    seed: { pc, registers } });
}



function loadUse(state) {
  const producer = state.DE1;
  if (!state.FD || state.FD.name === "Reserved" || !producer?.ctl.ramToReg) return [];
  const consumer = decodeInstruction(state.FD.word);
  const ctl = controlFor(consumer.name, state.FD.secondSwap);
  return [["A", ctl.a], ["B", ctl.b]].flatMap(([port, source]) =>
    isRegister(source) && consumer[source] === producer.rd ? [port] : []);
}

function stallLoadUse(state, next, events, ports) {
  next.FD = state.FD;
  const step = event(ID, "Stall for the load result", "The load continues. Hold PC and F/D for one cycle and leave the next Execute 1 slot empty.",
    [["L4_Stall", "1"], ["Load destination", reg(state.DE1.rd)], ["Dependent sources", ports.join(" / ")],
      ["PC held", hex(state.pc)], ["D/E1 valid", "0"]],
    [...forwarding("control", 101, 103, 105, 113, 116, ...(ports.includes("A") ? [95] : []), ...(ports.includes("B") ? [97] : []))],
    [2, 40, 299, forwardingId(30)]);
  step.slotActions = { FD: "held", DE1: "bubble" };
  step.hazard = "load-use";
  step.instruction = instructionLabel(state.FD);
  events.push(step);
}

function flushYounger(state, events, fromMEM) {
  const stage = fromMEM ? MEM : EX2;
  const slots = { FD: state.FD, DE1: state.DE1, ...(fromMEM ? { E1E2: state.E1E2 } : {}) };
  const names = { FD: "F/D", DE1: "D/E1", E1E2: "E1/E2" };
  const valid = Object.entries(slots).filter(([, slot]) => slot);
  const step = event(stage, "Flush the younger pipeline work",
    fromMEM ? "The older RAM redirect wins and gates younger EX2 side effects." :
      "The taken EX2 redirect clears unfinished younger instructions and suppresses this edge's fetch.",
    [...valid.map(([boundary, slot]) => [names[boundary], slot.name + " @ " + hex(wordAddr(slot.pc), 3)]),
      ["Port A acceptance", "suppressed"]],
    [...control(340), ...forwarding("control", 116, 120), ...(fromMEM && state.E1E2 ? reportWires("redirect-kill") : [])],
    [2, 40, 125]);
  step.slotActions = Object.fromEntries(valid.map(([key]) => [key, "flushed"]));
  step.hazard = fromMEM ? "mem-redirect" : "branch-flush";
  step.instruction = instructionLabel(fromMEM ? state.E2M : state.E1E2);
  events.push(step);
}

function replayFetch(state, next, events) {
  const address = wordAddr(state.pc);
  const step = event(IF, "Replay the same-address fetch",
    "Port B wins the write. Hold PC for a retry. An already accepted F/D instruction may issue once.",
    [["addr_A", hex(address, 3)], ["addr_B", hex(next.lastMemory.address, 3)], ["WE_B", "1"],
      ["Port A acceptance", "0"], ["PC held", hex(state.pc)]],
    reportWires("collision-a", "collision-b", "collision-we", "collision-hold"), [280, 221, 379, 299]);
  step.hazard = "fetch-replay";
  step.instruction = "Fetch retry @ " + hex(address, 3);
  events.push(step);
}

function vectorRequest(state, next, events, resetting) {
  const address = resetting ? 0 : 1;
  const word = state.memory[address];
  next.systemWord = word;
  next.lastMemory = { address, action: "read", value: word };
  next.fsm = resetting ? "RST_LD" : "INTR_LD";
  events.push(event(EX2, resetting ? "Read the reset vector" : "Read the hardware IRQ vector",
    resetting ? "The reset sequence selects unified RAM word 0 through Port B." :
      "After the interrupt push, the FSM issues a separate Port B read of RAM word 1.",
    [["FSM_EX2_Ovr", "1"], ["VecSel", bits(address, 2)], ["MemAddrSel", mux(3, 2)],
      ["addr_B", hex(address, 3)], ["RE_B", "1"]],
    phases(reportWires("ex2-override"), control(372, 376), data(219), data(222), control(380)), [208, 186, 221, 378, 299]));
}

function systemCycle(state, next, events) {
  if (state.fsm === "RST_RD") {
    next.registers = new Array(8).fill(0);
    next.flags = { Z: 0, N: 0, C: 0 };
    next.shadow = { ...next.flags };
    next.sp = 0xfff;
    next.output = 0;
    next.irqPending = false;
    events.push(event(IF, "Clear the processor for reset",
      "Reset invalidates the pipeline, clears register and flag state, and sets SP to 0x00000FFF. Unified RAM is retained.",
      [["RESET.IN", "1"], ["SP after edge", hex(next.sp)], ["Valid slots after edge", "0"]],
      phases([...forwarding("control", 24), ...control(342)], control(343, 344, 345, 346)), [299, 2, 40, 125, 181, 254]));
    vectorRequest(state, next, events, true);
  } else if (state.fsm === "INTR_PUSH") {
    const address = wordAddr(state.sp);
    next.sp = (state.sp - 1) >>> 0;
    next.shadow = { ...state.flags };
    next.memory = state.memory.slice();
    next.memory[address] = state.pc;
    next.lastMemory = { address, action: "write", value: state.pc };
    next.fsm = "INTR_VEC";
    events.push(event(EX2, "Push the drained resume PC",
      "All valid slots have finished. Select the live PC for Port B, decrement SP, and save CCR on this edge.",
      [["Resume PC / din_B", hex(state.pc)], ["addr_B", hex(address, 3)], ["WE_B", "1"],
        ["SP after edge", hex(next.sp)], ["Shadow CCR after edge", znc(next.shadow)]],
      phases(reportWires("ex2-override"), [...data(215, 232), ...reportWires("irq-pc-write"), ...control(374, 376, 390)],
        data(222), control(381)),
      [7, 185, 189, 191, 192, 221, 379, 299]));
  } else if (state.fsm === "INTR_VEC") {
    vectorRequest(state, next, events, false);
  } else {
    const resetting = state.fsm === "RST_LD";
    next.pc = state.systemWord;
    next.fsm = "RUN";
    next.systemWord = null;
    next.irqPending = false;
    const pc = routePC(3, 266, next.pc);
    events.push(event(MEM, resetting ? "Load the reset PC" : "Enter the IRQ handler",
      "The registered vector word becomes PC through input 3. Fetch resumes at this address on the next cycle.",
      [["dout_B", hex(next.pc)], ["Front end after edge", "RUN"], ...pc.signals],
      phases([{ ...forwarding("control", 2)[0], until: forwardingId(9) }], forwarding("control", 9), pc.routes), [262, 299, ...pc.cells]));
  }
}

const specialStates = new Set(["RST_RD", "RST_LD", "INTR_PUSH", "INTR_VEC", "INTR_LD"]);
const emptySlots = { FD: null, DE1: null, E1E2: null, E2M: null, MWB: null };
const empty = state => Object.keys(emptySlots).every(key => !state[key]);

function programClock(state, next, events, irqPulse, stopAt) {
  if (specialStates.has(state.fsm)) {
    systemCycle(state, next, events);
    labelEvents(events, 0, state.fsm.startsWith("RST") ? "Reset" : "Hardware IRQ");
    return;
  }

  if (irqPulse && state.fsm !== "HALTED") {
    next.irqPending = true;
    events.push(event(IF, "Latch the hardware IRQ pulse", "Stop issuing new fetches and let already accepted instructions drain.",
      [["INTR.IN", "1"], ["INTR_Pending after edge", "1"], ["Port A acceptance", "0"]],
      forwarding("control", 25), [299]));
    labelEvents(events, events.length - 1, "Hardware IRQ");
  }

  if (state.MWB) runStage(state, next, events, "MWB", writeBack);
  if (state.E2M) runStage(state, next, events, "E2M", memoryStage);
  const memRedirect = Boolean(state.E2M?.ctl.pcLoad);
  if (memRedirect) {
    flushYounger(state, events, true);
  } else {
    const taken = state.E1E2 && runStage(state, next, events, "E1E2", execute2);
    if (taken) {
      // The taken branch invalidates the younger instruction that requested HOLD.
      if (state.fsm === "HOLD") next.fsm = "RUN";
      flushYounger(state, events, false);
    } else if (next.E1E2?.intSecond) {
      next.FD = state.FD;
      next.DE1 = state.DE1;
    } else {
      if (state.DE1) runStage(state, next, events, "DE1", execute1);
      const canDecode = state.fsm !== "HALTED" && state.fsm !== "HOLD";
      const ports = canDecode ? loadUse(state) : [];
      if (ports.length) stallLoadUse(state, next, events, ports);
      else if (canDecode && state.FD) runStage(state, next, events, "FD", decode);
      const idRedirect = Boolean(next.DE1?.ctl.jump);
      if (next.fsm === "RUN" && !next.irqPending && !next.FD && !idRedirect && state.pc !== stopAt) {
        const collision = next.memory !== state.memory && next.lastMemory.address === wordAddr(state.pc);
        if (collision) replayFetch(state, next, events);
        else fetch(state, next, events);
      }
    }
  }

  if (next.irqPending && (next.fsm === "RUN" || next.fsm === "INTR_DRAIN")) {
    next.fsm = empty(next) ? "INTR_PUSH" : "INTR_DRAIN";
    if (next.fsm === "INTR_PUSH") {
      events.push(event(IF, "Complete the interrupt drain",
        "No valid slots remain. Preserve the resolved next PC for the interrupt push on the following clock.",
        [["Valid slots after edge", "0"], ["Resume PC", hex(next.pc)]], reportWires("pipeline-empty"), [299]));
      labelEvents(events, events.length - 1, "Hardware IRQ");
    }
  }
}

export function advanceProgramClock(state, irqPulse = false, stopAt) {
  const next = { ...state, ...emptySlots };
  const events = [];
  programClock(state, next, events, irqPulse, stopAt);
  return { next, events };
}

export function createProgramTrace(program) {
  const seed = program.seed ?? {};
  const pc = (seed.pc ?? 0x10) >>> 0;
  const memory = new Uint32Array(4096);
  const registers = [0, 5, 7, 0, 0, 0, 0, 0];
  for (const [address, value] of Object.entries(seed.memory ?? {})) memory[wordAddr(Number(address))] = value;
  for (const [register, value] of Object.entries(seed.registers ?? {})) registers[register] = value >>> 0;
  for (const { address, name, fields } of program.code) memory[wordAddr(address)] = encodeInstruction(name, fields);
  let state = {
    ...emptySlots, memory, pc, registers, sp: (seed.sp ?? 0xfff) >>> 0, fsm: program.reset ? "RST_RD" : "RUN",
    input: seed.input ?? 0, output: 0, irqPending: false, systemWord: null, lastMemory: null,
    flags: { Z: 1, N: 0, C: 1, ...seed.flags }, shadow: { Z: 0, N: 0, C: 0, ...seed.shadow },
  };
  const steps = [];
  let cycle = 0;
  const finished = () => empty(state) && (state.fsm === "HALTED" ||
    (state.fsm === "RUN" && !state.irqPending && state.pc === program.stopAt));
  while (!finished()) {
    if (++cycle > 128) throw new Error("Program did not finish within 128 cycles.");
    const { next, events } = advanceProgramClock(state, cycle === program.irqCycle, program.stopAt);
    if (!events.length) throw new Error("The pipeline could not advance in cycle " + cycle + ".");
    for (const [index, item] of events.entries()) {
      const clockEdge = index === events.length - 1;
      steps.push({ ...item, cycle, clockEdge, before: state, after: clockEdge ? next : state });
    }
    state = next;
  }
  return {
    name: program.name, code: program.code, replacement: program.replacement, program: true, opcode: "Program",
    steps, cycles: cycle, final: state, activeRegisters: Array.from(registers.keys()),
    usesStack: true, usesInput: program.code.some(row => row.name === "IN"), usesOutput: true,
    showsShadow: Boolean(program.irqCycle || program.code.some(row => row.name === "INT" || row.name === "RTI")),
  };
}

