import { opcodeNames } from "#processor-isa";

const sample = (assembly, fields = {}, seed = {}) => ({ assembly, fields, seed });
const branch = flag => [
  { ...sample("J" + flag + " 0x024", { imm: 0x024 }, { flags: { ...(flag === "N" ? { Z: 0 } : {}), [flag]: 1 } }), label: "Taken" },
  { ...sample("J" + flag + " 0x024", { imm: 0x024 }, { flags: { [flag]: 0 } }), label: "Fall-through" },
];

const samples = {
  NOP: [sample("NOP")],
  HLT: [sample("HLT")],
  SETC: [sample("SETC", {}, { flags: { C: 0 } })],
  NOT: [sample("NOT R1", { rd: 1 })],
  INC: [sample("INC R1", { rd: 1 }, { registers: { 1: 0xffffffff } })],
  OUT: [sample("OUT R1", { rs1: 1 }, { registers: { 1: 0x53 } })],
  IN: [sample("IN R3", { rd: 3 }, { input: 0x2a })],
  MOV: [sample("MOV R3, R1", { rd: 3, rs1: 1 })],
  SWAP: [sample("SWAP R1, R2", { rd: 1, rs1: 2 })],
  ADD: [sample("ADD R3, R1, R2", { rd: 3, rs1: 1, rs2: 2 })],
  SUB: [sample("SUB R3, R1, R2", { rd: 3, rs1: 1, rs2: 2 })],
  AND: [sample("AND R3, R1, R2", { rd: 3, rs1: 1, rs2: 2 })],
  IADD: [sample("IADD R3, R1, -2", { rd: 3, rs1: 1, imm: -2 })],
  CMP: [sample("CMP R1, R2", { rs1: 1, rs2: 2 })],
  SHR: [
    { ...sample("SHR R1, 1", { rd: 1, imm: 1 }), label: "Shift by 1" },
    { ...sample("SHR R1, 0", { rd: 1 }), label: "Shift by 0" },
  ],
  SHL: [
    { ...sample("SHL R1, 1", { rd: 1, imm: 1 }, { registers: { 1: 0x80000005 } }), label: "Shift by 1" },
    { ...sample("SHL R1, 0", { rd: 1 }, { registers: { 1: 0x80000005 } }), label: "Shift by 0" },
  ],
  PUSH: [sample("PUSH R1", { rs1: 1 })],
  POP: [sample("POP R3", { rd: 3 }, { sp: 0xffe, memory: { 0xfff: 0xa5 } })],
  LDM: [sample("LDM R3, 0xFF80", { rd: 3, imm: 0xff80 })],
  LDD: [sample("LDD R3, -2(R1)", { rd: 3, rs1: 1, imm: -2 }, { registers: { 1: 0x202 }, memory: { 0x200: 0x4d } })],
  STD: [sample("STD R1, 3(R2)", { rs1: 1, rs2: 2, imm: 3 }, { registers: { 2: 0xfff } })],
  JZ: branch("Z"),
  JN: branch("N"),
  JC: branch("C"),
  JMP: [sample("JMP 0x024", { imm: 0x024 })],
  CALL: [sample("CALL 0x024", { imm: 0x024 })],
  RET: [sample("RET", {}, { sp: 0xffe, memory: { 0xfff: 0x35 } })],
  INT: [
    { ...sample("INT 0", { imm: 0 }, { memory: { 2: 0x40 } }), label: "Vector 0" },
    { ...sample("INT 1", { imm: 1 }, { memory: { 3: 0x50 } }), label: "Vector 1" },
  ],
  RTI: [sample("RTI", {}, { sp: 0xffe, memory: { 0xfff: 0x35 }, shadow: { Z: 0, N: 1, C: 0 } })],
};

export const examples = Object.fromEntries(opcodeNames.map(name => [name, samples[name]]));


