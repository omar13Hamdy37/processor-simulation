export const opcodeNames = [
  "NOP", "HLT", "SETC", "NOT", "INC", "OUT", "IN", "MOV", "SWAP", "ADD", "SUB",
  "AND", "IADD", "CMP", "SHR", "SHL", "PUSH", "POP", "LDM", "LDD", "STD",
  "JZ", "JN", "JC", "JMP", "CALL", "RET", "INT", "RTI",
];

const alu = (code, a, b, dest, flags = "") => ({ alu: code, a, b, dest, flags });
const binary = (code, flags) => alu(code, "rs1", "rs2", "rd", flags);

const definitions = {
  NOP: {},
  HLT: { hold: true, halt: true },
  SETC: { flags: "C", flagSource: 1 },
  NOT: alu(3, "rd", null, "rd", "ZN"),
  INC: alu(0, "rd", "one", "rd", "ZNC"),
  OUT: { ...alu(6, "rs1"), out: true },
  IN: alu(7, null, "input", "rd"),
  MOV: alu(6, "rs1", null, "rd"),
  ADD: binary(0, "ZNC"),
  SUB: binary(1, "ZNC"),
  AND: binary(2, "ZN"),
  IADD: { ...alu(0, "rs1", "imm", "rd", "ZNC"), immediate: "signed" },
  CMP: alu(1, "rs1", "rs2", null, "ZNC"),
  SHR: { ...alu(5, "rd", "imm", "rd", "ZNC"), immediate: "shift" },
  SHL: { ...alu(4, "rd", "imm", "rd", "ZNC"), immediate: "shift" },
  PUSH: { ...alu(6, "rs1"), ram: "write", addr: 1, sp: -1 },
  POP: { dest: "rd", ram: "read", addr: 2, sp: 1, ramToReg: true },
  LDM: { ...alu(7, null, "imm", "rd"), immediate: "word" },
  LDD: { ...alu(6, "rs1", null, "rd"), immediate: "offset", ram: "read", addr: 0, ramToReg: true },
  STD: { ...alu(7, "rs1", "rs2"), immediate: "offset", ram: "write", addr: 0 },
  JZ: { branch: "Z", immediate: "target", flags: "Z", flagSource: 2 },
  JN: { branch: "N", immediate: "target", flags: "N", flagSource: 2 },
  JC: { branch: "C", immediate: "target", flags: "C", flagSource: 2 },
  JMP: { jump: true, immediate: "target" },
  CALL: { ...alu(6, "link"), jump: true, immediate: "target", ram: "write", addr: 1, sp: -1 },
  RET: { hold: true, ram: "read", addr: 2, sp: 1, pcLoad: true, ret: true },
  INT: { ...alu(6, "link"), immediate: "index", hold: true, interrupt: true, ram: "write", addr: 1, sp: -1, saveFlags: true },
  RTI: { hold: true, ram: "read", addr: 2, sp: 1, pcLoad: true, rti: true, flags: "ZNC", flagSource: 3 },
};

const phase1 = { ...alu(7, null, "rs1", "rd"), swap1: true };
const phase2 = { ...alu(6, "rd", null, "rs1"), swap2: true };
export const vectorRead = { ram: "read", addr: 3, interrupt: true, pcLoad: true, intVector: true };

export function encodeInstruction(name, { rd = 0, rs1 = 0, rs2 = 0, imm = 0 } = {}) {
  const opcode = opcodeNames.indexOf(name);
  if (opcode < 0) throw new RangeError("Unknown instruction: " + name);
  for (const id of [rd, rs1, rs2]) {
    if (!Number.isInteger(id) || id < 0 || id > 7) throw new RangeError("A register number must be between 0 and 7.");
  }
  if (!Number.isInteger(imm) || imm < -32768 || imm > 65535 || (name === "INT" && imm !== 0 && imm !== 1)) {
    throw new RangeError("Immediate is outside the instruction's range.");
  }
  return ((opcode << 27) | (rd << 24) | (rs1 << 21) | (rs2 << 18) | (imm & 0xffff)) >>> 0;
}

export function decodeInstruction(word, { allowReserved = false } = {}) {
  const opcode = word >>> 27;
  const reserved = opcode >= opcodeNames.length;
  if (reserved && !allowReserved) throw new RangeError("Reserved opcode " + opcode);
  return { name: opcodeNames[opcode] ?? "Reserved", opcode, rd: (word >>> 24) & 7, rs1: (word >>> 21) & 7, rs2: (word >>> 18) & 7, imm: word & 0xffff };
}

export function controlFor(name, secondSwap) {
  return name === "SWAP" ? secondSwap ? phase2 : phase1 : definitions[name];
}

export const isRegister = source => source === "rd" || source === "rs1" || source === "rs2";

export function selections(control) {
  return {
    regA: Number(control.a === "rd"),
    regB: Number(control.b === "rs1"),
    dest: Number(control.dest === "rs1"),
    opA: Number(control.a === "link"),
    srcA: Number(isRegister(control.a)),
    srcB: Number(isRegister(control.b)),
    b: { imm: 1, one: 2, input: 3 }[control.b] ?? 0,
    ext: Number(control.immediate === "signed"),
    branch: { Z: 1, N: 2, C: 3 }[control.branch] ?? 0,
    sp: control.sp === -1 ? 1 : control.sp === 1 ? 2 : 0,
    wb: Number(Boolean(control.ramToReg)),
    write: Number(Boolean(control.dest)),
  };
}

const on = value => Number(Boolean(value));
export function packControl(control) {
  const fields = selections(control);
  const flags = control.flags ?? "";
  return ((1 << 31) | (on(control.swap2) << 30) | (fields.srcB << 29) | (fields.srcA << 28) |
    (fields.ext << 27) | (fields.b << 25) | ((control.alu ?? 0) << 22) |
    (on(control.halt) << 21) | (on(control.saveFlags) << 20) |
    (on(flags.includes("Z")) << 19) | (on(flags.includes("N")) << 18) | (on(flags.includes("C")) << 17) |
    ((control.flagSource ?? 0) << 15) | (fields.branch << 13) |
    (on(control.ram === "write") << 12) | (on(control.ram === "read") << 11) |
    ((control.addr ?? 0) << 9) | (fields.sp << 7) | (on(control.out) << 6) |
    (on(control.swap1) << 5) | (on(control.ret) << 4) | (on(control.rti) << 3) |
    (on(control.interrupt) << 2) | (fields.wb << 1) | fields.write) >>> 0;
}

export function packMemoryControl(control) {
  const fields = selections(control);
  return (on(control.intVector) << 5) | (on(control.rti) << 4) | (on(control.ret) << 3) |
    (on(control.pcLoad) << 2) | (fields.wb << 1) | fields.write;
}

export const signed16 = word => (word << 16) >> 16;
export const hex = (value, digits = 8) => "0x" + (value >>> 0).toString(16).toUpperCase().padStart(digits, "0");
export const bits = (value, digits) => value.toString(2).padStart(digits, "0");

export function calculate(code, a, b) {
  const count = b & 31;
  const shift = code === 4 || code === 5;
  let result, carry;
  switch (code) {
    case 0: result = a + b; carry = Number(result > 0xffffffff); break;
    case 1: result = a - b; carry = Number(a < b); break;
    case 2: result = a & b; break;
    case 3: result = ~a; break;
    case 4: result = a << count; carry = count ? (a >>> (32 - count)) & 1 : undefined; break;
    case 5: result = a >>> count; carry = count ? (a >>> (count - 1)) & 1 : undefined; break;
    case 6: result = a; break;
    case 7: result = b; break;
    default: throw new RangeError("Invalid ALU operation.");
  }
  result >>>= 0;
  return { result, flags: { Z: Number(result === 0), N: result >>> 31, C: carry }, shiftZero: shift && count === 0 };
}

export const aluNames = ["Add", "Subtract", "AND", "Bitwise NOT", "Logical shift left", "Logical shift right", "Pass A", "Pass B"];

