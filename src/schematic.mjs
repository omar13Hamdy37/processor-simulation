const svgNS = "http://www.w3.org/2000/svg";

// Supplemental logical connections from the Phase 1 report. These are drawn on
// the animation layer and never modify the verified draw.io base diagram.
export const reportRoutes = {
  "collision-a": { d: "M 1587 1980 H 1500 V 1850 H 1400", label: "Report · address comparator", x: 1200, y: 1839 },
  "collision-b": { d: "M 1977 1850 V 1825 H 1460 V 1865 H 1400" },
  "collision-we": { d: "M 2287 1850 V 1810 H 1435 V 1880 H 1400" },
  "collision-hold": { d: "M 1400 1865 H 1000 V 1760 H 812 V 1415" },
  "irq-pc-write": { d: "M 677 840 H 705 V 1835 H 1877 V 1860", label: "Report · live PC → din_B", x: 1035, y: 1853 },
  "ex2-override": { d: "M 807 1405 H 847 V 1770 H 3777 V 450 H 3907", label: "Report · FSM override", x: 2800, y: 1758 },
  "pipeline-empty": { d: "M 5607 1540 V 1790 H 820 V 1425 H 807", label: "Report · pipeline occupancy → FSM", x: 2580, y: 1811 },
  "redirect-kill": { d: "M 5407 780 H 5480 V 1695 H 4610 V 1330", label: "Report · EX2 side-effect inhibit", x: 4635, y: 1681 },
};

function svgElement(name, attributes) {
  const node = document.createElementNS(svgNS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

// Draw.io exports absolute M/L segments with occasional C crossover arcs.
// Split only a straight segment at the actual origin of its branch.
export function splitWire(bus, branch, before) {
  const origin = /^M ([-.0-9]+) ([-.0-9]+)/.exec(branch);
  if (!origin) throw new Error("Missing branch origin");
  const [, x, y] = origin;
  const between = (a, b, n) => Math.min(a, b) < +n && +n < Math.max(a, b);
  let previous;
  for (const point of bus.matchAll(/([ML]) ([-.0-9]+) ([-.0-9]+)/g)) {
    if (previous && point[1] === "L" && previous.index + previous[0].length + 1 === point.index) {
      const horizontal = previous[3] === y && point[3] === y && between(previous[2], point[2], x);
      const vertical = previous[2] === x && point[2] === x && between(previous[3], point[3], y);
      if (horizontal || vertical) {
        return before ? bus.slice(0, point.index) + "L " + x + " " + y : origin[0] + " " + bus.slice(point.index);
      }
    }
    previous = point;
  }
  throw new Error("No bus segment at " + origin[0]);
}

export class SchematicViewport {
  constructor(host, markup, inventory, onNavigate) {
    this.host = host;
    this.inventory = inventory;
    this.onNavigate = onNavigate;
    const parsed = new DOMParser().parseFromString(markup, "image/svg+xml");
    if (parsed.documentElement.namespaceURI !== svgNS || parsed.querySelector("parsererror")) {
      throw new Error("The schematic SVG could not be loaded.");
    }
    this.svg = document.importNode(parsed.documentElement, true);
    this.svg.classList.add("processor-schematic");
    this.svg.setAttribute("role", "img");
    this.svg.setAttribute("aria-label", "Team 3 processor schematic with six pipeline stages");
    this.base = inventory.svg.viewBox;
    this.reportLayer = svgElement("g", { "pointer-events": "none", "aria-hidden": "true", opacity: "0" });
    for (const [id, route] of Object.entries(reportRoutes)) {
      this.reportLayer.append(svgElement("path", { d: route.d, fill: "none", "data-report-wire": id }));
    }
    this.svg.append(this.reportLayer);
    this.overlay = svgElement("g", { "pointer-events": "none", "aria-hidden": "true", "data-simulation-overlay": "" });
    this.svg.append(this.overlay);
    this.svg.querySelector(":scope > g").id = "architecture-layer";
    this.map = svgElement("svg",{viewBox:this.base.join(" "),class:"minimap","aria-hidden":"true"});
    this.frame = svgElement("rect",{fill:"#66baff33",stroke:"#91d0ff","stroke-width":45});
    this.map.append(svgElement("use",{href:"#architecture-layer"}),this.frame);
    this.map.addEventListener("pointerdown",e=>{
      e.stopPropagation();
      const p = new DOMPoint(e.clientX,e.clientY).matrixTransform(this.map.getScreenCTM().inverse());
      const [,,w,h]=this.box;
      this.setBox([p.x-w/2,p.y-h/2,w,h]);
      this.onNavigate();
    });
    this.host.replaceChildren(this.svg,this.map);
    this.resize = new ResizeObserver(()=>this.positionMap());
    this.resize.observe(host);
    this.fit();
    this.connectPanAndZoom();
  }

  // Prefer a corner clear of the active paths and highlighted components.
  positionMap() {
    if (this.map.style.display === "none") return;
    const view = this.host.getBoundingClientRect();
    const {width,height} = this.map.getBoundingClientRect();
    const subjects = [...this.overlay.querySelectorAll(".signal-focus,.active-wire")]
      .map(el=>el.getBoundingClientRect());
    let best = Infinity;
    for (const left of [false,true]) for (const top of [false,true]) {
      const x = left ? view.left+12 : view.right-width-12;
      const y = top ? view.top+12 : view.bottom-height-12;
      const score = subjects.reduce((sum,r)=>sum +
        Math.max(0,Math.min(x+width,r.right+6)-Math.max(x,r.left-6)) *
        Math.max(0,Math.min(y+height,r.bottom+6)-Math.max(y,r.top-6)),0);
      if (score>=best) continue;
      best = score;
      this.map.style.inset = (top?"12px auto auto ":"auto auto 12px ") + (left?"12px":"auto");
      if(!left) this.map.style.right="12px";
    }
  }

  glide(target) {
    if(matchMedia("(prefers-reduced-motion: reduce)").matches) return this.setBox(target);
    const from = this.box, start = performance.now();
    const frame = now=>{
      const t = Math.min(1,Math.max(0,(now-start)/320));
      this.gliding = true;
      this.setBox(target.map((v,i)=>from[i]+(v-from[i])*t*t*(3-2*t)));
      this.gliding = false;
      this.refresh?.();
      if(t<1) this.camera=requestAnimationFrame(frame);
      else {this.camera = undefined;this.positionMap();}
    };
    cancelAnimationFrame(this.camera);
    this.camera=requestAnimationFrame(frame);
  }

  setBox(box) {
    cancelAnimationFrame(this.camera);
    this.map.style.display = box[2] < this.base[2]*.92 ? "block" : "none";
    ["x","y","width","height"].forEach((name,i)=>this.frame.setAttribute(name,box[i]));
    this.camera = undefined;
    this.box = box;
    this.svg.setAttribute("viewBox", box.join(" "));
    this.host.dataset.zoom = this.zoomPercent();
    if (!this.gliding) this.positionMap();
  }

  zoomPercent() {
    return Math.round(this.base[2] / this.box[2] * 100);
  }

  fit() {
    this.setBox([...this.base]);
  }

  center() {
    const [x, y, width, height] = this.box;
    return new DOMPoint(x + width / 2, y + height / 2);
  }

  screenPoint(clientX, clientY) {
    const point = new DOMPoint(clientX, clientY);
    return point.matrixTransform(this.svg.getScreenCTM().inverse());
  }

  zoom(factor, anchor = this.center()) {
    const [x, y, width, height] = this.box;
    const nextWidth = Math.max(this.base[2] / 18, Math.min(this.base[2] * 1.3, width * factor));
    const ratio = nextWidth / width;
    this.setBox([anchor.x + (x - anchor.x) * ratio, anchor.y + (y - anchor.y) * ratio, nextWidth, height * ratio]);
    this.onNavigate();
  }

  connectPanAndZoom() {
    this.host.addEventListener("wheel", event => {
      event.preventDefault();
      this.zoom(Math.exp(Math.sign(event.deltaY) * 0.14), this.screenPoint(event.clientX, event.clientY));
    }, { passive: false });

    this.host.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      const start = this.screenPoint(event.clientX, event.clientY);
      this.pan = { start, box: [...this.box], matrix: this.svg.getScreenCTM().inverse(), id: event.pointerId };
      this.host.setPointerCapture(event.pointerId);
      this.host.classList.add("panning");
    });

    this.host.addEventListener("pointermove", event => {
      if (this.pan?.id !== event.pointerId) return;
      const { start, box, matrix } = this.pan;
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix);
      if (point.x === start.x && point.y === start.y) return;
      this.setBox([box[0] + start.x - point.x, box[1] + start.y - point.y, box[2], box[3]]);
      this.onNavigate();
    });

    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      this.host.addEventListener(type, event => {
        if (this.pan?.id !== event.pointerId) return;
        this.pan = null;
        this.host.classList.remove("panning");
      });
    }

    this.host.addEventListener("keydown", event => {
      const offset = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (offset) {
        event.preventDefault();
        const [x, y, width, height] = this.box;
        this.setBox([x + offset[0] * width / 14, y + offset[1] * height / 14, width, height]);
        this.onNavigate();
      }
      if (event.key === "+" || event.key === "=") this.zoom(0.8);
      if (event.key === "-") this.zoom(1.25);
    });
  }

  elementFor(id, isRoute = false) {
    if (isRoute && id.startsWith("report:")) {
      const path = this.reportLayer.querySelector('[data-report-wire="' + id.slice(7) + '"]');
      if (!path) throw new Error("Report connection unknown: " + id);
      return path;
    }
    const record = this.inventory.cells[id];
    const selector = isRoute ? record?.route?.selector : record?.svgSelector;
    const element = selector && this.svg.querySelector(selector);
    if (!element) throw new Error("Schematic target could not be found: " + id);
    return element;
  }

  relativeMatrix(element) {
    return this.svg.getScreenCTM().inverse().multiply(element.getScreenCTM());
  }

  bounds(elements) {
    const points = elements.flatMap(element => {
      const { x, y, width, height } = element.getBBox();
      const matrix = this.relativeMatrix(element);
      return [[0, 0], [width, 0], [0, height], [width, height]].map(([dx, dy]) =>
        new DOMPoint(x + dx, y + dy).matrixTransform(matrix));
    });
    return {
      x1: Math.min(...points.map(point => point.x)),
      y1: Math.min(...points.map(point => point.y)),
      x2: Math.max(...points.map(point => point.x)),
      y2: Math.max(...points.map(point => point.y)),
    };
  }

  cellGraphics(wrapper) {
    // Draw.io's label foreignObjects fill the SVG for clipping purposes.
    // The cell's own geometries give the true on-diagram highlight bounds.
    return [...wrapper.querySelectorAll("rect, path, ellipse, polygon, image")]
      .filter(node => node.closest("[data-cell-id]") === wrapper &&
        !node.closest("foreignObject, clipPath, defs") &&
        node.getBBox().width && node.getBBox().height);
  }

  showStep(step, follow) {
    this.overlay.replaceChildren();
    this.overlay.classList.toggle("latching",Boolean(step.clockEdge) || /latch|write back/i.test(step.title));
    this.pulses = [];
    this.phases = step.phases;
    const labelLayer = svgElement("g", { "data-wire-labels": "" });
    const subjects = [];
    for (const id of step.cells) {
      const shapes = this.cellGraphics(this.elementFor(id));
      if (!shapes.length) continue;
      subjects.push(...shapes);
      const { x1, y1, x2, y2 } = this.bounds(shapes);
      const outline = svgElement("rect", {
        x: x1 - 4, y: y1 - 4, width: x2 - x1 + 8, height: y2 - y1 + 8,
        rx: 2, class: "signal-focus",
      });
      this.overlay.append(outline);
    }
    for (const route of step.routes) {
      const { id, kind, endAt, phase } = route;
      const source = this.elementFor(id, true);
      const matrix = this.relativeMatrix(source);
      const transform = "matrix(" + [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f].join(" ") + ")";
      const group = svgElement("g", { transform, class: "animated-route " + kind, "data-route": id, "data-phase": phase });
      const nativePath = source.getAttribute("d");
      // Trim shared-wire taps and the ReadAddrB overshoot without changing the SVG.
      let d = endAt ? nativePath.replace(/L [-.0-9]+ [-.0-9]+ L [-.0-9]+ [-.0-9]+$/, "L " + endAt.join(" ")) : nativePath;
      if (endAt && d === nativePath) throw new Error("Unable to trim the animated route: " + id);
      const tap = route.until ?? route.from;
      if (tap) {
        const branch = this.elementFor(tap, true).getAttribute("d");
        d = splitWire(d, branch, Boolean(route.until));
      }
      const line = svgElement("path", { d, class: "active-wire" });
      const head = svgElement("circle", { r: 0, class: "pulse-head" });
      const halo = svgElement("circle", { r: 0, class: "pulse-halo" });
      const trail = svgElement("path",{d,class:"trail",pathLength:1,"stroke-dasharray":"1 1"});
      group.append(line,trail, halo, head);
      if (kind === "report") {
        const annotation = reportRoutes[id.slice(7)];
        if (annotation.label) {
          const label = svgElement("text", { x: annotation.x, y: annotation.y, class: "report-wire-label" });
          label.textContent = annotation.label;
          group.append(label);
          subjects.push(label);
        }
      }
      this.overlay.append(group);
      subjects.push(line);
      const label = route.label ?
        svgElement("text", { class: "wire-label", "text-anchor": "middle", "data-wire-label": id }) : null;
      if (label) {
        label.textContent = route.label;
        labelLayer.append(label);
      }
      this.pulses.push({ source: line, trail, length: line.getTotalLength(), group, phase, halo, head, matrix, label });
    }
    this.overlay.append(labelLayer);
    if (follow && subjects.length) this.focus(subjects);
    else this.positionMap();
  }

  movePulses(progress) {
    const radius = Math.max(4, Math.min(19, this.box[2] / 235));
    this.overlay.classList.toggle("arrived",progress>=.95);
    const time = progress * this.phases;
    const fontSize = this.pulses.some(pulse => pulse.label) ? 12 / this.svg.getScreenCTM().a : 0;
    const labels = [];
    for (const { source, trail, length, group, phase, head, halo, matrix, label } of this.pulses) {
      const active = time >= phase;
      group.style.display = active ? "" : "none";
      if (label) label.style.display = "none";
      if (!active) continue;
      const localProgress = Math.min(1, time - phase);
      trail.setAttribute("stroke-dashoffset",1-localProgress);
      group.classList.toggle("landed",localProgress>=.98);
      const point = source.getPointAtLength(length * localProgress);
      for (const [dot, size] of [[halo, radius * 1.9], [head, radius * 0.78]]) {
        dot.setAttribute("cx", point.x);
        dot.setAttribute("cy", point.y);
        dot.setAttribute("r", size);
      }
      if (label) {
        const anchor = new DOMPoint(point.x, point.y).matrixTransform(matrix);
        this.placeLabel(label, anchor, fontSize, radius, labels);
      }
    }
  }

  placeLabel(label, point, size, radius, labels) {
    const [left, top, width, height] = this.box;
    const right = left + width;
    const bottom = top + height;
    if (point.x < left || point.x > right || point.y < top || point.y > bottom) return;
    const lineHeight = size * 1.21;
    const half = Math.min(width / 2 - 2, size * (label.textContent.length * .31 + .4));
    const x = Math.max(left + half, Math.min(right - half, point.x));
    const gap = Math.max(radius * 1.2, size * .5);
    let y = Math.max(top + size * 1.1, point.y - gap);
    const overlaps = baseline => labels.some(box => baseline < box.y + box.height &&
      baseline + lineHeight > box.y && Math.abs(box.x - x) < box.half + half);
    while (overlaps(y)) y += lineHeight;
    if (y > bottom - size * .3) return;
    label.setAttribute("x", x);
    label.setAttribute("y", y);
    label.setAttribute("font-size", size);
    label.setAttribute("stroke-width", size * .36);
    label.style.display = "";
    labels.push({ x, y, half, height: lineHeight });
  }

  focus(elements) {
    const { x1, y1, x2, y2 } = this.bounds(elements);
    const aspect = this.host.clientWidth / this.host.clientHeight || 2.4;
    const width = Math.max(850, x2 - x1 + 200, (y2 - y1 + 180) * aspect);
    const height = width / aspect;
    if (width >= this.base[2] * 0.97 && height >= this.base[3] * 0.97) {
      this.fit();
      return;
    }
    this.glide([(x1 + x2 - width) / 2, (y1 + y2 - height) / 2, width, height]);
  }
}


