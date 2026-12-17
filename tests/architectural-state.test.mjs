import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
const hashes={
  "aliasLoop1": "37dcf0855b964d41cac16ad03a2b164692688b9b794cd005a992e0d367b3c38c",
  "base00": "cabdf56ee309a9c99a76d0e04090ffaa3456a5f98356953acd15d19cc4e34a24",
  "collision": "87903e39f259524d80875eba7b9168ba9a747db07ef03816dd94988dc984137b",
  "D06": "1b3f42d46b252c78c42fbfa82f8a0fd88f2436845b619c75b7a61b8fcf8403fb",
  "D20": "c8052b20cdb1a55c4e6f2a00a4f2ae2971a0b40321aa8d90ae7d07aeabde63ca",
  "D23": "aea4dc7f217201e3efeaf92b46ea5ef67930e65931cbd491970344af0328d6c0",
  "D27": "ff0d520801a2308f84c0701453f76abb1b8cbb1c63467615f114bb7bc9d1f33b",
  "integration": "f1eec218bd222c0c5453112144f8196272bb73577f65882b046001ee3c4cfdf5",
  "irq_boot_1": "24119991726c5f28e299a97ebd9e6af5bd5509d1b4ac8e124516b777b0c5d33a",
  "irq_taken_5": "13b7c229c9ea32212862ba8e2fff2f19cccb0264ee91334f8dc6bb18e1e1e037",
  "irq_taken_6": "13b7c229c9ea32212862ba8e2fff2f19cccb0264ee91334f8dc6bb18e1e1e037",
  "replayJump": "f16b89efd92ba989ac5b30c42d8f117c15c9c62e2a60755d6b894ca0cb8e1cc0"
};
import {createProgramTrace} from "../src/trace.mjs";
import {programs} from "../src/programs.mjs";

// End states derived from the assembly listings. Interrupt resume words refer
// to the first unaccepted instruction at the respective stimulus edge.
const cases={
  aliasLoop1:[{4:9},{},4],
  base00:[{0:0x7fffffff}],
  collision:[{1:0x94000042,2:1,3:1,4:66},{0x14:0x94000042}],
  D06:[{0:5,1:10,2:10,3:10,4:10}],
  D20:[{1:1}],
  D23:[{1:9,2:3,4:3},{0xfff:3}],
  D27:[{1:37,2:37,4:37},{0xd00:37,0xfff:37}],
  integration:[{1:37,2:37,5:0xffffffff,6:1,7:1},{0xd00:37,0xffe:0x201,0xfff:0x14},4,4],
  irq_boot_1:[{2:1,7:1},{0xfff:0x10}],
  irq_taken_5:[{2:1,7:1},{0xfff:0x14}],
  irq_taken_6:[{2:1,7:1},{0xfff:0x15}],
  replayJump:[{1:0x94000042,4:66},{0x15:0x94000042}]
};
const packed=f=>4*f.C+2*f.N+f.Z;
for(const [name,[regs,writes={},ccr=0,shadow=0]] of Object.entries(cases)) {
  test(name+" · GPRs, SP, flags, shadow and all 4096 words",()=>{
    const t=createProgramTrace(programs["rtl-"+name]);
    const s=t.final;
    assert.deepEqual(s.registers,Object.assign(Array(8).fill(0),regs));
    assert.equal(s.sp,4095);
    assert.equal(s.active,false);
    assert.equal(s.irqPending,false);
    assert.equal(packed(s.flags),ccr);
    assert.equal(packed(s.shadow),shadow);
    const mem=t.steps[0].before.memory.slice();
    assert.equal(mem.length,4096);
    const bytes=Buffer.alloc(4096*4);
    mem.forEach((word,i)=>bytes.writeUInt32LE(word,i*4));
    assert.equal(createHash("sha256").update(bytes).digest("hex"),hashes[name]);
    for(const [addr,value] of Object.entries(writes)) mem[Number(addr)]=value;
    assert.deepEqual(s.memory,mem);
  });
}

