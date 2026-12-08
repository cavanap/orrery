// Interactive orrery: slider over +/- 50 years, play/pause, trails, today, zoom.
(() => {
  "use strict";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const R = 330;                                      // drawing radius in SVG units
  const INNER = ["mercury", "venus", "earth", "mars"];
  const SIZES = { mercury: 4, venus: 6, earth: 6, mars: 5, jupiter: 10, saturn: 9, uranus: 7, neptune: 7 };
  const $ = (id) => document.getElementById(id);

  const svg = $("orrery"), slider = $("slider"), playBtn = $("play"), speedSel = $("speed");
  const dateEl = $("date"), eraEl = $("era"), trailsBox = $("trails");
  let data, startMs, todayIdx, mode = "all", playing = false, idx = 0, lastTs = 0;
  const layers = {}, planetEls = {}, trailCache = {};

  const el = (name, attrs, parent) => {
    const e = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  };

  // Map heliocentric (x, y) AU to SVG coordinates for the current zoom mode.
  function project(x, y) {
    const r = Math.hypot(x, y);
    if (r === 0) return [0, 0];
    const rr = mode === "all" ? R * Math.sqrt(r / 31) : R * (r / 1.75);
    return [(x / r) * rr, -(y / r) * rr];
  }

  const visible = (name) => mode === "all" || INNER.includes(name);

  function dateAt(i) {
    return new Date(startMs + i * data.step_days * 86400000).toISOString().slice(0, 10);
  }

  function buildScene() {
    svg.replaceChildren();
    layers.rings = el("g", {}, svg);
    layers.trails = el("g", {}, svg);
    el("circle", { cx: 0, cy: 0, r: 22, class: "sun-glow" }, svg);
    el("circle", { cx: 0, cy: 0, r: mode === "all" ? 9 : 14, fill: "#ffcc33" }, svg);
    layers.planets = el("g", {}, svg);
    for (const name of Object.keys(data.planets)) {
      if (!visible(name)) continue;
      const g = el("g", {}, layers.planets);
      const dot = el("circle", { r: SIZES[name] * (mode === "inner" ? 1.3 : 1), fill: data.colours[name] }, g);
      const label = el("text", { class: "planet-label", dx: 10, dy: -8 }, g);
      // In the all-planets view the inner orbits are crowded: label only Earth there.
      if (mode === "inner" || !INNER.includes(name) || name === "earth") {
        label.textContent = name[0].toUpperCase() + name.slice(1);
      }
      planetEls[name] = { g, dot, label };
    }
    drawTrails();
  }

  function trailPath(name) {
    const key = `${mode}:${name}`;
    if (!trailCache[key]) {
      const { x, y } = data.planets[name];
      // Outer planets move slowly: thin the points to keep the path light.
      const stride = ["jupiter", "saturn", "uranus", "neptune"].includes(name) ? 10 : 1;
      let d = "";
      for (let i = 0; i < x.length; i += stride) {
        const [px, py] = project(x[i], y[i]);
        d += (d ? "L" : "M") + px.toFixed(1) + " " + py.toFixed(1);
      }
      trailCache[key] = d;
    }
    return trailCache[key];
  }

  function drawTrails() {
    layers.trails.replaceChildren();
    layers.rings.replaceChildren();
    for (const name of Object.keys(data.planets)) {
      if (!visible(name)) continue;
      if (trailsBox.checked) {
        el("path", { d: trailPath(name), class: "trail", stroke: data.colours[name] }, layers.trails);
      } else {
        // Without trails, show a faint ring at the planet's mean distance for orientation.
        const { x, y } = data.planets[name];
        let sum = 0;
        for (let i = 0; i < x.length; i++) sum += Math.hypot(x[i], y[i]);
        const [rr] = project(sum / x.length, 0);
        el("circle", { cx: 0, cy: 0, r: rr.toFixed(1), class: "orbit-ring" }, layers.rings);
      }
    }
  }

  function render() {
    const i = Math.round(idx);
    for (const [name, { g }] of Object.entries(planetEls)) {
      if (!g.isConnected) continue;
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
  }

  function tick(ts) {
    if (!playing) return;
    const dt = lastTs ? (ts - lastTs) / 1000 : 0;
    lastTs = ts;
    idx += (Number(speedSel.value) / data.step_days) * dt;
    if (idx >= data.count - 1) { idx = 0; }               // loop back to the start
    render();
    requestAnimationFrame(tick);
  }

  function setPlaying(on) {
    playing = on;
    playBtn.textContent = on ? "❚❚ Pause" : "▶ Play";
    playBtn.setAttribute("aria-pressed", String(on));
    if (on) { lastTs = 0; requestAnimationFrame(tick); }
  }

  function setMode(m) {
    mode = m;
    for (const [id, val] of [["zoom-all", "all"], ["zoom-inner", "inner"]]) {
      $(id).classList.toggle("on", m === val);
      $(id).setAttribute("aria-pressed", String(m === val));
    }
    for (const k of Object.keys(planetEls)) delete planetEls[k];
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
    $("source").textContent = `Ephemeris: ${data.ephemeris}` +
      (data.clamped ? ` (range limited to ${data.coverage.start} to ${data.coverage.end})` : "");
    $("source").title = `Source: ${data.ephemeris_source}`;
    $("loading").hidden = true;

    slider.addEventListener("input", () => { idx = Number(slider.value); render(); });
    playBtn.addEventListener("click", () => setPlaying(!playing));
    $("today").addEventListener("click", () => { setPlaying(false); idx = todayIdx; render(); });
    trailsBox.addEventListener("change", drawTrails);
    $("zoom-all").addEventListener("click", () => setMode("all"));
    $("zoom-inner").addEventListener("click", () => setMode("inner"));
    document.addEventListener("keydown", (e) => {
      if (e.code === "Space" && e.target === document.body) { e.preventDefault(); setPlaying(!playing); }
    });

    buildScene();
    render();
  }

  init().catch((err) => { $("loading").textContent = "Could not load positions: " + err.message; });
})();
