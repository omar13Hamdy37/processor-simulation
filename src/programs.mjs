import { images } from "#processor-images";
import { encodeInstruction } from "#processor-isa";

const register = number => "R" + number;
const hex = (value, digits) => "0x" + value.toString(16).toUpperCase().padStart(digits, "0");
function row(address, name, fields = {}) {
  const { rd, rs1, rs2, imm } = fields;
  let operands;
  if (name === "LDD" || name === "STD") {
    const registers = name === "LDD" ? [rd, rs1] : [rs1, rs2];
    operands = [register(registers[0]), (imm ?? 0) + "(" + register(registers[1]) + ")"];
  } else {
    operands = [rd, rs1, rs2].filter(value => value !== undefined).map(register);
    if (imm !== undefined) operands.push(name === "INT" ? String(imm) : hex(imm, name === "LDM" ? 4 : 3));
  }
  return { address, name, fields, assembly: [name, operands.join(", ")].filter(Boolean).join(" ") };
}
const stop = address => row(address, "HLT");
const branch = [
  row(0x10, "CMP", { rs1: 1, rs2: 2 }),
  row(0x11, "JZ", { imm: 0x14 }),
  row(0x12, "OUT", { rs1: 2 }),
  row(0x13, "STD", { rs1: 2, rs2: 3 }),
  stop(0x14),
];
const loadUse = name => [
  row(0x10, name, { rd: 1, ...(name === "LDD" ? { rs1: 4 } : {}) }),
  row(0x11, "ADD", { rd: 3, rs1: 1, rs2: 2 }),
];
const replayWord = row(0x13, "LDM", { rd: 5, imm: 0x42 });

export const programs = {
  forwarding: {
    name: "ALU forwarding and WB → ID bypass",
    code: [
      row(0x10, "LDM", { rd: 3, imm: 2 }),
      row(0x11, "LDM", { rd: 3, imm: 8 }),
      row(0x12, "ADD", { rd: 4, rs1: 3, rs2: 1 }),
      row(0x13, "ADD", { rd: 5, rs1: 4, rs2: 3 }),
      row(0x14, "ADD", { rd: 6, rs1: 1, rs2: 3 }),
      row(0x15, "ADD", { rd: 7, rs1: 3, rs2: 2 }),
    ],
    stopAt: 0x16,
  },
  ldd: {
    name: "LDD load-use stall",
    code: loadUse("LDD"),
    stopAt: 0x12,
    seed: { registers: { 4: 0x21 }, memory: { 0x21: 0x25 } },
  },
  pop: {
    name: "POP load-use stall",
    code: loadUse("POP"),
    stopAt: 0x12,
    seed: { sp: 0xffe, memory: { 0xfff: 0x2a } },
  },
  taken: {
    name: "Taken branch and flush",
    code: branch,
    seed: { registers: { 1: 7, 3: 0x21 } },
  },
  fall: {
    name: "Branch fall-through",
    code: branch,
    seed: { registers: { 3: 0x21 } },
  },
  collision: {
    name: "Same-address fetch/store replay",
    code: [
      row(0x10, "STD", { rs1: 1, rs2: 2 }),
      row(0x11, "NOP"), row(0x12, "INC", { rd: 6 }),
      row(0x13, "LDM", { rd: 5, imm: 0x99 }),
    ],
    stopAt: 0x14,
    replacement: replayWord,
    seed: { registers: { 1: encodeInstruction(replayWord.name, replayWord.fields), 2: replayWord.address } },
  },
  swap: {
    name: "Split SWAP with a dependent ADD",
    code: [
      row(0x10, "LDM", { rd: 1, imm: 9 }),
      row(0x11, "SWAP", { rd: 1, rs1: 2 }),
      row(0x12, "ADD", { rd: 4, rs1: 2, rs2: 1 }),
    ],
    stopAt: 0x13,
  },
  call: {
    name: "CALL and RET",
    code: [
      row(0x10, "CALL", { imm: 0x20 }),
      row(0x11, "ADD", { rd: 5, rs1: 4, rs2: 1 }),
      row(0x20, "LDM", { rd: 4, imm: 0x2a }), row(0x21, "RET"),
    ],
    stopAt: 0x12,
  },
  interrupt: {
    name: "Software INT and RTI",
    code: [
      row(0x10, "INT", { imm: 0 }),
      row(0x11, "LDM", { rd: 5, imm: 0x42 }),
      row(0x30, "SETC"), row(0x31, "RTI"),
    ],
    stopAt: 0x12,
    seed: { flags: { C: 0 }, memory: { 2: 0x30 } },
  },
  irq: {
    name: "Reset, hardware IRQ and RTI",
    code: [
      ...branch,
      row(0x30, "INC", { rd: 6 }), row(0x31, "RTI"),
    ],
    reset: true,
    irqCycle: 3,
    seed: { registers: { 7: 0xab }, memory: { 0: 0x10, 1: 0x30 } },
  },
  ...images,
};
