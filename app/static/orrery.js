// Interactive 3D orrery: +/- 50 year slider, play/pause, modelled (tilted) elliptical orbits,
// traced paths, ecliptic plane, nodes, drop-lines, latitude tooltips, tiltable camera, and three
// views (all compressed, inner and outer true scale).
(() => {
  "use strict";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const R = 330;                                      // drawing radius in SVG units
  const INNER = ["mercury", "venus", "earth", "mars"];
  const OUTER = ["jupiter", "saturn", "uranus", "neptune"];
  const SIZES = { mercury: 4, venus: 6, earth: 6, mars: 5, jupiter: 10, saturn: 9, uranus: 7, neptune: 7 };
  const VIEWS = {
    all:   { planets: [...INNER, ...OUTER], rmax: 31, sun: 9,
             note: "distances square-root compressed (orbit shapes distorted)",
             r: (au) => R * Math.sqrt(au / 31), labels: (n) => !INNER.includes(n) || n === "earth" },
    inner: { planets: INNER, rmax: 1.75, sun: 14, note: "true scale", r: (au) => R * (au / 1.75), labels: () => true },
    outer: { planets: OUTER, rmax: 31, sun: 6, note: "true scale", r: (au) => R * (au / 31), labels: () => true },
  };
  const DEFAULT_TILT = 25, REFETCH_YEARS = 10, DEG = Math.PI / 180;
  const $ = (id) => document.getElementById(id);
  const cap = (s) => s[0].toUpperCase() + s.slice(1);

  const svg = $("orrery"), slider = $("slider"), playBtn = $("play"), speedSel = $("speed");
  const dateEl = $("date"), eraEl = $("era"), orbitsSel = $("orbits"), tiltIn = $("tilt"), exagSel = $("exag");
  let data, orbitData, orbitYear, startMs, todayIdx, view = "all", playing = false, idx = 0, lastTs = 0;
  const cam = { tilt: DEFAULT_TILT * DEG, az: 0 };
  let exag = 1, staticQueued = false;
  const layers = {}, planetEls = {};

  const el = (name, attrs, parent) => {
    const e = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  };

  // Heliocentric J2000 ecliptic (x, y, z) in AU -> SVG (sx, sy).
  // Heights are multiplied by the exaggeration factor; distance is scaled per view; then the
  // camera rotates about the ecliptic pole (az) and tilts from top-down (0) to edge-on (90 deg).
  function project(x, y, z) {
    const zz = z * exag;
    const r = Math.hypot(x, y, zz);
    const s = r === 0 ? 0 : VIEWS[view].r(r) / r;
    const X = x * s, Y = y * s, Z = zz * s;
    const ca = Math.cos(cam.az), sa = Math.sin(cam.az), ct = Math.cos(cam.tilt), st = Math.sin(cam.tilt);
    const x1 = X * ca - Y * sa, y1 = X * sa + Y * ca;
    return [x1, -(y1 * ct + Z * st)];
  }

  const visible = (name) => VIEWS[view].planets.includes(name);
  const dateAt = (i) => new Date(startMs + i * data.step_days * 86400000).toISOString().slice(0, 10);
  const showEllipses = () => ["ellipses", "both"].includes(orbitsSel.value);
  const showTrails = () => ["trails", "both"].includes(orbitsSel.value);

  function pathFrom(xs, ys, zs, stride = 1) {
    let d = "";
    for (let i = 0; i < xs.length; i += stride) {
      const [px, py] = project(xs[i], ys[i], zs[i]);
      d += (d ? "L" : "M") + px.toFixed(1) + " " + py.toFixed(1);
    }
    return d;
  }

  function buildScene() {
    svg.replaceChildren();
    for (const k of Object.keys(planetEls)) delete planetEls[k];
    layers.plane = el("g", {}, svg);
    layers.trails = el("g", {}, svg);
    layers.ellipses = el("g", {}, svg);
    layers.drops = el("g", {}, svg);
    el("circle", { cx: 0, cy: 0, r: VIEWS[view].sun * 2.4, class: "sun-glow" }, svg);
    el("circle", { cx: 0, cy: 0, r: VIEWS[view].sun, fill: "#ffcc33" }, svg);
    layers.planets = el("g", {}, svg);
    for (const name of VIEWS[view].planets) {
      const g = el("g", {}, layers.planets);
      const size = SIZES[name] * (view === "all" ? 1 : 1.3);
      el("circle", { r: size, fill: data.colours[name] }, g);
      const label = el("text", { class: "planet-label", dx: 10, dy: -8 }, g);
      if (VIEWS[view].labels(name)) label.textContent = cap(name);
      const hit = el("circle", { r: Math.max(size, 9), class: "planet-hit" }, g);   // easier hovering
      const tip = el("title", {}, hit);
      const drop = el("line", { class: "drop", stroke: data.colours[name] }, layers.drops);
      planetEls[name] = { g, tip, drop };
    }
    updateNotes();
    drawStatic();
  }

  function updateNotes() {
    const k = exag > 1 ? ` · heights ×${exag} (not to scale)` : "";
    $("scale-note").textContent = VIEWS[view].note + k;
    $("tilt-val").textContent = Math.round(cam.tilt / DEG) + "°";
  }

  // Everything that only changes with camera, view or orbit data (not with the date).
  function drawStatic() {
    staticQueued = false;
    for (const k of ["plane", "trails", "ellipses"]) layers[k].replaceChildren();

    // Ecliptic plane (Earth's orbital plane) as a faint disc with the equinox axis.
    const rm = VIEWS[view].rmax, ring = [];
    for (let a = 0; a <= 360; a += 4) ring.push(project(rm * Math.cos(a * DEG), rm * Math.sin(a * DEG), 0));
    el("path", { d: "M" + ring.map((p) => p.map((v) => v.toFixed(1)).join(" ")).join("L") + "Z", class: "ecliptic" }, layers.plane);
    const [e1x, e1y] = project(rm, 0, 0), [e2x, e2y] = project(-rm, 0, 0);
    el("line", { x1: e1x, y1: e1y, x2: e2x, y2: e2y, class: "ecliptic-axis" }, layers.plane);
    el("title", {}, layers.plane).textContent = "Ecliptic plane (Earth's orbit); dashed line points to the March equinox";

    const showNodes = $("nodes").checked;
    for (const name of VIEWS[view].planets) {
      const colour = data.colours[name];
      if (showTrails()) {
        const { x, y, z } = data.planets[name];
        el("path", { d: pathFrom(x, y, z, OUTER.includes(name) ? 10 : 1), class: "trail", stroke: colour }, layers.trails);
      }
      if (!orbitData) continue;
      const o = orbitData.planets[name];
      if (showEllipses()) {
        el("path", { d: pathFrom(o.x, o.y, o.z) + "Z", class: "ellipse", stroke: colour }, layers.ellipses);
        const [px, py] = project(...o.perihelion), [ax, ay] = project(...o.aphelion);
        el("line", { x1: px, y1: py, x2: ax, y2: ay, class: "apsis-line", stroke: colour }, layers.ellipses);
        el("title", {}, el("circle", { cx: px, cy: py, r: 3, fill: colour }, layers.ellipses)).textContent =
          `${cap(name)} perihelion ${o.perihelion_au.toFixed(3)} AU (e = ${o.e.toFixed(4)})`;
        el("title", {}, el("circle", { cx: ax, cy: ay, r: 3, fill: "none", stroke: colour, "stroke-width": 1.2 }, layers.ellipses))
          .textContent = `${cap(name)} aphelion ${o.aphelion_au.toFixed(3)} AU`;
        if (view !== "all") {
          el("text", { x: px + 5, y: py + 12, class: "apsis-label" }, layers.ellipses).textContent = "P";
          el("text", { x: ax + 5, y: ay + 12, class: "apsis-label" }, layers.ellipses).textContent = "A";
        }
      }
      if (showNodes && name !== "earth") {          // Earth's orbit defines the ecliptic: no nodes
        const [nx, ny] = project(...o.ascending_node), [dx, dy] = project(...o.descending_node);
        el("line", { x1: nx, y1: ny, x2: dx, y2: dy, class: "node-line", stroke: colour }, layers.ellipses);
        const up = el("polygon", { points: `${nx},${ny - 5} ${nx - 4.5},${ny + 3.5} ${nx + 4.5},${ny + 3.5}`, fill: colour }, layers.ellipses);
        el("title", {}, up).textContent =
          `${cap(name)} ascending node: crosses the ecliptic heading north (longitude ${o.node_lon_deg.toFixed(1)}°, inclination ${o.i_deg.toFixed(2)}°)`;
        const down = el("polygon", { points: `${dx},${dy + 5} ${dx - 4.5},${dy - 3.5} ${dx + 4.5},${dy - 3.5}`,
                                     fill: "none", stroke: colour, "stroke-width": 1.2 }, layers.ellipses);
        el("title", {}, down).textContent = `${cap(name)} descending node: crosses the ecliptic heading south`;
        if (view !== "all") {
          el("text", { x: nx + 6, y: ny - 6, class: "apsis-label" }, layers.ellipses).textContent = "AN";
          el("text", { x: dx + 6, y: dy + 14, class: "apsis-label" }, layers.ellipses).textContent = "DN";
        }
      }
    }
  }

  function queueStatic() {
    if (staticQueued) return;
    staticQueued = true;
    requestAnimationFrame(() => { drawStatic(); render(); });
  }

  async function loadOrbits(isoDate) {
    const res = await fetch(`/api/orbits?date=${isoDate}`);
    if (!res.ok) return;
    orbitData = await res.json();
    orbitYear = Number(isoDate.slice(0, 4));
    $("orbit-source").textContent = "Orbits: JPL Keplerian mean elements";
    $("orbit-source").title = `${orbitData.source}; elements for ${orbitData.date}`;
    drawStatic();
  }

  function render() {
    const i = Math.round(idx);
    const drops = $("drops").checked && cam.tilt > 2 * DEG;
    for (const [name, { g, tip, drop }] of Object.entries(planetEls)) {
      const p = data.planets[name];
      const x = p.x[i], y = p.y[i], z = p.z[i];
      const [px, py] = project(x, y, z);
      g.setAttribute("transform", `translate(${px.toFixed(1)} ${py.toFixed(1)})`);
      const lat = Math.atan2(z, Math.hypot(x, y)) / DEG;
      const dist = Math.hypot(x, y, z);
      tip.textContent = `${cap(name)}: ecliptic latitude ${lat >= 0 ? "+" : ""}${lat.toFixed(2)}° ` +
        `(${z >= 0 ? "above" : "below"} the ecliptic by ${Math.abs(z).toFixed(3)} AU), ${dist.toFixed(3)} AU from the Sun`;
      if (drops) {
        const [bx, by] = project(x, y, 0);
        drop.setAttribute("x1", px.toFixed(1)); drop.setAttribute("y1", py.toFixed(1));
        drop.setAttribute("x2", bx.toFixed(1)); drop.setAttribute("y2", by.toFixed(1));
        drop.removeAttribute("visibility");
      } else {
        drop.setAttribute("visibility", "hidden");
      }
    }
    slider.value = i;
    const d = dateAt(i);
    dateEl.textContent = d;
    const delta = i - todayIdx;
    const [cls, text] = delta === 0 ? ["now", "today"] : delta < 0 ? ["past", "observed"] : ["future", "predicted"];
    eraEl.className = "era " + cls;
    eraEl.textContent = text;
    // Orbital elements drift slowly (perihelia and nodes precess): refresh every decade of travel.
    if (orbitYear !== undefined && Math.abs(Number(d.slice(0, 4)) - orbitYear) >= REFETCH_YEARS) {
      orbitYear = Number(d.slice(0, 4));                 // set first so only one request is in flight
      loadOrbits(d);
    }
  }

  function tick(ts) {
    if (!playing) return;
    const dt = lastTs ? (ts - lastTs) / 1000 : 0;
    lastTs = ts;
    idx += (Number(speedSel.value) / data.step_days) * dt;
    if (idx >= data.count - 1) idx = 0;                  // loop back to the start
    render();
    requestAnimationFrame(tick);
  }

  function setPlaying(on) {
    playing = on;
    playBtn.textContent = on ? "❚❚ Pause" : "▶ Play";
    playBtn.setAttribute("aria-pressed", String(on));
    if (on) { lastTs = 0; requestAnimationFrame(tick); }
  }

  function setView(v) {
    view = v;
    for (const k of Object.keys(VIEWS)) {
      $(`zoom-${k}`).classList.toggle("on", k === v);
      $(`zoom-${k}`).setAttribute("aria-pressed", String(k === v));
    }
    buildScene();
    render();
  }

  function setTilt(deg) {
    cam.tilt = Math.max(0, Math.min(90, deg)) * DEG;
    tiltIn.value = Math.round(cam.tilt / DEG);
    updateNotes();
    queueStatic();
  }

  function enableDrag() {
    let start = null;
    svg.addEventListener("pointerdown", (e) => {
      start = { x: e.clientX, y: e.clientY, az: cam.az, tilt: cam.tilt / DEG };
      svg.setPointerCapture(e.pointerId);
      svg.classList.add("dragging");
    });
    svg.addEventListener("pointermove", (e) => {
      if (!start) return;
      cam.az = start.az + (e.clientX - start.x) * 0.5 * DEG;     // horizontal drag spins about the pole
      setTilt(start.tilt + (e.clientY - start.y) * 0.4);         // vertical drag tilts the camera
    });
    const end = () => { start = null; svg.classList.remove("dragging"); };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
    svg.addEventListener("dblclick", () => { cam.az = 0; setTilt(DEFAULT_TILT); });
  }

  async function init() {
    const res = await fetch("/api/series?years=50&step_days=3");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
    startMs = Date.parse(data.start + "T00:00:00Z");
    todayIdx = data.centre_index;
    idx = todayIdx;
    slider.max = data.count - 1;
    $("tick-start").textContent = data.start.slice(0, 4);
    $("tick-end").textContent = dateAt(data.count - 1).slice(0, 4);
    if (data.clamped) $("tick-mid").textContent = "";
    $("source").textContent = `Positions: ${data.ephemeris}` +
      (data.clamped ? ` (range limited to ${data.coverage.start} to ${data.coverage.end})` : "");
    $("source").title = `Source: ${data.ephemeris_source}`;
    $("loading").hidden = true;

    slider.addEventListener("input", () => { idx = Number(slider.value); render(); });
    playBtn.addEventListener("click", () => setPlaying(!playing));
    $("today").addEventListener("click", () => { setPlaying(false); idx = todayIdx; render(); });
    orbitsSel.addEventListener("change", drawStatic);
    $("nodes").addEventListener("change", drawStatic);
    $("drops").addEventListener("change", render);
    tiltIn.addEventListener("input", () => setTilt(Number(tiltIn.value)));
    exagSel.addEventListener("change", () => { exag = Number(exagSel.value); updateNotes(); queueStatic(); });
    for (const k of Object.keys(VIEWS)) $(`zoom-${k}`).addEventListener("click", () => setView(k));
    document.addEventListener("keydown", (e) => {
      if (e.code === "Space" && e.target === document.body) { e.preventDefault(); setPlaying(!playing); }
    });
    enableDrag();

    buildScene();
    render();
    await loadOrbits(data.centre);
  }

  init().catch((err) => { $("loading").textContent = "Could not load positions: " + err.message; });
})();
