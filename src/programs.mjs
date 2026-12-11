import { encodeInstruction } from "#processor-isa";

const row = (address, name, fields = {}) => ({ address, name, fields });
const stop = address => row(address, "HLT");
const endOfBranch = [
  row(0x12, "OUT", { rs1: 2 }),
  row(0x13, "STD", { rs1: 2, rs2: 3 }),
  row(0x14, "LDM", { rd: 5, imm: 0x99 }),
  stop(0x15),
  row(0x16, "LDM", { rd: 5, imm: 0x42 }),
  stop(0x17),
];
const branch = [
  row(0x10, "CMP", { rs1: 1, rs2: 2 }),
  row(0x11, "JZ", { imm: 0x16 }),
  ...endOfBranch,
];
const loadUse = name => [
  row(0x10, name, { rd: 3, ...(name === "LDD" ? { rs1: 1 } : {}) }),
  row(0x11, "ADD", { rd: 4, rs1: 3, rs2: 2 }),
  stop(0x12),
];

export const programs = {
  forwarding: {
    name: "ALU forwarding and WB → ID bypass",
    summary: "Two writers target R3. Later ADDs use EX2, MEM and WB forwarding, and Decode reads R3 on its WB edge.",
    code: [
      row(0x10, "LDM", { rd: 3, imm: 2 }),
      row(0x11, "LDM", { rd: 3, imm: 8 }),
      row(0x12, "ADD", { rd: 4, rs1: 3, rs2: 1 }),
      row(0x13, "ADD", { rd: 5, rs1: 4, rs2: 3 }),
      row(0x14, "ADD", { rd: 6, rs1: 1, rs2: 3 }),
      row(0x15, "ADD", { rd: 7, rs1: 3, rs2: 2 }),
      stop(0x16),
    ],
  },
  ldd: {
    name: "LDD load-use stall",
    summary: "The ADD holds for one cycle, then receives the loaded word from MEM while its other operand stays latched.",
    code: loadUse("LDD"),
    seed: { registers: { 1: 0x21 }, memory: { 0x21: 0x25 } },
  },
  pop: {
    name: "POP load-use stall",
    summary: "A dependent ADD waits one cycle for the stack word and takes it from the MEM forwarding mux.",
    code: loadUse("POP"),
    seed: { sp: 0xffe, memory: { 0xfff: 0x2a } },
  },
  taken: {
    name: "Taken branch and flush",
    summary: "CMP sets Z. JZ redirects in EX2 and kills the speculative OUT and STD on the fall-through path.",
    code: branch,
    seed: { registers: { 1: 7, 3: 0x21 } },
  },
  fall: {
    name: "Branch fall-through",
    summary: "CMP clears Z. JZ keeps the sequential path, so OUT and STD both commit.",
    code: branch,
    seed: { registers: { 3: 0x21 } },
  },
  collision: {
    name: "Same-address fetch/store replay",
    summary: "STD replaces the instruction at 0x013 while Port A attempts to fetch it. The replay fetches the new word.",
    code: [
      row(0x10, "STD", { rs1: 1, rs2: 2 }),
      row(0x11, "NOP"), row(0x12, "INC", { rd: 6 }),
      row(0x13, "LDM", { rd: 5, imm: 0x99 }), stop(0x14),
    ],
    seed: { registers: { 1: encodeInstruction("LDM", { rd: 5, imm: 0x42 }), 2: 0x13 } },
  },
  swap: {
    name: "Split SWAP with a dependent ADD",
    summary: "SWAP µ2 skips its paired µ1 value and forwards from the older LDM. ADD then sees both swapped values.",
    code: [
      row(0x10, "LDM", { rd: 1, imm: 9 }),
      row(0x11, "SWAP", { rd: 1, rs1: 2 }),
      row(0x12, "ADD", { rd: 4, rs1: 2, rs2: 1 }),
      stop(0x13),
    ],
  },
  call: {
    name: "CALL and RET",
    summary: "CALL redirects in Decode and pushes its sequential link. RET gets that link through Port B and resumes the caller.",
    code: [
      row(0x10, "CALL", { imm: 0x20 }),
      row(0x11, "ADD", { rd: 5, rs1: 4, rs2: 1 }), stop(0x12),
      row(0x20, "LDM", { rd: 4, imm: 0x2a }), row(0x21, "RET"),
    ],
  },
  interrupt: {
    name: "Software INT and RTI",
    summary: "INT pushes its own link and saves CCR, then reads vector 0. The handler changes C and RTI restores CCR and returns.",
    code: [
      row(0x10, "INT", { imm: 0 }),
      row(0x11, "LDM", { rd: 5, imm: 0x42 }), stop(0x12),
      row(0x30, "SETC"), row(0x31, "RTI"),
    ],
    seed: { flags: { C: 0 }, memory: { 2: 0x30 } },
  },
  irq: {
    name: "Reset, hardware IRQ and RTI",
    summary: "Reset loads vector 0. An IRQ arrives as JZ drains, so the interrupt pushes the resolved branch target and RTI returns there.",
    code: [
      row(0x10, "CMP", { rs1: 1, rs2: 2 }),
      row(0x11, "JZ", { imm: 0x16 }),
      ...endOfBranch,
      row(0x30, "INC", { rd: 6 }), row(0x31, "RTI"),
    ],
    reset: true,
    irqCycle: 6,
    seed: { registers: { 7: 0xab }, memory: { 0: 0x10, 1: 0x30 } },
  },
};

