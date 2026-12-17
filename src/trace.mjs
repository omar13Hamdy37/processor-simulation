import {calculate,aluNames,bits,hex,decodeInstruction,encodeInstruction} from "#processor-isa";
import {examples} from "#processor-examples";
import {clock,cnz,drained,low,startState} from "#processor-core";
import {kinds} from "#processor-kinds";
export {examples};
export const stages=["Fetch","Decode","Execute 1","Execute 2","Memory","Write-back"]
  .map((name,i)=>({name,key:["IF","ID","EX1","EX2","MEM","WB"][i]}));
const [IF,ID,X,Y,M,W]=stages;
export const pipelineRegisters=["FD","DE1","E1E2","E2M","MWB"].map((key,i)=>({
  key,label:["F/D","D/E1","E1/E2","E2/M","M/WB"][i],width:[33,94,66,38,37][i]}));
const reg=n=>"R"+n, addr=a=>hex(low(a),3), bit=b=>String(Number(!!b));
const tag=t=>bits(t,5)+" ("+t+")";
export function pipelineRegisterFields(key,v) {
  const valid=["Valid",bit(v),"Derived from the boundary encoding"];
  const r=v?reg(v.rd):"—";
  switch (key) {
    case "FD":return [["dV",bit(v)],["instr[31:0]",v?hex(v.word):"—"],["splitQ",bit(v?.secondSwap),"Separate SWAP state"]];
    case "DE1":return [valid,["Xtag[4:0]",tag(v?.tag??31)],...(v?[
      ["Xa[31:0]",hex(v.a)],["Xb[31:0]",hex(v.b)],["Xi[15:0]",hex(v.imm,4)],
      ["Xsa[2:0]",reg(v.srcA)],["Xsb[2:0]",reg(v.srcB)],["Xrd[2:0]",r]]:[])];
    case "E1E2":return [valid,["Ytag[4:0]",tag(v?.tag??31)],...(v?[
      ["Yp[31:0]",hex(v.result)],["Ybase[11:0]",addr(v.base)],["Yi[11:0]",addr(v.imm)],
      ["Yrd[2:0]",r],["Ycarry",bit(v.carry)],["Ylate",bit(v.late)]]:[])];
    case "E2M":return [valid,["Mk[2:0]",bits(v?.mk??0,3),["Empty","Pass","Result → GPR","QB → GPR","QB → PC"][v?.mk??0]],
      ...(v?[["Mp[31:0]",hex(v.result)],["Mrd[2:0]",r]]:[])];
    case "MWB":return [valid,["Wk[1:0]",bits(v?.wk??0,2),["Empty","Pass","Write"][v?.wk??0]],
      ...(v?[["Wval[31:0]",hex(v.value)],["Wrd[2:0]",r]]:[])];
  }
}
export function instructionLabel(slot,fetching=false) {
  const suffix=slot.name==="SWAP"&&!fetching?(slot.secondSwap||slot.tag===29?" µ2":" µ1"):
    slot.tag===30?" vector":"";
  return slot.name+suffix+" @ "+addr(slot.pc);
}
const words=s=>s.trim().split(/\s+/).filter(Boolean);
// A bar separates arrival phases. Each token selects a native SVG connector.
// Optional /R# labels track register values along individual routes.
function presenter(events) {
  return (stage,slot,title,detail,values,paths,cells,extra={})=>{
    const routes=[],seen=new Set();
    let phases=0;
    for(const part of paths.split("|")){
      const prior=routes.length;
      for(const token of words(part)){
        const [id,label]=token.split("/");
        if(!kinds[id]) throw Error("Unknown route "+id);
        if(seen.has(id)) continue;
        seen.add(id);
        routes.push({id,kind:kinds[id],phase:phases,label});
      }
      if(prior!==routes.length) phases++;
    }
    events.push({...stage,title,detail,signals:Object.entries(values).map(([k,v])=>[k,String(v)]),
      routes,phases:Math.max(1,phases),cells:words(cells),...extra,
      instruction:typeof slot==="string"?slot:instructionLabel(slot,stage===IF),
      edge:slot?.edge,pc:slot?.pc});
  };
}

function showCompletion(c,emit) {
  const {w,m,mval,s,next:n,memPC}=c;
  if(w) {
    const write=w.wk===2;
    emit(W,w,write?"Write "+reg(w.rd):"Retire the pass class",
      write?"Wk = 2 enables the single write port. Matching Decode reads see Wval on this same edge.":
        "Wk = 1 keeps this slot occupied through write-back with the register write disabled.",
      {Wk:bits(w.wk,2),Wwe:bit(write),...(write?{Wrd:reg(w.rd),Wval:hex(w.value)}:{})},
      write?"f4 275 276|f7 wdT wrT|wweID RFdata wID|weRF wRR|wRF":"f4","303 commit "+(write?"296 256 44":""));
  }
  if(!m) return;
  const load=m.mk===3,write=n.MWB.wk===2;
  emit(M,m,memPC?"Redirect from the memory response":load?"Select the loaded word":"Select Mp in Memory",
    memPC?"Class 4 sends QB directly to the request mux. Younger stages lose permission to write.":
    load?"Port B has returned the requested word. The shared mux sends it to M/WB and makes it available for forwarding.":
    "The shared mux passes Mp. Only class 2 authorizes a later register write on this path.",
    {Mk:bits(m.mk,3),loadSel:bit(load),memPC:bit(memPC),Mwe:bit(write),Mp:hex(m.result),QB:hex(s.qb),Mval:hex(mval)},
    "mkdecode "+(load?"q0|263|f41":"f38")+" f45|muxM "+(memPC?"f9|memK memPC|memIssue mf|mc ms":""),
    "302 mdec f29 "+(memPC?"kill fetch":""));
  emit(M,m,"Latch the single write-back value","Wk records whether Wval will be written. No second RAM word travels through M/WB.",
    {Wk:bits(n.MWB.wk,2),Wval:hex(mval),Wrd:reg(m.rd)}, "f2 mRD|wk 259 271","303 256 296");
}

function showY(c,emit) {
  const {s,next:n,y,ex2:b,stop,intPush,taken}=c;
  if(!y) return;
  const ctl=bits(b.bctl,11);
  emit(Y,y,"Decode the live EX2 tag","The local decoder produces the flag mask, branch condition, memory class and Port B controls.",
    {Ytag:tag(y.tag),aliveY:1,"Port B [10:0]":ctl,br:bits(b.br,2),mask:bits(b.mask,3),yKind:b.mk},
    "Ytag|wire_y8|yt|yk|wire_alive|ygo yd|p3","301 kill ydec p2");
  if(b.br) emit(Y,y,taken?"Take the branch":"Keep the fall-through",
    taken?"The selected flag is set. Clear it, cancel younger work and request the target on this edge.":
    "Static prediction was correct. The selected condition is false, so all flags are preserved.",
    {br:bits(b.br,2),"CCR (C N Z)":bits(cnz(s.flags),3),Taken:bit(taken),target:addr(y.imm)},
    "old 386 aliveB|231 brCtrl aliveBr|brT","188 189 236");
  if(b.maskWE) emit(Y,y,["Calculate and merge flags","Set the carry flag","Clear the taken condition","Restore the saved flags"][b.fsel],
    ["Z comes from the zero test on Yp, N from bit 31 and C from Ycarry. The mask preserves disabled bits.",
     "Select all ones and enable only C.","The zero input clears only the flag that triggered the branch.",
     "RTI copies all three saved flags from the shadow register."][b.fsel],
    {fsel:bits(b.fsel,2),maskWE:bits(b.maskWE,3),"Old C N Z":bits(cnz(s.flags),3),fdata:bits(b.fdata,3),"New C N Z":bits(cnz(n.flags),3)},
    ["197 flagsC|pay|flagsP|226","243","244","233"][b.fsel]+
    " 388 old 386 aliveB|brCtl2 aliveMask mergeOld "+(b.br?"f17":"")+"|394 chose|maskMerge maskReg|229",
    "190 merge mwe 189 "+(b.fsel===0?"cnz":""));
  if(b.save) emit(Y,y,"Save the interrupt flags","The shadow register captures the original CCR while the return PC goes to RAM.",
    {saveWE:1,shadow:bits(cnz(n.shadow),3)},"232 390","189 191");
  if(b.spop) emit(Y,y,b.spop===1?"Use SP, then decrement":"Increment before reading",
    b.spop===1?"The write goes to the old stack top. SP moves down by one word.":"SP + 1 supplies both the read address and the new stack pointer.",
    {SP:hex(s.sp),spop:bits(b.spop,2),spNext:hex(n.sp)},"SP 374|spALU spPM|spP spWE|SPd","185 spstep");
  if(b.request) {
    const {address}=b.request;
    const inputs=["201 203|wire_yiEA|206|213","SP|215","spP|216","203 372|211|219"];
    emit(Y,y,["Add the base and offset","Select the stack top","Select the popped address","Select the software vector"][b.sel],
      ["Add the low 12 bits of the forwarded B register and the offset. The sum wraps within 4096 words.",
       "Select the pre-decrement stack address.","Select the incremented stack address.",
       "Tag 30 reads vector word 2 or 3 according to Yi bit 0."][b.sel],
      {Ybase:addr(y.base),Yi:addr(y.imm),selB:bits(b.sel,2),addrB:addr(address)},
      inputs[b.sel]+" 376|222|wAddr",["184 186","185 186","spstep 186","208 186"][b.sel]);
    if(b.re) emit(Y,y,"Request a synchronous read","The memory samples addrB at the edge. QB becomes available in the following cycle.",
      {RE_B:1,WE_B:0,addrB:addr(address)},"380","378 221 17");
  }
  if(b.we||b.out) {
    emit(Y,y,y.late?"Forward QB directly in EX2":b.out?"Capture the output word":"Drive the write data",
      y.late?"The preceding load has returned. Ylate picks QB in place of the stale A operand, avoiding a stall.":
      b.out?"The output register captures dinB and retains it until the next OUT or reset.":"Select Yp for the store, stack value or return address.",
      {Ylate:bit(y.late),dinPC:0,dinB:hex(b.data),WE_B:bit(b.we),outWE:bit(b.out)},
      (y.late?"q0|263|qbData":"197|pay|payd|193")+" lateSel irqPC|dataB "+(b.out?"370|195|225":"381|196 bw"),
      "data "+(b.out?"187 224":"192 379 17"),y.late?{hazard:"late-data"}:{});
  }
  if(intPush) emit(Y,y,"Hold the payload for INT2","Tag 27 finishes the push. Keep Yi and replace the EX2 tag with 30 for a separate vector read.",
    {intPush:1,nextYTag:30,nextM:0},"ipush|iph1 ipk|iph ipko ipctrl|wire_sysI|ipIssue se|sv ss","301 f119 kill seq");
  else emit(Y,y,stop?"Halt fetch and drain":"Latch the memory class",
    stop?"The surviving HLT stops the front end. MEM and WB still drain.":"E2/M holds a three-bit class, the result and the destination. An empty slot uses class zero.",
    {nextM:bits(b.mk,3),Mp:hex(y.result),Mrd:reg(y.rd),yStop:bit(stop)},
    "197 yr kind yclass|pay yrF mn|payd 252 368|199 "+(stop||y.tag===28?"407|wire_sysI|se|sv ss":""),
    "classM 302 182 183 "+(stop?"seq":""));
}

function showX(c,emit) {
  const {x,ex1:e}=c;
  if(!e) return;
  const {ctl,A,B,slot,bsel,alu}=e;
  emit(X,x,"Decode the EX1 controls","Xtag selects the ALU function, operand sources and extension mode. The kill logic allows this instruction to advance.",
    {Xtag:tag(x.tag),ALUOp:bits(alu,3),bsel:bits(bsel,2),sign:bit(x.tag===12),Xload:bit(ctl.load),xGo:1},
    "wire_xtag|wire_xRT|wire_xclass|wire_xdec xkill|366 363 xgo|aluS xk|ALUctrl aluRS","300 xdec kill 132 aluMux");
  if(ctl.ua||ctl.ub) {
    const pinPaths=[
      ["136","197|Yback|f33","muxM|Mback|f47","275|Wback|forkWval|f56"],
      ["139","197|Yback|forkYp|f35","muxM|Mback|forkMval|f48","275|Wback|f55"]];
    const lane=(i,f,regId)=>pinPaths[i][f.pin].split("|").map(k=>k+"/"+reg(regId)).join("|");
    const paths=[];
    if(ctl.ua) paths.push(lane(0,A,x.srcA));
    if(ctl.ub) paths.push(lane(1,B,x.srcB));
    emit(X,x,A.late?"Defer the loaded operand":e.pair?"Protect the second SWAP read":"Select the newest operands",
      A.late?"The next stage will receive the load through QB. Record lateHit and keep fa at 00.":
      e.pair?"Ignore the paired first write in EX2. Older MEM and WB producers remain eligible.":
      "Each used source checks EX2, then MEM, then WB. If none match, use the D/E1 value.",
      {fa:bits(A.pin,2),fb:bits(B.pin,2),lateHit:bit(A.late),pairExcl:bit(e.pair),
       ...(ctl.ua?{[reg(x.srcA)+" → A"]:A.late?"Deferred":hex(A.value)}:{}),
       ...(ctl.ub?{[reg(x.srcB)+" → B"]:hex(B.value)}:{})},
      "f68 "+(ctl.ua?"f64 ":"")+(ctl.ub?"f65 ":"")+
      (c.y?"yr f73|yrF|f71 ":"")+(e.pair?"ytcmp ":"")+(c.m?"mRD f78|f75 ":"")+(c.w?"276 f7|f81 f82 ":"")+
      "|"+paths.join("|")+"|"+(ctl.ua?"f90 ":"")+(ctl.ub?"f91 ":"")+(A.late?"late":""),
      "f28 "+(ctl.ua?"130 ":"")+(ctl.ub?"131 ":"")+(A.late?"Ylate":""),
      {forwarding:{A,B}});
  }
  if([19,20].includes(x.tag)) emit(X,x,"Tap the forwarded address base",
    "Take Breg before the ALU B mux. Only the low 12 bits cross into EX2 for address calculation.",
    {Breg:hex(B.value),Ybase:addr(slot.base),Yi:addr(slot.imm)},"157 iX|brBase 169|wire_base","131 124 127");
  const needsA=ctl.ua||ctl.link,needsB=alu<3||[4,5,7].includes(alu);
  const useful=needsA||ctl.ub||bsel;
  if(useful && !A.late && x.tag!==19) {
    const bpath=["157|brSel","iX 361|173|175","177","179"][bsel];
    emit(X,x,"Present the ALU inputs",
      [needsB?"Choose the forwarded register on B.":"Pass operand A. The result does not depend on B.","Extend the immediate with "+(x.tag===12?"its sign bit.":"zeros."),
       "Select constant 1 for INC.","Sample the external input port."][bsel]+(ctl.link?" A carries the saved return PC.":""),
      {bsel:bits(bsel,2),...(needsA?{A:hex(e.a)}:{}),...(needsB?{B:hex(e.b)}:{})},
      (needsA?"148|151 ":"")+(needsB?bpath+" 363|159|bIn":""),
      (needsA?"130 156 ":"")+(needsB?"132 160 ":"")+(bsel===1?"170":""));
    const path=[
      "busA busB aluAR|Aadd Badd|Aarith Barith|aluPlus",
      "busA busB aluAR|Aadd Badd|Aarith Barith|aluPlus",
      "busA busB|Alog Blog|Alogic Blogic|aluConj","busA|Alog|Alogic|aluInv",
      "busA busB aluSH|Alog Blog|Ash Bsh|Abarrel Bbarrel|aluShift",
      "busA busB aluSH|Alog Blog|Ash Bsh|Abarrel Bbarrel|aluShift",
      "busA|Alog|Ash|Apass","busB|Blog|Bsh|Bpass"][alu];
    emit(X,x,aluNames[alu]+" · "+hex(slot.result),
      ["Use the shared 33-bit adder. The top bit supplies carry.","Add A to inverted B plus one. Invert carry-out to obtain unsigned borrow.",
       "Compute A AND B. Preserve the architectural carry.","Invert each bit of A. Preserve the architectural carry.",
       "Reverse the bits before and after the shared right shifter.","Shift right logically and retain the last bit shifted out.",
       "Pass A through the result selector.","Pass B through the result selector."][alu],
      {ALUOp:bits(alu,3),Yp:hex(slot.result),Ycarry:slot.carry},
      path+" aluRS|165 164",["arith","arith","logic","logic","barrel","barrel","156","160"][alu]+" aluMux 126 128");
  }
  emit(X,x,e.shiftZero?"Preserve carry on a zero shift":"Latch E1/E2",
    e.shiftZero?"Recode the tag to 11 for the Z and N write mask. The result remains the original operand.":
    "The next stage receives the tag, payload, base, low immediate, destination, carry and late-data bit.",
    {nextYTag:tag(slot.tag),Yi:addr(slot.imm),Yrd:reg(slot.rd),Ylate:bit(slot.late)},
    "xrec iX xrd "+([4,5].includes(alu)?"bCount ":"")+"|359 169 163","recode 301 127 129");
}

function showDecode(c,emit) {
  const {s,id,issue,split,holdReq}=c;
  if(!id) return;
  const {slot:d,ctl:a,fields:f}=id;
  if(d.tag===31) {
    emit(ID,d,"Decode the reserved word as a bubble","Opcodes 29–31 in RAM never issue the internal micro-operations.",
      {opcode:bits(f.opcode,5),Xtag:31},"51|insH|60|tagID|qual","298 issue 300",{slotActions:{DE1:"bubble"}});
    return;
  }
  emit(ID,d,"Slice the instruction word","The complete F/D word reaches the splitter before the opcode and register fields branch off.",
    {instr:hex(d.word),opcode:bits(f.opcode,5),rd:reg(f.rd),rs1:reg(f.rs1),rs2:reg(f.rs2),imm:hex(f.imm,4),idTag:tag(d.tag)},
    "51 dv splitQ|insH insL 67 dvCU SQdec|60 66 68 70|tagID|qual","3 dV 298 311");
  const rA=a.ra?"rdd|85":"rsT|77",rB=a.rb?"rsT|80|rsB":"68",rd=a.dst?"rsT|80|83":"rdd|87";
  emit(ID,d,"Select sources and destination",
    a.rb?"Select rs1 on port B for "+d.name+".":"ra chooses rd or rs1. Port B normally reads rs2. Only enabled sources can trigger a stall.",
    {ra:bit(a.ra),rb:bit(a.rb),dst:bit(a.dst),ua:bit(a.ua),ub:bit(a.ub),srcA:reg(d.srcA),srcB:reg(d.srcB),dest:reg(d.rd)},
    rA+"|"+rB+"|"+rd+"|312 313 316|100/"+reg(d.srcA)+" 103/"+reg(d.srcB)+" 106|rfA rfB wire_srcAt wire_srcBt|wire_aCmp wire_bCmp|saOut 104|101",
    "41 42 43 44");
  if(a.ua||a.ub) {
    emit(ID,d,id.stall?"Stall one cycle for the load":"Check the load interlock",
      id.stall?"Keep F/D and PC. The load advances while tag 31 inserts an empty EX1 slot.":
      a.lateOK?"A is data-only and may wait for QB. A dependent address on B must still stall.":"Compare the pending load destination only with registers this instruction actually uses.",
      {Xload:bit(c.ex1?.ctl.load),Xrd:c.x?reg(c.x.rd):"—",lateOK:bit(a.lateOK),stall:bit(id.stall),holdD:bit(c.holdD)},
      "dvH uses "+(a.ua?"hazA ":"")+(a.ub?"hazB ":"")+(c.x?"xrd f105|f103 ":"")+"|interlock"+(id.stall?"|fdHold|holdD|dhold hoctl":""),
      "f30 issue "+(id.stall?"dV 300":""),id.stall?{hazard:"load-use",slotActions:{FD:"held",DE1:"bubble"}}:{});
  }
  if(!issue) return;
  if(a.ua||a.ub||a.link) {
    const hA=a.ua&&id.hitA,hB=a.ub&&id.hitB;
    emit(ID,d,a.link?"Capture the link PC":hA||hB?"Bypass the same-edge write":"Read the register bank",
      a.link?"The current PC already points one word beyond this instruction. Save it on A.":"The WB comparators select Wval when a live write matches a read address.",
      {hitA:bit(hA),hitB:bit(hB),link:bit(a.link),Xa:hex(d.a),Xb:hex(d.b)},
      (hA||hB?"275 276 f7|wdT wrT wweID|wbBtap wID weFork|wbBt wRR weAt|wRA weBt|":"")+
      (a.link?"PC|wire_pcTop|32 317|114":a.ua?"aTap "+(hA?"wA wire_weA wbA":"112")+"|ha|readA 317|114/"+reg(d.srcA):"")+
      (a.ub?"|bTap "+(hB?"wB wire_weB wbB":"116")+"|hb|readB/"+reg(d.srcB):""),
      (a.link?"31 45":a.ua?"44 bypA 31 45":"")+(a.ub?" 44 bypB 46":""));
  }
  emit(ID,d,split?"Issue SWAP µ1 and hold F/D":holdReq?"Issue and hold fetch":a.jump?"Steer fetch from Decode":"Issue the EX1 tag",
    split?"Keep this word and set splitQ. The next issue uses tag 29 and the other destination.":
    holdReq?"Stop new sequential requests until a return, vector response, flush or halt.":
    a.jump?"The low 12 immediate bits supply the target on this same edge.":"D/E1 captures the operand values and the five-bit tag on the rising edge.",
    {issue:1,split:bit(split),holdReq:bit(holdReq),steerD:bit(a.jump),Xtag:tag(d.tag)},
    "immDx SQctl 318 319 320|wire_issue0|issueDX 321"+
    (split?" fdHold splitN|holdD|hoctl dhold":holdReq?" hD|hDfetch hDseq":a.jump?" sD":""),
    "issue 300 47 "+(split?"phase dV":holdReq?"seq":""),
    split?{slotActions:{FD:"held"}}:{});
}

function showFetch(c,emit) {
  const {s,next:n,req,reqSel,accept,conflict,memPC,taken,eligible}=c;
  if(eligible) emit(IF,"Hardware IRQ","Latch the interrupt pulse","Stop accepting new work. Let earlier instructions resolve before saving the resume PC.",
    {INTR:1,request:1,pend:bit(n.irqPending)},"f25 pending|wire_ev|evReq evF","f23 irq seq",{hazard:"irq"});
  if(memPC||taken) {
    const actions={};
    for(const key of memPC?["FD","DE1","E1E2"]:["FD","DE1"]) if(s[key]) actions[key]="flushed";
    emit(memPC?M:Y,memPC?c.m:c.y,Object.keys(actions).length?"Flush younger instructions":"Redirect the request",
      memPC?"The older memory response wins over EX2 and Decode. Ignore younger effects.":"A taken branch cancels EX1 and Decode, including a speculative hold.",
      {memPC:bit(memPC),taken:bit(taken),issue:0,xGo:0},
      memPC?"f9|memK memPC|memIssue mf|mc ms":"brT|takeX|takeK wire_takeI|tkissue 403|takenSeq takenFetch",
      "kill issue fetch",{hazard:memPC?"mem-redirect":"branch-flush",slotActions:actions});
  }
  if(!accept&&!conflict&&!reqSel) return;
  const slot=accept?n.FD:conflict?"Replay":s.single?"Target":"Resume PC";
  emit(IF,slot,["Select the sequential PC","Select the Decode target","Select the EX2 target","Fetch directly from QB"][reqSel],
    ["The 32-bit PC supplies the next request address.","Zero-extend the jump or call target. The wrong sequential word never enters F/D.",
     "EX2 supplies the taken target. It outranks a simultaneous Decode jump.",
     "The registered Port B response feeds request input 3 before the incrementer."][reqSel],
    {PC:hex(s.pc),reqSel:bits(reqSel,2),req:hex(req),addrA:addr(req)},
    ["PC|pcReq","96|destD","203|wire_yiEA|249|destY","q0|266"][reqSel]+" reqCtrl|reqSel|wire_req|20|aCmpAddr",
    "fetch req coll");
  if(conflict) emit(IF,slot,"Replay the same-address fetch","Port B writes the requested word. Veto Port A and keep the selected address for the retry.",
    {addrA:addr(req),addrB:addr(c.ex2.request.address),WE_B:1,A_EN:0,PC:hex(n.pc)},
    "381 222|bwCmp bCmpAddr|conflict|enable|wire_ena|337","coll fetch 335",{hazard:"fetch-replay"});
  if(accept||reqSel) emit(IF,slot,accept?"Increment the accepted request":"Keep the selected target",
    accept?"The incrementer adds one to req. The PC mux accepts req + 1 while Port A reads the low 12 address bits.":
    s.single?"The isolated walkthrough ends the instruction stream here. The target is shown without fetching a second instruction.":
    "Without an accepted read, the redirect stores req unchanged for the next fetch.",
    {pcSel:bit(accept),pcWE:1,"Next PC":hex(n.pc)},
    "wire_req1 pcCtrl pcEnable|"+(accept?"10 13|14":"retgt")+" 333 330|9","4 7 "+(accept?"8":""));
  if(accept) emit(IF,n.FD,"Latch the instruction in F/D","Port A presents the complete 32-bit word before Decode splits it. dV marks the slot occupied.",
    {A_EN:1,addrA:addr(req),QA:hex(n.FD.word),dV:1},
    "enable|wire_ena|337 enaEX addrA|340 23","280 279 3 dV");
}

function distribution(net,count,taps={}) {
  return Array.from({length:count},(_,i)=>"rail"+net+i).join(" ")+"|"+
    Array.from({length:count},(_,i)=>taps[i]??("tap"+net+i)).join(" ");
}

function showSystem(c,emit) {
  const {s,next:n,ex2:b}=c;
  if(s.fsm==="BOOT") emit(IF,"Reset","Use the prefetched reset vector",
    "Reset cleared registers, flags and occupancy, set SP to 0xFFF and read RAM[0]. Cycle 1 is the first released edge.",
    {"Reset read":addr(0),QB:hex(s.qb),SP:hex(s.sp),"Reset bctl":"11001000000"},
    "f24|globalReset rstFetch|"+distribution("rst",17,{5:350,6:343,8:344,10:352,11:351,12:353,13:354,14:345,15:346})+
    "|p7 sB|376 372|219|222|wAddr 380","f21 341 fsmQ 7 dV sysB");
  if(s.fsm==="BOOT") emit(IF,"Clock","Release reset on the first clock",
    "The clock reaches all five pipeline boundaries. Each enabled register samples once per edge. The following signals show the first request after reset.",
    {state:s.fsm,"RESET.IN":0,active:bit(s.active),pend:bit(s.irqPending)},
    distribution("clk",14)+"|stateQ stFetch|stSeq stOut|stTop|stIss","clk fsmQ seq");
  if(s.fsm==="PUSH") emit(Y,"Hardware IRQ","Push the resume PC and save CCR",
    "System control selects the live PC on dinB. Write the old stack top, decrement SP and save flags internally.",
    {PC:hex(s.pc),addrB:addr(s.sp),SP:hex(n.sp),shadow:bits(cnz(n.shadow),3),bctl:bits(b.bctl,11)},
    "stTop PC SP 232|p5 wire_pcTop|p7 sB pcStack|irqPC 374 376 390|215 spALU spPM dataB|222 spP 381|wAddr SPd 196 bw",
    "sysB p2 data 185 191 17");
  if(s.fsm==="VECTOR") emit(Y,"Hardware IRQ","Read hardware vector 1",
    "The system override reads RAM[1]. ENTER will request that handler address directly from QB.",
    {bctl:bits(b.bctl,11),addrB:addr(1),RE_B:1},"stTop|p5|p7 sB|372 376|219|222|wAddr 380","sysB p2 208 186 17");
}

export function advanceProgramClock(state,irq=false,stopAt) {
  const c=clock(state,irq,stopAt), events=[],emit=presenter(events);
  showCompletion(c,emit);
  showY(c,emit);
  showX(c,emit);
  showDecode(c,emit);
  showSystem(c,emit);
  showFetch(c,emit);
  if(c.next.fsm==="PUSH"||state.fsm==="ENTER"||!events.length) {
    emit(IF,"Front end",c.next.fsm==="PUSH"?"Finish the interrupt drain":"Advance the front end",
      "Check next-edge occupancy across F/D, D/E1, E1/E2, E2/M and M/WB before changing state.",
      {emptyN:bit(drained(c.next)),state:state.fsm,next:c.next.fsm,active:bit(c.next.active)},
      "ae0 he0 ie0 xe0 ipE mkEmpty wkE|isEmp|stN","empty seq fsmQ");
  }
  return {next:c.next,events};
}

export function createProgramTrace(program) {
  let state=startState(program);
  const steps=[];
  do {
    const cycle=state.stats.cycles+1;
    if(cycle>2048) throw Error(program.name+" did not drain by cycle 2048");
    const {next,events}=advanceProgramClock(state,cycle===program.irqCycle,program.stopAt);
    events.forEach((item,i)=>{
      const clockEdge=i===events.length-1;
      steps.push({...item,cycle,clockEdge,before:state,after:clockEdge?next:state});
    });
    state=next;
  } while(!(drained(state)&&(state.fsm==="HALTED"||state.fsm==="RUN"&&!state.irqPending&&
    (program.single||state.pc===program.stopAt))));
  return {...program,program:!program.single,opcode:program.single?program.code[0].name:"Program",
    steps,cycles:state.stats.cycles,final:state,activeRegisters:[0,1,2,3,4,5,6,7],usesStack:true,
    usesInput:program.code.some(r=>r.name==="IN"),usesOutput:true,showsShadow:true};
}
function isolated(name,{assembly,fields,seed}) {
  const word=encodeInstruction(name,fields);
  const t=createProgramTrace({name:assembly,single:true,seed,code:[{address:seed.pc??16,name,word,assembly}]});
  t.instruction=word;
  return t;
}
export function createTrace(name,variant=0) {
  return isolated(name,examples[name][variant]);
}
export function createAddTrace({pc=16,rd=3,rs1=1,rs2=2,registers=[0,5,7,0,0,0,0,0]}={}) {
  if(registers.length!==8) throw Error("The register file requires eight values.");
  return isolated("ADD",{assembly:"ADD "+[rd,rs1,rs2].map(reg).join(", "),fields:{rd,rs1,rs2},seed:{pc,registers}});
}


export const encodeAdd=(rd,rs1,rs2)=>encodeInstruction("ADD",{rd,rs1,rs2});
export function add32(a,b) {
  const {result,flags}=calculate(0,a>>>0,b>>>0);
  return {result,flags};
}
