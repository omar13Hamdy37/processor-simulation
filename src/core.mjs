// T3-S2.2 static build. All five boundaries sample the same pre-edge state.
// Metadata (pc, name, fetch edge) follows a slot only for instruction tracking.
import { calculate, decodeInstruction, encodeInstruction, signed16 } from "#processor-isa";

const empty = {FD:null, DE1:null, E1E2:null, E2M:null, MWB:null};
export const drained = s => Object.keys(empty).every(k => !s[k]);
const zero = () => ({Z:0,N:0,C:0});
export const low = n => n & 4095;
export const cnz = f => (f.C<<2)|(f.N<<1)|f.Z;
const flags = n => ({C:n>>2&1,N:n>>1&1,Z:n&1});
const meta = ({pc,name,edge,word,secondSwap}) => ({pc,name,edge,word,secondSwap});

export function startState(program) {
  const seed=program.seed ?? {}, memory=new Uint32Array(4096);
  for (const [a,w] of Object.entries(seed.memory ?? {})) memory[low(a)] = w;
  for (const {address,name,fields,word} of program.code)
    memory[low(address)] = word ?? encodeInstruction(name,fields);
  const boot=!!program.reset, inputs=program.inputs ?? [seed.input ?? 0];
  const registers=boot ? Array(8).fill(0) : [0,5,7,0,0,0,0,0];
  if (!boot) for (const [r,v] of Object.entries(seed.registers ?? {})) registers[r]=v>>>0;
  return {...empty, memory, registers, pc:boot?0:(seed.pc??16)>>>0, sp:boot?4095:(seed.sp??4095)>>>0,
    fsm:boot?"BOOT":"RUN", irqPending:false, active:false, qb:boot?memory[0]:0,
    input:inputs[0], inputs, inputIndex:0, output:0, flags:boot?zero():{Z:1,N:0,C:1,...seed.flags},
    shadow:boot?zero():{...zero(),...seed.shadow},lastMemory:null, single:!!program.single,
    stats:{cycles:0,retired:0,stalls:0,forwarded:0,late:0,flushes:0,replays:0,taken:0,haltFetch:0,haltEX2:0}};
}

function sources(tag) {
  return {
    ua:[3,4,5,7,9,10,11,12,13,14,15,16,20,29].includes(tag),
    ub:[8,9,10,11,13,19,20].includes(tag),
    ra:[3,4,14,15,29].includes(tag), rb:tag===8 || tag===19, dst:tag===29,
    lateOK:[5,16,20].includes(tag), load:tag===17||tag===19,
    link:tag===25||tag===27, jump:tag===24||tag===25, hold:[1,26,27,28].includes(tag)
  };
}
function decode(s) {
  const d=s.FD, w=s.MWB, fields=decodeInstruction(d.word,{allowReserved:true});
  const tag=fields.opcode>28?31:d.secondSwap?29:fields.opcode;
  const ctl=sources(tag), srcA=ctl.ra?fields.rd:fields.rs1, srcB=ctl.rb?fields.rs1:fields.rs2;
  const bypass=r=>w?.wk===2 && r===w.rd;
  const read=r=>bypass(r)?w.value:s.registers[r];
  const slot={...meta(d),tag,srcA,srcB,rd:ctl.dst?fields.rs1:fields.rd,imm:fields.imm,
    a:ctl.link?s.pc:read(srcA),b:read(srcB)};
  const x=s.DE1;
  const stall=!!(x && sources(x.tag).load &&
    ((ctl.ua && !ctl.lateOK && srcA===x.rd)||(ctl.ub && srcB===x.rd)));
  return {slot,ctl,fields,stall,hitA:bypass(srcA),hitB:bypass(srcB)};
}

function execute1(s,y,mval) {
  const x=s.DE1,m=s.E2M,w=s.MWB,c=sources(x.tag);
  const pair=x.tag===29 && y?.tag===8;
  const forward=(reg,value,use)=>{
    let pin=0,late=false;
    if(use){
      if(!pair && y && [2,3].includes(memoryKind(y.tag)) && y.rd===reg) {
        if (sources(y.tag).load) late=c.lateOK;
        else pin=1;
      } else if (m && [2,3].includes(m.mk) && m.rd===reg) pin=2;
      else if (w?.wk===2 && w.rd===reg) pin=3;
    }
    return {pin,late,source:["D/E1","Yp","Mval","Wval"][pin],value:[value,y?.result,mval,w?.value][pin]};
  };
  const A=forward(x.srcA,x.a,c.ua), B=forward(x.srcB,x.b,c.ub);
  const alu=({3:3,5:6,6:7,7:6,8:7,10:1,11:2,13:1,14:5,15:4,16:6,18:7,19:6,20:6,25:6,27:6,29:6})[x.tag]??0;
  const bsel=x.tag===6?3:x.tag===4?2:[12,14,15,18].includes(x.tag)?1:0;
  const extended=x.tag===12?signed16(x.imm)>>>0:x.imm;
  const a=A.value,b=[B.value,extended,1,s.input][bsel];
  const {result,flags:f,shiftZero}=calculate(alu,a,b);
  const carry=[4,5].includes(alu)?(f.C??0):(alu===1?f.C:Number(a+b>0xffffffff));
  const slot={...meta(x),tag:shiftZero?11:x.tag,rd:x.rd,base:low(B.value),imm:low(x.imm),
    result,carry,late:A.late};
  return {slot,ctl:c,A,B,a,b,bsel,alu,extended,shiftZero,pair};
}

function memoryKind(t) {
  if(t===27) return 0;
  if([26,28,30].includes(t)) return 4;
  if(t===17 || t===19) return 3;
  return [3,4,6,7,8,9,10,11,12,14,15,18,29].includes(t)?2:1;
}
function execute2(s,n,y) {
  const push=s.fsm==="PUSH",vector=s.fsm==="VECTOR",t=y?.tag;
  const br=({21:1,22:2,23:3})[t]??0, mask=br?1<<(br-1):
    t===2?4:[3,11].includes(t)?3:[4,9,10,12,13,14,15,28].includes(t)?7:0;
  const taken=!!(br && (cnz(s.flags)&mask)), maskWE=br&&!taken?0:mask;
  const fsel=t===2?1:br?2:t===28?3:0;
  const aluFlags=((y?.carry??0)<<2)|((y?.result>>>31)<<1)|Number(y?.result===0);
  const fdata=[aluFlags,7,0,cnz(s.shadow)][fsel];
  if(maskWE) n.flags=flags((cnz(s.flags)&~maskWE)|(fdata&maskWE));
  const save=push||t===27, out=t===5, dec=push||[16,25,27].includes(t), inc=[17,26,28].includes(t);
  const vec=vector?1:t===30?2:0, spop=dec?1:inc?2:0;
  const sel=vec?3:spop, re=inc||!!vec||t===19, we=dec||t===20;
  const data=push?s.pc:y?.late?s.qb:y?.result;
  const bctl=(sel<<9)|(spop<<7)|(re<<6)|(we<<5)|(save<<4)|(out<<3)|(vec<<1)|Number(push);
  if(save) n.shadow={...s.flags};
  if(out) n.output=data;
  if(spop) n.sp=(s.sp+(dec?-1:1))>>>0;
  let request=null;
  if(we||re) {
    const address=[low(y?.base+y?.imm),low(s.sp),low(n.sp),vector?1:2+(y?.imm&1)][sel];
    const value=we?data:s.memory[address];
    if(we) {n.memory=s.memory.slice();n.memory[address]=data;}
    else n.qb=value;
    request=n.lastMemory={address,value,action:we?"write":"read"};
  }
  const mk=y?memoryKind(t):0;
  if(mk) n.E2M={...meta(y),rd:y.rd,result:y.result,mk,request};
  if(t===27) n.E1E2={...y,tag:30};
  if(t===27||s.fsm==="ENTER") n.active=true;
  if(t===28) n.active=false;
  return {taken,mask,maskWE,br,fsel,aluFlags,fdata,bctl,sel,spop,vec,re,we,out,save,data,request,mk};
}

function sequence(s,n,request,holdReq,stop,redirect) {
  const drain=drained(n)?"PUSH":"DRAIN";
  const resume=request?drain:"RUN";
  switch(s.fsm) {
    case "BOOT": n.fsm=resume;break;
    case "RUN": n.fsm=holdReq?"HOLD":resume;break;
    case "HOLD": n.fsm=stop?"HALTED":redirect?resume:"HOLD";break;
    case "DRAIN": n.fsm=stop?"HALTED":holdReq?"HOLD":drain;break;
    case "PUSH": n.fsm="VECTOR";break;
    case "VECTOR": n.fsm="ENTER";break;
    case "ENTER": n.fsm="RUN";break;
  }
  if(s.fsm==="ENTER"||stop) n.irqPending=false;
  else if(["BOOT","RUN","HOLD","DRAIN"].includes(s.fsm)) n.irqPending=request;
}

export function clock(s,irqPulse=false,stopAt) {
  const stats={...s.stats,cycles:s.stats.cycles+1};
  const n={...s,...empty,stats},w=s.MWB,m=s.E2M,x=s.DE1;
  if(w?.wk===2) {n.registers=s.registers.slice();n.registers[w.rd]=w.value;}
  const mval=m?.mk===3?s.qb:m?.result, memPC=m?.mk===4;
  if(m) n.MWB={...meta(m),rd:m.rd,value:mval,wk:[2,3].includes(m.mk)?2:1};
  const y=memPC?null:s.E1E2, intPush=y?.tag===27,stop=y?.tag===1;
  const ex2=execute2(s,n,y), taken=ex2.taken;
  if(y && ![8,27].includes(y.tag)) stats.retired++;
  if(stop) {stats.haltFetch=y.edge;stats.haltEX2=stats.cycles;}
  if(taken) stats.taken++;
  const kill=memPC||taken||intPush;
  if(kill && (s.FD||x||(memPC&&s.E1E2))) stats.flushes++;
  const ex1=x&&!kill?execute1(s,y,mval):null;
  if(ex1) {
    n.E1E2=ex1.slot;
    stats.late+=Number(ex1.A.late);
    stats.forwarded+=Number(!!ex1.A.pin)+Number(!!ex1.B.pin)+Number(ex1.A.late);
    if(x.tag===6) { n.inputIndex=Math.min(s.inputIndex+1,s.inputs.length-1);n.input=s.inputs[n.inputIndex]; }
  }
  const id=!kill&&s.FD&&["RUN","DRAIN"].includes(s.fsm)?decode(s):null;
  const issue=!!(id && id.slot.tag!==31 && !id.stall);
  const split=issue&&id.slot.tag===8,holdD=!!(split||id?.stall);
  if(id?.stall) stats.stalls++;
  if(issue) n.DE1=id.slot;
  if(holdD) n.FD=split?{...s.FD,secondSwap:true}:s.FD;
  const steer=issue&&id.ctl.jump,holdReq=issue&&id.ctl.hold;
  const eligible=irqPulse&&!s.active&&["BOOT","RUN","HOLD","DRAIN"].includes(s.fsm);
  const request=s.irqPending||eligible;
  const reload=memPC||s.fsm==="BOOT"||s.fsm==="ENTER";
  const reqSel=reload?3:taken?2:steer?1:0;
  const req=[s.pc,low(id?.slot.imm),y?.imm,s.qb][reqSel];
  const ordinary=(s.fsm==="RUN"||taken)&&!request&&!stop&&!intPush&&!holdD&&!holdReq;
  // The isolated walkthrough closes the instruction stream after its first word.
  const want=(reload?(s.fsm==="ENTER"||!request):ordinary) &&
    (!s.single || stats.cycles===1) && req!==stopAt;
  const conflict=want&&ex2.we&&ex2.request.address===low(req);
  const accept=want&&!conflict;
  if(conflict) stats.replays++;
  if(accept) {
    const word=s.memory[low(req)];
    n.FD={word,name:decodeInstruction(word,{allowReserved:true}).name,pc:req,edge:stats.cycles};
    n.pc=(req+1)>>>0;
  } else if(reqSel) n.pc=req;
  sequence(s,n,request,holdReq,stop,memPC||taken);
  return {s,next:n,w,m,mval,memPC,y,x,ex2,ex1,id,issue,split,holdD,holdReq,steer,
    kill,stop,intPush,taken,eligible,request,reload,reqSel,req,conflict,accept};
}

