import {
  createProgramTrace, createTrace, examples, instructionLabel, pipelineRegisterFields, pipelineRegisters, stages,
} from "processor-trace";
import { programs } from "processor-programs";
import { SchematicViewport } from "processor-diagram";

const byId = id => document.getElementById(id);
const hex = (value, digits = 8) => "0x" + value.toString(16).toUpperCase().padStart(digits, "0");
const duration = 1680;
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const stageButtons = [];
const registerButtons = new Map();
const traces = new Map();
let trace;
let viewport;
let current = 0;
let fraction = 0;
let running = false;
let previousTime;
let animation;
let lastSnapshot;
let lastStep;
let renderedCycle;
let eventButtons = [];
let cycles = [];
let currentCycle;
let openRegister;

function textNode(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function updateZoom() {
  byId("zoom-value").textContent = viewport.zoomPercent() + "%";
}

function finished() {
  return fraction === 1 && current === trace.steps.length - 1;
}

function pause() {
  running = false;
  cancelAnimationFrame(animation);
  previousTime = undefined;
  byId("play-label").textContent = finished() ? "Play again" : "Play";
  byId("play").setAttribute("aria-pressed", "false");
}

function markChange(box, previous, value) {
  const changed = previous !== value;
  box.toggleAttribute("data-changed", changed);
  box.title = changed ? (previous ?? "—") + " → " + value : "";
  const note = box.querySelector(".change-note");
  if (changed && !note) box.querySelector("dt").append(textNode("span", "Changed from " + (previous ?? "no value"), "sr-only change-note"));
  else if (changed) note.textContent = "Changed from " + (previous ?? "no value");
  else note?.remove();
}

function stateValues(state) {
  const values = [["pc-state", "PC", hex(state.pc)]];
  for (const register of trace.activeRegisters) values.push(["register-" + register, "R" + register, hex(state.registers[register])]);
  if (trace.usesStack) values.push(["sp-state", "SP", hex(state.sp)]);
  if (trace.usesInput) values.push(["input-state", "IN", hex(state.input)]);
  if (trace.usesOutput) values.push(["output-state", "OUT", hex(state.output)]);
  if (state.lastMemory) {
    const { address, action, value } = state.lastMemory;
    values.push(["ram-state", "RAM[" + hex(address, 3) + "] · " + action, hex(value)]);
  }
  if (trace.showsShadow) {
    values.push(["shadow-state", "Shadow Z / N / C", ["Z", "N", "C"].map(flag => state.shadow[flag]).join(" / ")]);
  }
  if (trace.program || state.fsm !== "RUN" || trace.opcode === "HLT") values.push(["front-end-state", "Front end", state.fsm]);
  if (trace.program) values.push(["qb","QB",hex(state.qb)],["handler","Handler active",state.active?"1":"0"]);
  if (state.irqPending) values.push(["irq-pending-state", "IRQ pending", "1"]);
  return values;
}

function pipelineStatus(key, state, step, committed) {
  const slot = state[key];
  const action = step.slotActions?.[key];
  const instruction = slot ? instructionLabel(slot, key === "FD" && !slot.secondSwap) : "";
  if (action === "flushed" && !committed) return "Flush pending · " + instruction;
  if (action === "bubble") return committed ? "Bubble" : ["Bubble pending", instruction].filter(Boolean).join(" · ");
  if (action === "held" && slot) return "Held · " + instruction;
  return instruction || "Empty";
}

function renderRegisterFields(state, step, committed) {
  const panel = byId("register-detail");
  panel.hidden = !openRegister;
  if (!openRegister) return;
  const { key, label } = openRegister;
  byId("register-heading").textContent = label + " · " + openRegister.width + " bits";
  byId("register-time").textContent = "Cycle " + step.cycle + (committed ? " · after edge" : " · before edge");
  byId("register-status").textContent = pipelineStatus(key, state, step, committed);
  byId("register-fields").replaceChildren(...pipelineRegisterFields(key, state[key]).map(([name, value, hint]) => {
    const row = document.createElement("div");
    const field = textNode("dt", name);
    if (hint) field.append(textNode("small", hint));
    row.append(field, textNode("dd", value));
    return row;
  }));
}

function updatePipelineRegisters(state, step, committed) {
  for (const { key } of pipelineRegisters) {
    const badge = registerButtons.get(key);
    badge.classList.toggle("occupied", Boolean(state[key]));
    badge.toggleAttribute("data-changed",committed && step.before[key] !== state[key]);
    badge.dataset.action = step.slotActions?.[key] ?? "";
    badge.querySelector("small").textContent = pipelineStatus(key, state, step, committed);
  }
  renderRegisterFields(state, step, committed);
}

function updateState(state, step) {
  if (state === lastSnapshot && step === lastStep) return;
  lastSnapshot = state;
  lastStep = step;
  const committed = step.clockEdge && fraction === 1;
  const previous = committed ? new Map(stateValues(step.before).map(([id, label, value]) => [id, { label, value }])) : null;
  const edge = byId("state-edge");
  edge.textContent = committed ? "Cycle " + step.cycle + " committed" : "Before cycle " + step.cycle + " commits";
  edge.toggleAttribute("data-committed", committed);
  byId("state-values").replaceChildren(...stateValues(state).map(([id, label, value]) => {
    const box = document.createElement("div");
    const output = textNode("dd", value);
    output.id = id;
    box.append(textNode("dt", label), output);
    if (committed) {
      const prior = previous.get(id);
      markChange(box, prior?.label === label ? prior.value : undefined, value);
    }
    return box;
  }));
  for (const flag of ["Z", "N", "C"]) {
    const output = byId("flag-" + flag);
    const value = state.flags[flag];
    output.textContent = value;
    markChange(output.parentElement, committed ? step.before.flags[flag] : value, value);
  }
  if (trace.program) {
    const counters = {Retired:"retired",Stalls:"stalls",Forwards:"forwarded",Late:"late",Flushes:"flushes",Replays:"replays",Taken:"taken"};
    byId("metrics").replaceChildren(...Object.entries(counters).map(([label,key])=>{
      const item=textNode("span",label+" ");
      const count=textNode("b",String(state.stats[key]));
      count.toggleAttribute("data-changed",committed && state.stats[key]!==step.before.stats[key]);
      item.append(count);
      item.title=({forwarded:"Forwarded operands, including late data",late:"Loads forwarded to EX2",retired:"Surviving instructions counted in EX2",flushes:"Redirects that canceled occupied slots"})[key]??label;
      return item;
    }));
  }
  updatePipelineRegisters(state, step, committed);
}

function updateProgress() {
  const step = trace.steps[current];
  viewport.movePulses(reducedMotion.matches ? 1 : fraction);
  byId("step-progress").value = current + fraction;
  const { start, end, button } = cycles[step.cycle - 1];
  button.style.setProperty("--cycle-progress", (current - start + fraction) / (end - start + 1));
  updateState(fraction === 1 ? step.after : step.before, step);
  const status = finished() ? (trace.program ? trace.cycles+" cycles · done" : trace.opcode+" complete") : step.clockEdge && fraction === 1 ?
    "Clock edge committed" : "Cycle " + step.cycle + " of " + trace.cycles;
  if (byId("playback-status").textContent !== status) byId("playback-status").textContent = status;
}

function buildTimeline() {
  cycles = [];
  currentCycle = undefined;
  trace.steps.forEach((step, index) => {
    const cycle = cycles[step.cycle - 1];
    if (cycle) {
      cycle.end = index;
      return;
    }
    const button = textNode("button", String(step.cycle), "cycle-tick");
    button.type = "button";
    button.setAttribute("aria-label", "Cycle " + step.cycle);
    button.addEventListener("click", () => seek(index));
    cycles.push({ start: index, end: index, button });
  });
  const timeline = byId("cycle-timeline");
  timeline.replaceChildren(...cycles.map(cycle => cycle.button));
  timeline.scrollLeft = 0;
}

function renderTimeline(cycleNumber) {
  if (currentCycle === cycleNumber) return;
  currentCycle = cycleNumber;
  for (const [index, { button }] of cycles.entries()) {
    button.style.removeProperty("--cycle-progress");
    button.setAttribute("aria-current", index + 1 === cycleNumber ? "step" : "false");
    button.toggleAttribute("data-past", index + 1 < cycleNumber);
  }
  const active = cycles[cycleNumber - 1].button;
  const timeline = byId("cycle-timeline");
  const strip = timeline.getBoundingClientRect();
  const tick = active.getBoundingClientRect();
  if (tick.left < strip.left + 4) timeline.scrollLeft += tick.left - strip.left - 4;
  else if (tick.right > strip.right - 4) timeline.scrollLeft += tick.right - strip.right + 4;
}

function renderProgramListing() {
  const listing = byId("program-listing");
  listing.hidden = !trace.program;
  byId("metrics").hidden = !trace.program;
  byId("program-cycle").hidden = !trace.program;
  if (!trace.program) return;
  const items = trace.code.map(({ address, assembly, word }) => {
    const line = document.createElement("li");
    line.dataset.address = address;
    if(word!=null) line.dataset.word=word;
    line.append(textNode("code", hex(address, 3), "program-address"), textNode("code", assembly));
    return line;
  });
  if (trace.replacement) {
    const { address, assembly } = trace.replacement;
    const line = document.createElement("li");
    line.dataset.address = address;
    line.append(textNode("code", hex(address, 3), "program-address"),
      textNode("code", assembly), textNode("span", "After replay", "program-address"));
    items.push(line);
  }
  const instructions = byId("program-instructions");
  instructions.replaceChildren(...items);
  instructions.scrollTop = 0;
}

function renderProgramCycle(cycleSteps) {
  const activities = new Set(["ALUOp", "Load destination", "WB_Sel", "WriteAddr", "AddrSel",
    "MemRead / MemWrite", "Taken", "Next PC", "RESET.IN"]);
  byId("program-cycle").replaceChildren(...stages.map(stage => {
    const steps = cycleSteps.filter(step => step.key === stage.key);
    const cell = document.createElement("div");
    cell.dataset.stage = stage.key;
    const label = textNode("dt", stage.key);
    label.setAttribute("aria-label", stage.name);
    const instructions = [...new Set(steps.map(step => step.instruction).filter(Boolean))];
    const detail = textNode("dd", instructions.join(" / ") || "Idle");
    cell.toggleAttribute("data-idle", !steps.length);
    const notice = steps.find(step => step.hazard);
    const forwarding = steps.find(step => Object.values(step.forwarding ?? {}).some(input => input.pin));
    const notable = stage.key === "IF" ? steps[0] : steps.find(step => step.signals.some(([name]) => activities.has(name)));
    const forwarded = forwarding && Object.entries(forwarding.forwarding)
      .filter(([, input]) => input.pin).map(([operand, input]) => operand + " ← " + input.source).join(", ");
    const note = notice?.title ?? forwarded ?? notable?.title ?? steps[0]?.title;
    if (note) detail.append(textNode("small", note, "program-cycle-note"));
    cell.append(label, detail);
    return cell;
  }));
}

function renderStep() {
  const step = trace.steps[current];
  const { start, end } = cycles[step.cycle - 1];
  const cycleSteps = trace.steps.slice(start, end + 1);
  renderTimeline(step.cycle);
  if(trace.program) {
    const lines=byId("program-instructions");
    if(step.cycle===1 && current===0) {
      for(const item of lines.querySelectorAll("[data-word]"))
        item.lastElementChild.textContent=trace.code.find(row=>row.address===Number(item.dataset.address)).assembly;
    }
    const matches=step.pc==null?[]:[...lines.querySelectorAll('[data-address="'+(step.pc&4095)+'"]')];
    const currentLine=matches.at(-1);
    if(currentLine?.dataset.word) {
      const word=step.before.memory[step.pc&4095];
      currentLine.lastElementChild.textContent=Number(currentLine.dataset.word)===word ?
        trace.code.find(r=>r.address===(step.pc&4095)).assembly : step.instruction.split(" @")[0]+" · "+hex(word);
    }
    for(const line of lines.children) line.toggleAttribute("data-current",line===currentLine);
    if(currentLine) lines.scrollTop=currentLine.offsetTop-lines.offsetTop;
    else if(step.cycle===1) lines.scrollTop=0;
  }
  byId("step-heading").textContent = step.title;
  byId("step-description").textContent = step.detail;
  const showInstruction = trace.program || trace.opcode === "SWAP";
  const operation = byId("step-operation");
  byId("diagram-stage-name").textContent = step.key + " " + step.name;
  operation.textContent = step.instruction ?? "";
  operation.hidden = !operation.textContent;
  byId("step-location").textContent = step.key + " · " + (current - start + 1) + " of " + cycleSteps.length;
  byId("step-count").textContent = "Signal " + (current + 1) + " / " + trace.steps.length;
  byId("signals").replaceChildren(...step.signals.flatMap(([label, value]) => [textNode("dt", label), textNode("dd", value)]));
  inspectStep(step);
  byId("step-detail").scrollTop = 0;

  if (renderedCycle !== step.cycle) {
    if (trace.program) renderProgramCycle(cycleSteps);
    const overlapping = cycleSteps.some(item => item.key !== step.key);
    eventButtons = cycleSteps.map((item, position) => {
      const button = textNode("button", "", "trace-step");
      button.type = "button";
      const content = textNode("span", item.title);
      if (showInstruction && item.instruction && item.instruction !== cycleSteps[position - 1]?.instruction) {
        content.append(textNode("small", item.instruction, "trace-step-instruction"));
      }
      button.append(textNode("span", overlapping ? item.key : String(position + 1), "trace-step-key"), content);
      button.addEventListener("click", () => seek(start + position, true));
      return button;
    });
    byId("cycle-steps").replaceChildren(...eventButtons);
    renderedCycle = step.cycle;
  }
  eventButtons.forEach((button, index) => button.setAttribute("aria-current", start + index === current ? "step" : "false"));
  for (const cell of byId("program-cycle").children) {
    cell.toggleAttribute("data-active", cell.dataset.stage === step.key);
  }
  const eventList = byId("cycle-steps");
  const activeEvent = eventButtons[current - start];
  const listBounds = eventList.getBoundingClientRect();
  const eventBounds = activeEvent.getBoundingClientRect();
  if (eventBounds.top < listBounds.top) eventList.scrollTop += eventBounds.top - listBounds.top;
  else if (eventBounds.bottom > listBounds.bottom) eventList.scrollTop += eventBounds.bottom - listBounds.bottom;
  for (const [index, button] of stageButtons.entries()) {
    const key = stages[index].key;
    button.setAttribute("aria-current", key === step.key ? "step" : "false");
    button.classList.toggle("in-cycle", cycleSteps.some(item => item.key === key));
  }

  byId("previous").disabled = current === 0;
  byId("next").disabled = finished();
  byId("next-cycle").disabled = finished();
  byId("finish").disabled = finished();
  showSchematicStep(step);
  updateZoom();
  updateProgress();
}

function showSchematicStep(step = trace.steps[current]) {
  byId("schematic").classList.toggle("hazard",Boolean(step.hazard));
  viewport.showStep(step, byId("follow").checked);
}

function seek(index, completed = false) {
  current = Math.max(0, Math.min(trace.steps.length - 1, index));
  fraction = completed ? 1 : 0;
  pause();
  renderStep();
}

function selectTrace(name, variant = 0) {
  trace = traces.get(name)[variant];
  renderedCycle = undefined;
  lastSnapshot = undefined;
  lastStep = undefined;
  byId("instruction-encoding").hidden = Boolean(trace.program);
  byId("instruction-assembly").textContent = trace.name;
  byId("instruction-word").textContent = trace.program ? "" : hex(trace.instruction);
  renderProgramListing();
  byId("step-progress").max = trace.steps.length;
  if(byId("tabs").lastElementChild.getAttribute("aria-pressed")==="true") byId("tabs").firstElementChild.click();
  stageButtons.forEach((button,i)=>button.disabled=!trace.steps.some(step=>step.key===stages[i].key));
  buildTimeline();
  buildMatrix();
  seek(0);
}

function tick(time) {
  if (!running) return;
  const elapsed = previousTime === undefined ? 0 : Math.min(100, time - previousTime);
  previousTime = time;
  const stepDuration = duration + (trace.steps[current].phases - 1) * 265;
  fraction = Math.min(1, fraction + elapsed * Number(byId("speed").value) / stepDuration);
  updateProgress();
  if (fraction === 1) {
    if (finished()) {
      pause();
      renderStep();
      return;
    }
    current += 1;
    fraction = 0;
    renderStep();
  }
  animation = requestAnimationFrame(tick);
}

function play() {
  if (running) {
    pause();
    return;
  }
  if (finished()) seek(0);
  else if (fraction === 1) {
    current += 1;
    fraction = 0;
    renderStep();
  }
  running = true;
  byId("play-label").textContent = "Pause";
  byId("play").setAttribute("aria-pressed", "true");
  animation = requestAnimationFrame(tick);
}

function updateCaseOptions(name) {
  const selected = examples[name] ?? [];
  const picker = byId("example-select");
  picker.replaceChildren(...selected.map((item, index) => {
    const option = textNode("option", item.label ?? "Default");
    option.value = index;
    return option;
  }));
  picker.value = "0";
  byId("example-picker").hidden = selected.length < 2;
}

function buildMatrix() {
  const grid = byId("matrix");
  grid.replaceChildren();
  grid.hidden = !trace.program;
  if (!trace.program) return;
  grid.style.gridTemplateColumns = "135px repeat(" + cycles.length + ",minmax(58px,1fr))";
  grid.append(textNode("strong","Pipeline"));
  cycles.forEach((_,i)=>grid.append(textNode("span","C"+(i+1))));
  for (const el of grid.children) el.classList.add("matrix-header");
  const groups = new Map();
  trace.steps.forEach((step,index)=>{
    const key = step.edge ? step.instruction.replace(/ µ[12]/,"")+" · "+step.edge : step.instruction || "Sequence";
    if (!groups.has(key)) groups.set(key, cycles.map(()=>[]));
    groups.get(key)[step.cycle-1].push(index);
  });
  for (const [key,row] of groups) {
    grid.append(textNode("strong",key));
    row.forEach((indices,i)=>{
      if (!indices.length) return grid.append(textNode("span","·"));
      const hazard = indices.find(j=>trace.steps[j].hazard);
      const forward = indices.find(j=>Object.values(trace.steps[j].forwarding || {}).some(x=>x.pin));
      const target = hazard ?? forward ?? indices[0];
      const item = trace.steps[target];
      const label = item.hazard==="late-data" ? "QB ↗" : item.hazard==="fetch-replay" ? "RETRY" : hazard !== undefined && /stall|flush/i.test(item.title) ? item.title.match(/stall|flush/i)[0].toUpperCase() :
        [...new Set(indices.map(j=>trace.steps[j].key))].join("/") + (forward !== undefined ? " ↗" : "");
      const cell = textNode("button",label);
      cell.dataset.indices = indices.join(",");
      cell.classList.toggle("warning",hazard !== undefined || forward !== undefined);
      cell.title = key+" · Cycle "+(i+1)+" · "+item.title;
      cell.setAttribute("aria-label",cell.title);
      cell.onclick = ()=>seek(target,true);
      grid.append(cell);
    });
  }
}

function inspectStep(step) {
  const readings = byId("readings");
  readings.scrollTop=0;
  const heading = textNode("h3",step.title);
  const note = textNode("p",step.instruction || trace.name,"step-location");
  readings.replaceChildren(note,heading);
  const signals = byId("signals").cloneNode(true);
  signals.removeAttribute("id");
  readings.append(signals);
  const routes = step.routes;
  if (routes.length) {
    readings.append(textNode("h3","Propagation order"));
    for (const phase of [...new Set(routes.map(r=>r.phase))].sort((a,b)=>a-b)) {
      const list = routes.filter(r=>r.phase===phase);
      const row = textNode("div","Phase "+(phase+1),"phase-row");
      for (const kind of new Set(list.map(r=>r.kind))) {
        const count = list.filter(r=>r.kind===kind).length;
        row.append(textNode("span",count+" "+kind+" path"+(count===1?"":"s"),"kind-"+kind));
      }
      const nets = [...new Set(list.map(route=>viewport.inventory.cells[route.id].bus).filter(Boolean))];
      if(nets.length) row.append(textNode("code",nets.join(" · "),"net-list"));
      readings.append(row);
    }
  }
  for (const cell of byId("matrix").querySelectorAll("button")) {
    const active = cell.dataset.indices.split(",").includes(String(current));
    cell.setAttribute("aria-current",active ? "step" : "false");
    if (active) {
      const grid = byId("matrix");
      const left = cell.getBoundingClientRect().left - grid.getBoundingClientRect().left;
      if (left < 135) grid.scrollLeft += left-135;
      else if (left+cell.offsetWidth > grid.clientWidth) grid.scrollLeft += left+cell.offsetWidth-grid.clientWidth;
      if (cell.offsetTop < grid.scrollTop+26 || cell.offsetTop+cell.offsetHeight > grid.scrollTop+grid.clientHeight)
        grid.scrollTop = cell.offsetTop-26;
    }
  }
}

function setupWorkbench() {
  for (const [id,key] of Object.entries({next:"N",previous:"P","next-cycle":"C",play:"Space"})) {
    byId(id).title = byId(id).textContent.trim()+" ("+key+")";
  }
  byId("follow").parentElement.title = "Follow the active signal (G)";
  const inspector = document.querySelector(".inspect");
  const machine = document.querySelector(".machine-state");
  inspector.append(machine);
  const tabs = [...byId("tabs").children];
  tabs.forEach((btn,i)=>btn.onclick=()=>{
    tabs.forEach(t=>t.setAttribute("aria-pressed",String(t===btn)));
    inspector.dataset.view = btn.textContent;
    for (const el of inspector.querySelectorAll(".inspect-current,.cycle-detail")) el.hidden = i!==0;
    byId("readings").hidden = i!==1;
    machine.hidden = i<2;
    machine.querySelector(".pipeline-state").hidden = i!==2;
    machine.querySelector(".state-readout").hidden = i!==3;
    machine.querySelector("h2").textContent = i===2 ? "Pipeline registers" : "Machine state";
    machine.scrollTop = 0;
  });
  tabs[0].click();
  const theme = byId("theme");
  theme.onchange = ()=> {
    document.documentElement.dataset.theme = theme.value;
    try { localStorage.setItem("workbench-style",theme.value); } catch {}
  };
  try { theme.value = localStorage.getItem("workbench-style") || "Precision"; } catch {}
  theme.onchange();
  byId("colors").onclick = e=>{
    const original = byId("schematic").classList.toggle("original");
    e.currentTarget.setAttribute("aria-pressed",String(original));
  };
  byId("fullscreen").onclick = async ()=>{
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { byId("expand-diagram").click(); }
  };
  const picker = byId("instruction-select"), finder = byId("finder"), query = byId("query");
  query.oninput = ()=>{
    const results = [...picker.options].filter(o=>o.text.toLowerCase().includes(query.value.trim().toLowerCase()));
    byId("matches").replaceChildren(...results.map(o=>{
      const b = textNode("button",o.text);
      b.onclick = ()=>{picker.value=o.value; picker.dispatchEvent(new Event("change"));finder.close();};
      return b;
    }));
    if (!results.length) byId("matches").textContent="No matching walkthroughs";
  };
  byId("search").onclick = ()=>{query.value="";query.oninput();finder.showModal();query.focus();};
  byId("close").onclick = ()=>finder.close();
  query.onkeydown = e=>{if(e.key==="Enter") byId("matches").querySelector("button")?.click();};
  document.addEventListener("keydown",e=>{
    if (finder.open || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented || e.target.matches("input,select,textarea")) return;
    if(e.code==="Space" && e.target.matches("button")) return;
    const action = {Space:"play",Slash:"search",KeyF:"fullscreen",KeyN:"next",KeyP:"previous",KeyC:"next-cycle",End:"finish",KeyG:"follow"}[e.code];
    if (action) {e.preventDefault();byId(action).click();}
  });
}

function setupControls() {
  byId("expand-diagram").addEventListener("click", event => {
    const expanded = byId("workspace").classList.toggle("expanded");
    event.currentTarget.setAttribute("aria-pressed", String(expanded));
    event.currentTarget.setAttribute("aria-label", expanded ? "Restore layout" : "Expand schematic");
    event.currentTarget.textContent = expanded ? "Restore" : "Expand";
    if (byId("follow").checked) {
      showSchematicStep();
      updateZoom();
      updateProgress();
    }
  });
  const instruction = byId("instruction-select");
  const makeGroup = (label, choices) => {
    const group = document.createElement("optgroup");
    group.label = label;
    for (const [value, name] of choices) {
      const option = textNode("option", name);
      option.value = value;
      group.append(option);
    }
    return group;
  };
  instruction.replaceChildren(
    makeGroup("Instructions", Object.keys(examples).map(name => [name, name])),
    makeGroup("Static VHDL programs", Object.entries(programs).filter(([,p])=>p.rtl).map(([key,p])=>["program:"+key,p.name])),
    makeGroup("Hazards and sequences", Object.entries(programs).filter(([,p])=>!p.rtl).map(([key, program]) => ["program:" + key, program.name])),
  );
  instruction.value = "ADD";
  updateCaseOptions(instruction.value);
  instruction.addEventListener("change", () => {
    updateCaseOptions(instruction.value);
    selectTrace(instruction.value);
  });
  byId("example-select").addEventListener("change", event => selectTrace(instruction.value, Number(event.target.value)));
  for (const stage of stages) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "stage";
    button.setAttribute("aria-label", stage.key + " " + stage.name);
    button.append(textNode("span", stage.key, "stage-key"), textNode("span", stage.name, "stage-name"));
    button.addEventListener("click", () => seek(trace.steps.findIndex(step => step.key === stage.key)));
    stageButtons.push(button);
  }
  byId("stages").append(...stageButtons);
  for (const register of pipelineRegisters) {
    const { key, label } = register;
    const button = textNode("button", "", "register-toggle");
    button.type = "button";
    button.id = "slot-" + key.toLowerCase();
    button.setAttribute("aria-controls", "register-detail");
    button.setAttribute("aria-expanded", "false");
    button.append(textNode("strong", label), textNode("small", "Empty"));
    button.addEventListener("click", () => {
      const previous = openRegister;
      if (previous) registerButtons.get(previous.key).setAttribute("aria-expanded", "false");
      openRegister = previous === register ? undefined : register;
      if (openRegister) button.setAttribute("aria-expanded", "true");
      renderRegisterFields(lastSnapshot, lastStep, lastStep.clockEdge && fraction === 1);
      if (openRegister) byId("register-heading").scrollIntoView({ block: "nearest" });
    });
    registerButtons.set(key, button);
    byId("boundaries").append(button);
  }
  byId("play").addEventListener("click", play);
  byId("previous").addEventListener("click", () => seek(current - 1, true));
  byId("next").addEventListener("click", () => seek(current + 1, true));
  byId("next-cycle").addEventListener("click", () => {
    const next = cycles[trace.steps[current].cycle];
    seek(next?.start ?? trace.steps.length - 1, !next);
  });
  byId("cycle-timeline").addEventListener("keydown", event => {
    const selected = cycles.findIndex(cycle => cycle.button === event.target);
    if (selected < 0) return;
    const targets = { ArrowLeft: selected - 1, ArrowRight: selected + 1, Home: 0, End: cycles.length - 1 };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const cycle = cycles[Math.max(0, Math.min(cycles.length - 1, target))];
    seek(cycle.start);
    cycle.button.focus({ preventScroll: true });
  });
  byId("finish").addEventListener("click",()=>{
    seek(trace.steps.length-1,true);
    if(byId("workspace").classList.contains("expanded")) byId("expand-diagram").click();
    byId("tabs").lastElementChild.click();
    if(window.matchMedia("(max-width:960px)").matches)
      byId("tabs").scrollIntoView({block:"start"});
  });
  byId("restart").addEventListener("click", () => {
    byId("tabs").firstElementChild.click();
    seek(0);
  });
  byId("follow").addEventListener("change", () => {
    if (!byId("follow").checked) { byId("fit").click(); return; }
    showSchematicStep();
    updateProgress();
    updateZoom();
  });
  byId("zoom-in").addEventListener("click", () => viewport.zoom(0.8));
  byId("zoom-out").addEventListener("click", () => viewport.zoom(1.25));
  byId("fit").addEventListener("click", () => {
    byId("follow").checked = false;
    viewport.fit();
    updateZoom();
    updateProgress();
  });
}

async function getAssets() {
  const embedded = byId("schematic-assets");
  if (embedded) return JSON.parse(embedded.textContent);
  const [svg, map] = await Promise.all([fetch("./assets/processor.svg?v=t3s22-1"), fetch("./assets/schematic-inventory.json?v=t3s22-1")]);
  if (!svg.ok || !map.ok) throw new Error("The schematic or its wire map could not be loaded.");
  const [markup, inventory] = await Promise.all([svg.text(), map.json()]);
  return { markup, inventory };
}

async function initialize() {
  try {
    const { markup, inventory } = await getAssets();
    viewport = new SchematicViewport(byId("schematic"), markup, inventory, () => {
      byId("follow").checked = false;
      updateZoom();
      updateProgress();
    });
    viewport.refresh = ()=>{updateZoom();updateProgress();};
    const checkedRoutes = new Set();
    const checkedCells = new Set();
    for (const [name, presets] of Object.entries(examples)) {
      traces.set(name, presets.map((_, index) => createTrace(name, index)));
    }
    for (const [key, program] of Object.entries(programs)) {
      traces.set("program:" + key, [createProgramTrace(program)]);
    }
    for (const entry of traces.values()) {
      for (const item of entry) for (const step of item.steps) {
        for (const { id } of step.routes) {
          if (checkedRoutes.has(id)) continue;
          viewport.elementFor(id, true);
          checkedRoutes.add(id);
        }
        for (const id of step.cells) {
          if (checkedCells.has(id)) continue;
          viewport.elementFor(id);
          checkedCells.add(id);
        }
      }
    }
    setupControls();
    setupWorkbench();
    byId("workspace").inert = false;
    byId("instruction").inert = false;
    selectTrace("ADD");
  } catch (error) {
    byId("schematic").replaceChildren(textNode("p", error.message, "loading"));
    byId("playback-status").textContent = "Unable to load";
    console.error(error);
  }
}

initialize();


