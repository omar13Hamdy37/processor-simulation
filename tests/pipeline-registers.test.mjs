import assert from "node:assert/strict";
import test from "node:test";
import {createProgramTrace,createTrace,examples,pipelineRegisterFields,pipelineRegisters} from "../src/trace.mjs";
import {programs} from "../src/programs.mjs";
const fields=(name,key,cycle,i=0)=>Object.fromEntries(pipelineRegisterFields(key,
  createTrace(name,i).steps.find(e=>e.cycle===cycle&&e.clockEdge).after[key]));
test("ADD follows the compact 268-bit boundaries",()=>{
  assert.deepEqual(pipelineRegisters.map(r=>r.width),[33,94,66,38,37]);
  assert.equal(fields("ADD","FD",1)["instr[31:0]"],"0x4B280000");
  assert.deepEqual(fields("ADD","DE1",2),{
    Valid:"1","Xtag[4:0]":"01001 (9)","Xa[31:0]":"0x00000005","Xb[31:0]":"0x00000007",
    "Xi[15:0]":"0x0000","Xsa[2:0]":"R1","Xsb[2:0]":"R2","Xrd[2:0]":"R3"});
  assert.equal(fields("ADD","E1E2",3)["Yp[31:0]"],"0x0000000C");
  assert.equal(fields("ADD","E2M",4)["Mk[2:0]"],"010");
  assert.equal(fields("ADD","MWB",5)["Wval[31:0]"],"0x0000000C");
  assert.equal(fields("ADD","MWB",6)["Wk[1:0]"],"00");
});
test("loads, shifts, SWAP, INT and NOP retain their own encodings",()=>{
  assert.equal(fields("LDD","MWB",5)["Wval[31:0]"],"0x0000004D");
  assert.equal(fields("LDD","E2M",4)["Mk[2:0]"],"011");
  assert.equal(fields("INT","E1E2",4)["Ytag[4:0]"],"11110 (30)");
  assert.equal(fields("INT","E2M",5)["Mk[2:0]"],"100");
  assert.equal(fields("SWAP","DE1",3)["Xtag[4:0]"],"11101 (29)");
  assert.equal(fields("SHL","E1E2",3,1)["Ytag[4:0]"],"01011 (11)");
  assert.equal(fields("NOP","DE1",2)["Xtag[4:0]"],"00000 (0)");
  assert.equal(fields("NOP","DE1",3)["Xtag[4:0]"],"11111 (31)");
});
test("no stale or undefined display values across all committed snapshots",()=>{
  const traces=[...Object.keys(examples).flatMap(k=>examples[k].map((_,i)=>createTrace(k,i))),
    ...Object.values(programs).map(createProgramTrace)];
  for(const t of traces) for(const {after} of t.steps.filter(e=>e.clockEdge)) for(const {key} of pipelineRegisters){
    const values=pipelineRegisterFields(key,after[key]);
    assert.equal(values[0][1],after[key]?"1":"0");
    if(!after[key]) assert.deepEqual(values,pipelineRegisterFields(key,null));
    assert.ok(values.every(([k,v])=>k&&v&&!/undefined|NaN/.test(v)));
  }
});
