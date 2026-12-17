import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {examples,createTrace,createProgramTrace} from "../src/trace.mjs";
import {programs} from "../src/programs.mjs";
import {kinds} from "../src/kinds.mjs";
const traces=[...Object.keys(examples).flatMap(name=>examples[name].map((_,i)=>createTrace(name,i))),
  ...Object.values(programs).map(createProgramTrace)];
const run=name=>createProgramTrace(programs["rtl-"+name]);
test("all 415 connectors are used and stay on the verified SVG",()=>{
  const map=JSON.parse(readFileSync(new URL("../assets/schematic-inventory.json",import.meta.url))).cells;
  const seen=new Set();
  for(const t of traces) for(const step of t.steps) {
    assert.ok(step.routes.length>0,step.title);
    for(const {phase,id,kind} of step.routes){
      assert.equal(map[id].kind,"edge");
      assert.ok(map[id].route.d.startsWith("M "));
      assert.equal(kind,kinds[id]);
      assert.ok(phase>=0&&phase<step.phases);
      seen.add(id);
    }
    for(const id of step.cells) assert.equal(map[id].kind,"vertex",id);
    if(!step.clockEdge) assert.equal(step.before,step.after);
  }
  assert.equal(seen.size,415);
  assert.equal(map["266"].target,"req");
  assert.equal(map["333"].bits,1);
});
function order(t,...ids) {
  const phases=t.steps.flatMap(step=>Array.from({length:step.phases},(_,i)=>step.routes.filter(r=>r.phase===i).map(r=>r.id)));
  let pos=-1;
  for(const id of ids) {
    const next=phases.findIndex((group,i)=>i>pos&&group.includes(id));
    assert.ok(next>pos,t.name+" missing or early "+id);
    pos=next;
  }
}
test("signals arrive before their dependent outputs",()=>{
  order(createTrace("ADD"),"pcReq","wire_req","20","addrA","23","51","insH","60","tagID","321","wire_xtag","f90","148","Aarith","aluPlus","165","197","199","f38","muxM","259","275","RFdata");
  order(createTrace("IADD"),"immDx","iX","173","175","159","Barith");
  order(createTrace("SHL"),"Bbarrel","aluShift","165","flagsP","226","chose","229");
  order(createTrace("LDD"),"157","brBase","wire_base","201","213","222","wAddr","380","q0","263","f41","muxM","259");
  order(createTrace("RET"),"216","222","380","q0","266","reqSel","wire_req");
  order(createTrace("SWAP"),"splitN","splitQ","SQdec","321");
  order(run("D27"),"late","qbData","dataB","196");
});
test("port B conflict retries the selected jump target exactly once",()=>{
  const t=run("replayJump"),i=t.steps.find(e=>e.hazard==="fetch-replay");
  const edges=t.steps.filter(e=>e.clockEdge);
  assert.equal(edges[i.cycle-1].after.pc,0x15);
  assert.equal(edges[i.cycle].after.FD.word,0x94000042);
  assert.equal(t.final.output,66);
});
test("a load used as a store base must still stall even if data can be late",()=>{
  for(const rs1 of [1,2]){
    const t=createProgramTrace({name:"Store",seed:{memory:{100:200}},code:[
      {address:16,name:"LDD",fields:{rd:1,rs1:0,imm:100}},
      {address:17,name:"STD",fields:{rs1,rs2:1}},{address:18,name:"HLT"}]});
    assert.equal(t.final.stats.stalls,1);
    assert.equal(t.final.stats.late,0);
    assert.equal(t.final.memory[200],rs1===1?200:7);
  }
});
test("all static programs match the recorded VHDL results",()=>{
  const [head,...rows]=readFileSync(new URL("./static-results.csv",import.meta.url),"utf8").trim().split(/\r?\n/);
  let count=0;
  for(const line of rows){
    const vals=line.split(","),r=Object.fromEntries(head.split(",").map((k,i)=>[k,vals[i]]));
    if(r.build!=="final")continue;
    const {final:s}=run(r.program),v=s.stats;
    count++;
    assert.deepEqual([v.retired,v.haltFetch,v.haltEX2,v.cycles,v.stalls,v.late,v.replays,v.taken,s.output],
      [r.N,r.cycles,r.haltEX2,r.drain,r.loadStall,r.lateData,r.replay,r.mispredict,r.out].map(Number),r.program);
  }
  assert.equal(count,12);
});

