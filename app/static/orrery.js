// Interactive 3D orrery: +/- 50 year slider, play/pause, modelled (tilted) elliptical orbits,
// traced paths, ecliptic plane, nodes, drop-lines, direction-of-travel arrows, spin axes with
// rotating equators, zoom, follow-a-planet, tiltable camera, and three views
// (all compressed, inner and outer true scale).
(() => {
  "use strict";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const R = 330;                                      // drawing radius in SVG units at zoom 1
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
  const ZOOM_MIN = 0.5, ZOOM_MAX = 200;
  const $ = (id) => document.getElementById(id);
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const f2 = (v) => v.toFixed(2);

  const svg = $("orrery"), slider = $("slider"), playBtn = $("play"), speedSel = $("speed");
  const dateEl = $("date"), eraEl = $("era"), orbitsSel = $("orbits"), tiltIn = $("tilt"), exagSel = $("exag");
  const followSel = $("follow");
  let data, orbitData, orbitYear, startMs, todayIdx, view = "all", playing = false, idx = 0, lastTs = 0;
  const cam = { tilt: DEFAULT_TILT * DEG, az: 0, zoom: 1, follow: "sun" };
  let exag = 1, staticQueued = false, spinLoop = false;
  const layers = {}, planetEls = {};
  let world;

  const el = (name, attrs, parent) => {
    const e = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  };

  // ---- projection ---------------------------------------------------------------------------

  // Rotate a direction by the camera: about the ecliptic pole (az), then tilt from top-down (0)
  // to edge-on (90 deg). Returns screen [x, y] (y down) and depth (positive = towards viewer).
  function rotate(X, Y, Z) {
    const ca = Math.cos(cam.az), sa = Math.sin(cam.az), ct = Math.cos(cam.tilt), st = Math.sin(cam.tilt);
    const x1 = X * ca - Y * sa, y1 = X * sa + Y * ca;
    return [x1, -(y1 * ct + Z * st), -y1 * st + Z * ct];
  }

  // Heliocentric J2000 ecliptic (x, y, z) in AU -> world coordinates (before zoom/follow).
  function project(x, y, z) {
    const zz = z * exag;
    const r = Math.hypot(x, y, zz);
    const s = r === 0 ? 0 : VIEWS[view].r(r) / r;
    const [sx, sy] = rotate(x * s, y * s, zz * s);
    return [sx, sy];
  }

  const visible = (name) => VIEWS[view].planets.includes(name);
  const dateAt = (i) => new Date(startMs + i * data.step_days * 86400000).toISOString().slice(0, 10);
  const showEllipses = () => ["ellipses", "both"].includes(orbitsSel.value);
  const showTrails = () => ["trails", "both"].includes(orbitsSel.value);
  const inv = () => `scale(${1 / cam.zoom})`;          // keeps markers a constant size on screen
  const grow = () => Math.min(3, Math.max(1, Math.sqrt(cam.zoom)));   // planets grow a little as you zoom in

  function pathFrom(xs, ys, zs, stride = 1) {
    let d = "";
    for (let i = 0; i < xs.length; i += stride) {
      const [px, py] = project(xs[i], ys[i], zs[i]);
      d += (d ? "L" : "M") + f2(px) + " " + f2(py);
    }
    return d;
  }

  // A marker group placed at world (x, y) that stays the same size on screen at any zoom.
  const marker = (x, y, parent) => el("g", { transform: `translate(${f2(x)} ${f2(y)}) ${inv()}` }, parent);

  // ---- scene ---------------------------------------------------------------------------------

  function buildScene() {
    svg.replaceChildren();
    for (const k of Object.keys(planetEls)) delete planetEls[k];
    world = el("g", { id: "world" }, svg);
    layers.plane = el("g", {}, world);
    layers.trails = el("g", {}, world);
    layers.ellipses = el("g", {}, world);
    layers.drops = el("g", {}, world);
    layers.sun = el("g", {}, world);
    el("circle", { cx: 0, cy: 0, r: VIEWS[view].sun * 2.4, class: "sun-glow" }, layers.sun);
    el("circle", { cx: 0, cy: 0, r: VIEWS[view].sun, fill: "#ffcc33" }, layers.sun);
    layers.planets = el("g", {}, world);
    for (const name of VIEWS[view].planets) {
      const g = el("g", {}, layers.planets);
      const size = SIZES[name] * (view === "all" ? 1 : 1.3);
      const spinG = el("g", {}, g);
      const equator = el("path", { class: "spin-equator" }, spinG);
      const axis = el("line", { class: "spin-axis" }, spinG);
      const pole = el("circle", { r: 1.8, class: "spin-pole" }, spinG);
      el("circle", { r: size, fill: data.colours[name] }, g);
      const spinFront = el("g", {}, g);                  // spin marker drawn over the planet
      const spinDot = el("circle", { r: 1.9, class: "spin-dot" }, spinFront);
      const travel = el("polygon", { points: "0,-3.6 7,0 0,3.6", class: "travel" }, g);
      const label = el("text", { class: "planet-label", dx: 10, dy: -8 }, g);
      if (VIEWS[view].labels(name)) label.textContent = cap(name);
      const hit = el("circle", { r: Math.max(size, 9), class: "planet-hit" }, g);   // easier hovering
      const tip = el("title", {}, hit);
      const drop = el("line", { class: "drop", stroke: data.colours[name] }, layers.drops);
      planetEls[name] = { g, size, tip, drop, travel, spinG, spinFront, equator, axis, pole, spinDot };
    }
    populateFollow();
    updateNotes();
    drawStatic();
  }

  function populateFollow() {
    const keep = visible(cam.follow) ? cam.follow : "sun";
    followSel.replaceChildren();
    for (const name of ["sun", ...VIEWS[view].planets]) {
      const o = document.createElement("option");
      o.value = name;
      o.textContent = name === "sun" ? "Sun (none)" : cap(name);
      followSel.appendChild(o);
    }
    cam.follow = keep;
    followSel.value = keep;
  }

  function updateNotes() {
    const k = exag > 1 ? ` · heights ×${exag} (not to scale)` : "";
    $("scale-note").textContent = VIEWS[view].note + k;
    $("tilt-val").textContent = Math.round(cam.tilt / DEG) + "°";
    $("zoom-val").textContent = "×" + (cam.zoom < 10 ? cam.zoom.toFixed(1) : Math.round(cam.zoom));
  }

  // Everything that changes only with camera, zoom, view or orbit data (not with the date).
  function drawStatic() {
    staticQueued = false;
    for (const k of ["plane", "trails", "ellipses"]) layers[k].replaceChildren();
    layers.sun.setAttribute("transform", inv());

    // Ecliptic plane (Earth's orbital plane) as a faint disc with the equinox axis.
    const rm = VIEWS[view].rmax, ring = [];
    for (let a = 0; a <= 360; a += 4) ring.push(project(rm * Math.cos(a * DEG), rm * Math.sin(a * DEG), 0));
    el("path", { d: "M" + ring.map((p) => p.map(f2).join(" ")).join("L") + "Z", class: "ecliptic" }, layers.plane);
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
        const pm = marker(px, py, layers.ellipses), am = marker(ax, ay, layers.ellipses);
        el("title", {}, el("circle", { r: 3, fill: colour }, pm)).textContent =
          `${cap(name)} perihelion ${o.perihelion_au.toFixed(3)} AU (e = ${o.e.toFixed(4)})`;
        el("title", {}, el("circle", { r: 3, fill: "none", stroke: colour, "stroke-width": 1.2 }, am))
          .textContent = `${cap(name)} aphelion ${o.aphelion_au.toFixed(3)} AU`;
        if (view !== "all") {
          el("text", { x: 5, y: 12, class: "apsis-label" }, pm).textContent = "P";
          el("text", { x: 5, y: 12, class: "apsis-label" }, am).textContent = "A";
        }
      }
      if (showNodes && name !== "earth") {          // Earth's orbit defines the ecliptic: no nodes
        const [nx, ny] = project(...o.ascending_node), [dx, dy] = project(...o.descending_node);
        el("line", { x1: nx, y1: ny, x2: dx, y2: dy, class: "node-line", stroke: colour }, layers.ellipses);
        const nm = marker(nx, ny, layers.ellipses), dm = marker(dx, dy, layers.ellipses);
        el("title", {}, el("polygon", { points: "0,-5 -4.5,3.5 4.5,3.5", fill: colour }, nm)).textContent =
          `${cap(name)} ascending node: crosses the ecliptic heading north (longitude ${o.node_lon_deg.toFixed(1)}°, inclination ${o.i_deg.toFixed(2)}°)`;
        el("title", {}, el("polygon", { points: "0,5 -4.5,-3.5 4.5,-3.5", fill: "none", stroke: colour, "stroke-width": 1.2 }, dm))
          .textContent = `${cap(name)} descending node: crosses the ecliptic heading south`;
        if (view !== "all") {
          el("text", { x: 6, y: -6, class: "apsis-label" }, nm).textContent = "AN";
          el("text", { x: 6, y: 14, class: "apsis-label" }, dm).textContent = "DN";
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
    $("spin-source").textContent = "Spin: NASA / IAU";
    $("spin-source").title = orbitData.spin_source;
    drawStatic();
    render();
  }

  // ---- per-frame drawing ---------------------------------------------------------------------

  // Visual spin rate (rev/s on screen): faster for faster rotators, compressed so Venus still moves.
  const spinRate = (hours) => Math.sign(hours) * 0.6 * Math.pow(24 / Math.abs(hours), 0.35);

  function drawSpin(name, ts) {
    const pe = planetEls[name];
    const on = $("spins").checked && orbitData;
    pe.spinG.setAttribute("visibility", on ? "visible" : "hidden");
    pe.spinFront.setAttribute("visibility", on ? "visible" : "hidden");
    if (!on) return;
    const s = orbitData.planets[name].spin;
    const p = s.pole;
    // Equator basis: u perpendicular to the pole and the ecliptic pole, v = p x u, so that
    // increasing angle runs counter-clockwise seen from the IAU north pole (prograde).
    let u = [-p[1], p[0], 0];
    let n = Math.hypot(...u);
    if (n < 1e-6) { u = [1, 0, 0]; n = 1; }
    u = u.map((c) => c / n);
    const v = [p[1] * u[2] - p[2] * u[1], p[2] * u[0] - p[0] * u[2], p[0] * u[1] - p[1] * u[0]];
    const rEq = pe.size * 1.7, rAx = pe.size * 2.3;
    let d = "";
    for (let a = 0; a <= 360; a += 12) {
      const c = Math.cos(a * DEG), sn = Math.sin(a * DEG);
      const [qx, qy] = rotate(c * u[0] + sn * v[0], c * u[1] + sn * v[1], c * u[2] + sn * v[2]);
      d += (d ? "L" : "M") + f2(qx * rEq) + " " + f2(qy * rEq);
    }
    pe.equator.setAttribute("d", d);
    const [ax, ay] = rotate(...p);
    pe.axis.setAttribute("x1", f2(-ax * rAx)); pe.axis.setAttribute("y1", f2(-ay * rAx));
    pe.axis.setAttribute("x2", f2(ax * rAx));  pe.axis.setAttribute("y2", f2(ay * rAx));
    pe.pole.setAttribute("cx", f2(ax * rAx));  pe.pole.setAttribute("cy", f2(ay * rAx));
    const phi = 2 * Math.PI * spinRate(s.period_hours) * (ts / 1000);
    const c = Math.cos(phi), sn = Math.sin(phi);
    const [mx, my, depth] = rotate(c * u[0] + sn * v[0], c * u[1] + sn * v[1], c * u[2] + sn * v[2]);
    pe.spinDot.setAttribute("cx", f2(mx * rEq)); pe.spinDot.setAttribute("cy", f2(my * rEq));
    pe.spinDot.setAttribute("opacity", depth >= 0 ? 1 : 0.35);      // dimmer behind the planet
  }

  function render(ts = performance.now()) {
    const i = Math.round(idx);
    const drops = $("drops").checked && cam.tilt > 2 * DEG;
    const arrows = $("arrows").checked;
    // Follow: keep the chosen body at the centre of the view.
    let fx = 0, fy = 0;
    if (cam.follow !== "sun" && visible(cam.follow)) {
      const fp = data.planets[cam.follow];
      [fx, fy] = project(fp.x[i], fp.y[i], fp.z[i]);
    }
    world.setAttribute("transform", `scale(${cam.zoom}) translate(${f2(-fx)} ${f2(-fy)})`);

    for (const [name, pe] of Object.entries(planetEls)) {
      const p = data.planets[name];
      const x = p.x[i], y = p.y[i], z = p.z[i];
      const [px, py] = project(x, y, z);
      pe.g.setAttribute("transform", `translate(${f2(px)} ${f2(py)}) scale(${grow() / cam.zoom})`);
      // Direction of travel: towards the next sample along the path.
      const j = Math.min(i + 1, p.x.length - 1), k = j === i ? i - 1 : i;
      const [ax, ay] = project(p.x[k], p.y[k], p.z[k]), [bx, by] = project(p.x[j], p.y[j], p.z[j]);
      const ang = Math.atan2(by - ay, bx - ax) / DEG;
      pe.travel.setAttribute("transform", `rotate(${ang.toFixed(1)}) translate(${pe.size + 4} 0)`);
      pe.travel.setAttribute("visibility", arrows ? "visible" : "hidden");
      drawSpin(name, ts);

      const lat = Math.atan2(z, Math.hypot(x, y)) / DEG;
      const dist = Math.hypot(x, y, z);
      let tip = `${cap(name)}: ecliptic latitude ${lat >= 0 ? "+" : ""}${lat.toFixed(2)}° ` +
        `(${z >= 0 ? "above" : "below"} the ecliptic by ${Math.abs(z).toFixed(3)} AU), ${dist.toFixed(3)} AU from the Sun`;
      if (orbitData) {
        const s = orbitData.planets[name].spin, h = Math.abs(s.period_hours);
        const period = h >= 48 ? `${(h / 24).toFixed(1)} days` : `${h.toFixed(2)} hours`;
        tip += `\nRotation: ${period}, ${s.retrograde ? "retrograde" : "prograde"}; axial tilt ${s.obliquity_deg}°` +
               "\n(on-screen spin speed is illustrative)";
      }
      pe.tip.textContent = tip;
      if (drops) {
        const [bx2, by2] = project(x, y, 0);
        pe.drop.setAttribute("x1", f2(px)); pe.drop.setAttribute("y1", f2(py));
        pe.drop.setAttribute("x2", f2(bx2)); pe.drop.setAttribute("y2", f2(by2));
        pe.drop.removeAttribute("visibility");
      } else {
        pe.drop.setAttribute("visibility", "hidden");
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

  // Keeps the spin markers turning even when the date is paused.
  function spinTick(ts) {
    if (!$("spins").checked) { spinLoop = false; return; }
    if (!playing) for (const name of Object.keys(planetEls)) drawSpin(name, ts);
    requestAnimationFrame(spinTick);
  }
  function startSpinLoop() {
    if (spinLoop) return;
    spinLoop = true;
    requestAnimationFrame(spinTick);
  }

  function tick(ts) {
    if (!playing) return;
    const dt = lastTs ? (ts - lastTs) / 1000 : 0;
    lastTs = ts;
    idx += (Number(speedSel.value) / data.step_days) * dt;
    if (idx >= data.count - 1) idx = 0;                  // loop back to the start
    render(ts);
    requestAnimationFrame(tick);
  }

  // ---- controls ------------------------------------------------------------------------------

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

  function setZoom(z) {
    cam.zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
    updateNotes();
    queueStatic();                                       // markers are re-sized for the new zoom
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
    svg.addEventListener("dblclick", () => { cam.az = 0; cam.zoom = 1; setTilt(DEFAULT_TILT); });
    svg.addEventListener("wheel", (e) => {
      e.preventDefault();
      setZoom(cam.zoom * Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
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
    orbitsSel.addEventListener("change", () => { drawStatic(); render(); });
    $("nodes").addEventListener("change", () => { drawStatic(); render(); });
    $("drops").addEventListener("change", () => render());
    $("arrows").addEventListener("change", () => render());
    $("spins").addEventListener("change", () => { render(); startSpinLoop(); });
    tiltIn.addEventListener("input", () => setTilt(Number(tiltIn.value)));
    exagSel.addEventListener("change", () => { exag = Number(exagSel.value); updateNotes(); queueStatic(); });
    followSel.addEventListener("change", () => { cam.follow = followSel.value; render(); });
    $("zoom-in").addEventListener("click", () => setZoom(cam.zoom * 1.5));
    $("zoom-out").addEventListener("click", () => setZoom(cam.zoom / 1.5));
    for (const k of Object.keys(VIEWS)) $(`zoom-${k}`).addEventListener("click", () => setView(k));
    document.addEventListener("keydown", (e) => {
      if (e.code === "Space" && e.target === document.body) { e.preventDefault(); setPlaying(!playing); }
    });
    enableDrag();

    buildScene();
    render();
    await loadOrbits(data.centre);
    startSpinLoop();
  }

  init().catch((err) => { $("loading").textContent = "Could not load positions: " + err.message; });
})();
