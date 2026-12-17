export const opcodeNames = [
  "NOP", "HLT", "SETC", "NOT", "INC", "OUT", "IN", "MOV", "SWAP", "ADD", "SUB",
  "AND", "IADD", "CMP", "SHR", "SHL", "PUSH", "POP", "LDM", "LDD", "STD",
  "JZ", "JN", "JC", "JMP", "CALL", "RET", "INT", "RTI",
];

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

