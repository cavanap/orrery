// Interactive orrery: +/- 50 year slider, play/pause, modelled elliptical orbits,
// traced paths, jump to today, and three views (all compressed, inner and outer true scale).
(() => {
  "use strict";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const R = 330;                                      // drawing radius in SVG units
  const INNER = ["mercury", "venus", "earth", "mars"];
  const OUTER = ["jupiter", "saturn", "uranus", "neptune"];
  const SIZES = { mercury: 4, venus: 6, earth: 6, mars: 5, jupiter: 10, saturn: 9, uranus: 7, neptune: 7 };
  const VIEWS = {
    all:   { planets: [...INNER, ...OUTER], note: "distances square-root compressed (orbit shapes distorted)",
             r: (au) => R * Math.sqrt(au / 31), sun: 9, labels: (n) => !INNER.includes(n) || n === "earth" },
    inner: { planets: INNER, note: "true scale", r: (au) => R * (au / 1.75), sun: 14, labels: () => true },
    outer: { planets: OUTER, note: "true scale", r: (au) => R * (au / 31), sun: 6, labels: () => true },
  };
  const REFETCH_YEARS = 10;                           // refresh orbital elements as the date moves
  const $ = (id) => document.getElementById(id);

  const svg = $("orrery"), slider = $("slider"), playBtn = $("play"), speedSel = $("speed");
  const dateEl = $("date"), eraEl = $("era"), orbitsSel = $("orbits");
  let data, orbitData, orbitYear, startMs, todayIdx, view = "all", playing = false, idx = 0, lastTs = 0;
  const layers = {}, planetEls = {}, trailCache = {};

  const el = (name, attrs, parent) => {
    const e = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  };

  // Map heliocentric (x, y) AU to SVG coordinates for the current view.
  function project(x, y) {
    const r = Math.hypot(x, y);
    if (r === 0) return [0, 0];
    const rr = VIEWS[view].r(r);
    return [(x / r) * rr, -(y / r) * rr];
  }

  const visible = (name) => VIEWS[view].planets.includes(name);
  const dateAt = (i) => new Date(startMs + i * data.step_days * 86400000).toISOString().slice(0, 10);
  const showEllipses = () => ["ellipses", "both"].includes(orbitsSel.value);
  const showTrails = () => ["trails", "both"].includes(orbitsSel.value);

  function buildScene() {
    svg.replaceChildren();
    for (const k of Object.keys(planetEls)) delete planetEls[k];
    layers.trails = el("g", {}, svg);
    layers.ellipses = el("g", {}, svg);
    el("circle", { cx: 0, cy: 0, r: VIEWS[view].sun * 2.4, class: "sun-glow" }, svg);
    el("circle", { cx: 0, cy: 0, r: VIEWS[view].sun, fill: "#ffcc33" }, svg);
    layers.planets = el("g", {}, svg);
    for (const name of VIEWS[view].planets) {
      const g = el("g", {}, layers.planets);
      el("circle", { r: SIZES[name] * (view === "all" ? 1 : 1.3), fill: data.colours[name] }, g);
      const label = el("text", { class: "planet-label", dx: 10, dy: -8 }, g);
      if (VIEWS[view].labels(name)) label.textContent = name[0].toUpperCase() + name.slice(1);
      planetEls[name] = { g };
    }
    $("scale-note").textContent = VIEWS[view].note;
    drawOrbits();
  }

  function pathFrom(xs, ys, stride = 1) {
    let d = "";
    for (let i = 0; i < xs.length; i += stride) {
      const [px, py] = project(xs[i], ys[i]);
      d += (d ? "L" : "M") + px.toFixed(1) + " " + py.toFixed(1);
    }
    return d;
  }

  function trailPath(name) {
    const key = `${view}:${name}`;
    if (!trailCache[key]) {
      const { x, y } = data.planets[name];
      trailCache[key] = pathFrom(x, y, OUTER.includes(name) ? 10 : 1);   // outer planets move slowly
    }
    return trailCache[key];
  }

  function drawOrbits() {
    layers.trails.replaceChildren();
    layers.ellipses.replaceChildren();
    for (const name of VIEWS[view].planets) {
      const colour = data.colours[name];
      if (showTrails()) el("path", { d: trailPath(name), class: "trail", stroke: colour }, layers.trails);
      if (showEllipses() && orbitData) {
        const o = orbitData.planets[name];
        el("path", { d: pathFrom(o.x, o.y) + "Z", class: "ellipse", stroke: colour }, layers.ellipses);
        const [px, py] = project(...o.perihelion);
        const [ax, ay] = project(...o.aphelion);
        el("line", { x1: px, y1: py, x2: ax, y2: ay, class: "apsis-line", stroke: colour }, layers.ellipses);
        const peri = el("circle", { cx: px, cy: py, r: 3, fill: colour }, layers.ellipses);
        const aph = el("circle", { cx: ax, cy: ay, r: 3, fill: "none", stroke: colour, "stroke-width": 1.2 }, layers.ellipses);
        el("title", {}, peri).textContent =
          `${name} perihelion ${o.perihelion_au.toFixed(3)} AU (e = ${o.e.toFixed(4)})`;
        el("title", {}, aph).textContent = `${name} aphelion ${o.aphelion_au.toFixed(3)} AU`;
        if (view !== "all") {
          el("text", { x: px + 5, y: py + 12, class: "apsis-label" }, layers.ellipses).textContent = "P";
          el("text", { x: ax + 5, y: ay + 12, class: "apsis-label" }, layers.ellipses).textContent = "A";
        }
      }
    }
  }

  async function loadOrbits(isoDate) {
    const res = await fetch(`/api/orbits?date=${isoDate}`);
    if (!res.ok) return;
    orbitData = await res.json();
    orbitYear = Number(isoDate.slice(0, 4));
    $("orbit-source").textContent = "Orbits: JPL Keplerian mean elements";
    $("orbit-source").title = `${orbitData.source}; elements for ${orbitData.date}`;
    drawOrbits();
  }

  function render() {
    const i = Math.round(idx);
    for (const [name, { g }] of Object.entries(planetEls)) {
      const p = data.planets[name];
      const [px, py] = project(p.x[i], p.y[i]);
      g.setAttribute("transform", `translate(${px.toFixed(1)} ${py.toFixed(1)})`);
    }
    slider.value = i;
    const d = dateAt(i);
    dateEl.textContent = d;
    const delta = i - todayIdx;
    const [cls, text] = delta === 0 ? ["now", "today"] : delta < 0 ? ["past", "observed"] : ["future", "predicted"];
    eraEl.className = "era " + cls;
    eraEl.textContent = text;
    // Orbital elements drift slowly (perihelia precess): refresh the ellipses every decade of travel.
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
    orbitsSel.addEventListener("change", drawOrbits);
    for (const k of Object.keys(VIEWS)) $(`zoom-${k}`).addEventListener("click", () => setView(k));
    document.addEventListener("keydown", (e) => {
      if (e.code === "Space" && e.target === document.body) { e.preventDefault(); setPlaying(!playing); }
    });

    buildScene();
    render();
    await loadOrbits(data.centre);
  }

  init().catch((err) => { $("loading").textContent = "Could not load positions: " + err.message; });
})();
