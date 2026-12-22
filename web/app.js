// Keep these in sync with pipeline/config.py
const ROI = { south: 46.0, north: 60.5, west: -145.0, east: -122.0 };
const STATION_PAPA = { name: "Ocean Station Papa", lat: 50.1, lon: -144.9 };

// No Mapbox access token, and no third-party basemap tiles at all: just
// a plain background plus the coastline + satellite data layers added
// below. MapLibre GL JS is the open-source Mapbox GL JS v1 fork, used
// here purely as the WebGL map engine.
const map = new maplibregl.Map({
  container: "map",
  style: {
    version: 8,
    sources: {},
    // Only needed for the shellfish harvest area layer's text labels - MapLibre has no
    // built-in fonts, so symbol layers need a glyphs (SDF font tile)
    // source. This is MapLibre's own free, tokenless demo font server.
    glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",
    layers: [
      { id: "ocean-bg", type: "background", paint: { "background-color": "#0a1420" } },
    ],
  },
  center: [(ROI.west + ROI.east) / 2, (ROI.south + ROI.north) / 2],
  zoom: 4.3,
});

map.addControl(new maplibregl.NavigationControl(), "top-right");

map.on("load", async () => {
  // Coastline goes in first, underneath the chlorophyll overlay - it
  // reads through wherever the satellite data is transparent (land,
  // cloud/no-data gaps) and gives a precise reference line regardless.
  await loadCoastline();

  new maplibregl.Marker({ color: "#f2c744" })
    .setLngLat([STATION_PAPA.lon, STATION_PAPA.lat])
    .setPopup(
      new maplibregl.Popup({ offset: 12 }).setHTML(
        `<strong>${STATION_PAPA.name}</strong><br/>${STATION_PAPA.lat}&deg; N, ${Math.abs(STATION_PAPA.lon)}&deg; W<br/>western edge of HABdash ROI`
      )
    )
    .addTo(map);

  await loadComposite();
  await loadPFMA();
  await loadAquaculture();
  await loadOutfalls();
  await loadContaminants();
  updateScaleBar();
});

map.on("move", updateScaleBar);
map.on("zoom", updateScaleBar);

async function loadCoastline() {
  try {
    const res = await fetch(`data/coastline.geojson?_=${Date.now()}`);
    if (!res.ok) throw new Error("no coastline file");
    const geojson = await res.json();
    map.addSource("coastline", { type: "geojson", data: geojson });
    map.addLayer({
      id: "coastline-fill",
      type: "fill",
      source: "coastline",
      paint: { "fill-color": "#3a3f3a", "fill-opacity": 0.9 },
    });
    map.addLayer({
      id: "coastline-line",
      type: "line",
      source: "coastline",
      paint: { "line-color": "#8fa0b3", "line-width": 0.75 },
    });
  } catch (err) {
    console.warn("coastline not available:", err);
  }
}

// True-to-scale 125m radius in pixels at any zoom/latitude: meters-per-
// pixel in Web Mercator is 156543.03392 * cos(lat) / 2^zoom, so pixel
// radius = 125 / that. MapLibre only allows a ["zoom"] expression as the
// direct input to "interpolate"/"step", not nested inside arbitrary
// math - so build an explicit stop at every integer zoom (each one a
// per-feature data-expression using the feature's own lat) rather than
// one formula mixing zoom and lat together.
const METERS_PER_PIXEL_AT_ZOOM0 = 156543.03392;
const DEG2RAD = Math.PI / 180;
const RADIUS_METERS = 125;

function buildRadiusPixelsExpr(radiusMeters, maxZoom = 22) {
  const expr = ["interpolate", ["exponential", 2], ["zoom"]];
  for (let z = 0; z <= maxZoom; z++) {
    expr.push(z);
    expr.push([
      "/",
      radiusMeters * Math.pow(2, z),
      ["*", METERS_PER_PIXEL_AT_ZOOM0, ["cos", ["*", ["get", "lat"], DEG2RAD]]],
    ]);
  }
  return expr;
}
const radiusPixelsExpr = buildRadiusPixelsExpr(RADIUS_METERS);

const OUTFALL_RADIUS_METERS = 300;
const outfallRadiusPixelsExpr = buildRadiusPixelsExpr(OUTFALL_RADIUS_METERS);

async function loadAquaculture() {
  try {
    const res = await fetch(`data/aquaculture.geojson?_=${Date.now()}`);
    if (!res.ok) throw new Error("no aquaculture file");
    const geojson = await res.json();
    map.addSource("aquaculture", { type: "geojson", data: geojson });

    map.addLayer({
      id: "aquaculture-radius",
      type: "circle",
      source: "aquaculture",
      paint: {
        "circle-radius": radiusPixelsExpr,
        "circle-color": "#e63946",
        "circle-opacity": 0.25,
        "circle-stroke-width": 0,
      },
    });
    map.addLayer({
      id: "aquaculture-dot",
      type: "circle",
      source: "aquaculture",
      paint: {
        "circle-radius": 4,
        "circle-color": "#e63946",
        "circle-opacity": 1,
        "circle-stroke-width": 1,
        "circle-stroke-color": "#ffffff",
      },
    });

    const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false });
    map.on("mouseenter", "aquaculture-dot", () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", "aquaculture-dot", () => {
      map.getCanvas().style.cursor = "";
      popup.remove();
    });
    map.on("mousemove", "aquaculture-dot", (e) => {
      const p = e.features[0].properties;
      const unitLine = p.management_unit ? `<br/>${p.management_unit}` : "";
      popup
        .setLngLat(e.lngLat)
        .setHTML(
          `<strong>${p.facility_name}</strong> (${p.facility_type})<br/>` +
          `${p.licence_holder}<br/>` +
          `<em>${p.species}</em>${unitLine}`
        )
        .addTo(map);
    });
  } catch (err) {
    console.warn("aquaculture facilities not available:", err);
  }
}

// Subareas only render once zoomed in - at the dashboard's initial
// view (zoom 4.3, the whole coast), ~500 subarea boundaries and labels
// would be unreadable clutter.
const PFMA_SUBAREA_MINZOOM = 8;

async function loadPFMA() {
  try {
    const res = await fetch(`data/pfma_subareas.geojson?_=${Date.now()}`);
    if (!res.ok) throw new Error("no PFMA subarea file");
    const geojson = await res.json();
    map.addSource("pfma-subareas", { type: "geojson", data: geojson });

    map.addLayer({
      id: "pfma-subarea-line",
      type: "line",
      source: "pfma-subareas",
      minzoom: PFMA_SUBAREA_MINZOOM,
      paint: { "line-color": "#6fa8c9", "line-width": 1, "line-opacity": 0.75 },
    });
    map.addLayer({
      id: "pfma-subarea-label",
      type: "symbol",
      source: "pfma-subareas",
      minzoom: PFMA_SUBAREA_MINZOOM,
      layout: {
        "text-field": ["get", "label"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 11,
      },
      paint: {
        "text-color": "#d7ecf7",
        "text-halo-color": "#10141a",
        "text-halo-width": 1.2,
      },
    });
  } catch (err) {
    console.warn("PFMA subareas not available:", err);
  }
}

async function loadOutfalls() {
  try {
    const res = await fetch(`data/outfalls.geojson?_=${Date.now()}`);
    if (!res.ok) throw new Error("no outfalls file");
    const geojson = await res.json();
    map.addSource("outfalls", { type: "geojson", data: geojson });

    map.addLayer({
      id: "outfalls-radius",
      type: "circle",
      source: "outfalls",
      paint: {
        "circle-radius": outfallRadiusPixelsExpr,
        "circle-color": "#6b4226",
        "circle-opacity": 0.25,
        "circle-stroke-width": 0,
      },
    });
    map.addLayer({
      id: "outfalls-dot",
      type: "circle",
      source: "outfalls",
      paint: {
        "circle-radius": 4,
        "circle-color": "#6b4226",
        "circle-opacity": 1,
        "circle-stroke-width": 1,
        "circle-stroke-color": "#ffffff",
      },
    });

    const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false });
    map.on("mouseenter", "outfalls-dot", () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", "outfalls-dot", () => {
      map.getCanvas().style.cursor = "";
      popup.remove();
    });
    map.on("mousemove", "outfalls-dot", (e) => {
      const p = e.features[0].properties;
      const volumeLine = p.avg_daily_volume_m3
        ? `<br/>${p.avg_daily_volume_m3} m&sup3;/day avg`
        : "";
      const waterBodyLine = p.water_body ? `<br/><em>${p.water_body}</em>` : "";
      popup
        .setLngLat(e.lngLat)
        .setHTML(
          `<strong>${p.system_name}</strong> (${p.city})<br/>` +
          `${p.owner}${volumeLine}${waterBodyLine}`
        )
        .addTo(map);
    });
  } catch (err) {
    console.warn("sanitary outfalls not available:", err);
  }
}

// Public-domain biohazard trefoil (Wikimedia Commons "Biohazard_symbol.svg" -
// "ineligible for copyright, consists entirely of ... common property").
// Recolored per status by swapping in `color` for its fill/stroke, then
// rasterized onto a small dark badge (via canvas, not MapLibre's SDF icon
// support) so a single non-SDF image gives an exact white/red render.
function biohazardSvgDataUrl(color) {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-26 -28 52 52">' +
    '<defs><clipPath id="b"><circle cy="-15" r="9.5"/><circle cy="-15" r="9.5" transform="rotate(120)"/>' +
    '<circle cy="-15" r="9.5" transform="rotate(240)"/></clipPath>' +
    '<mask id="a" width="60" height="60" x="-30" y="-30" maskUnits="userSpaceOnUse">' +
    '<path fill="#fff" d="M-27-27h54v54h-54z"/><path d="M2-23v-4h-4v4M-.5-6v4h1v-4"/><circle cy="-15" r="10.5"/>' +
    '<g transform="rotate(120)"><path d="M2-23v-4h-4v4M-.5-6v4h1v-4"/><circle cy="-15" r="10.5"/></g>' +
    '<g transform="rotate(240)"><path d="M2-23v-4h-4v4M-.5-6v4h1v-4"/><circle cy="-15" r="10.5"/></g>' +
    '<circle r="3"/></mask></defs>' +
    `<g mask="url(#a)" fill="${color}"><circle cy="-11" r="15"/><circle cy="-11" r="15" transform="rotate(120)"/>` +
    `<circle cy="-11" r="15" transform="rotate(240)"/></g>` +
    `<circle r="11.75" fill="none" stroke="${color}" stroke-width="3.5" clip-path="url(#b)"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// Legend swatches reuse this same SVG (not the rasterized map-icon
// badge) so the color is pixel-identical to what's drawn on the map.
const belowLimitSwatch = document.getElementById("swatch-below-limit");
if (belowLimitSwatch) belowLimitSwatch.style.backgroundImage = `url("${biohazardSvgDataUrl("#ffffff")}")`;
const aboveLimitSwatch = document.getElementById("swatch-above-limit");
if (aboveLimitSwatch) aboveLimitSwatch.style.backgroundImage = `url("${biohazardSvgDataUrl("#e63946")}")`;

async function makeBiohazardIcon(color, size = 48) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2 - 1.5, 0, 2 * Math.PI);
  ctx.fillStyle = "#10141a";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = color;
  ctx.stroke();

  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = biohazardSvgDataUrl(color);
  });
  const pad = size * 0.16;
  ctx.drawImage(img, pad, pad, size - 2 * pad, size - 2 * pad);
  return ctx.getImageData(0, 0, size, size);
}

// Three ids the UI's sub-tabs cover - only "ecoli" currently has a
// fetch script/data file behind it (see pipeline/fetch_contaminants.py).
// Keep labels/units in sync with CONTAMINANT_THRESHOLDS in
// pipeline/config.py - duplicated here since psp/asp have no GeoJSON of
// their own yet to read a unit back out of (ecoli's legend caption uses
// the loaded data's own "unit" field instead, see loadContaminants).
const CONTAMINANT_TABS = ["ecoli", "psp", "asp"];
const CONTAMINANT_LABELS = { ecoli: "E. coli", psp: "PSP Biotoxin", asp: "ASP Toxin" };
const CONTAMINANT_UNITS = { ecoli: "Most Probable Number per 100 mL", psp: "µg/100g", asp: "ppm" };
let activeContaminantTab = "ecoli";

function drawTimeSeries(canvas, series, limit, unit) {
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const padL = 40, padR = 8, padT = 10, padB = 18;
  const plotW = W - padL - padR, plotH = H - padT - padB;

  const toTime = (iso) => new Date(`${iso}T00:00:00Z`).getTime();
  const times = series.map((s) => toTime(s[0]));
  const minX = Math.min(...times), maxX = Math.max(...times);
  const maxVal = Math.max(limit, ...series.map((s) => s[1]));
  // Log scale - concentrations here span orders of magnitude (1 to
  // 2500+ MPN/100mL), a linear axis would flatten everything near zero.
  const logMax = Math.log10(Math.max(maxVal, 10)) * 1.08;

  const xPos = (t) => padL + (maxX === minX ? plotW / 2 : ((t - minX) / (maxX - minX)) * plotW);
  const yPos = (v) => padT + plotH - (Math.log10(Math.max(v, 1)) / logMax) * plotH;

  ctx.strokeStyle = "#3a4452";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, padT);
  ctx.lineTo(padL, padT + plotH);
  ctx.lineTo(padL + plotW, padT + plotH);
  ctx.stroke();

  ctx.setLineDash([4, 3]);
  ctx.strokeStyle = "#e63946";
  const ly = yPos(limit);
  ctx.beginPath();
  ctx.moveTo(padL, ly);
  ctx.lineTo(padL + plotW, ly);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.strokeStyle = "#6fa8c9";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  series.forEach((s, i) => {
    const x = xPos(toTime(s[0]));
    const y = yPos(s[1]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  series.forEach((s) => {
    const x = xPos(toTime(s[0]));
    const y = yPos(s[1]);
    ctx.fillStyle = s[1] > limit ? "#ff6b6b" : "#d7ecf7";
    ctx.beginPath();
    ctx.arc(x, y, 2, 0, 2 * Math.PI);
    ctx.fill();
  });

  ctx.fillStyle = "#9fb0c3";
  ctx.font = "9px sans-serif";
  ctx.textAlign = "right";
  for (let p = 0; Math.pow(10, p) <= Math.pow(10, Math.ceil(logMax)); p++) {
    const v = Math.pow(10, p);
    const y = yPos(v);
    if (y < padT - 2 || y > padT + plotH + 2) continue;
    ctx.fillText(String(v), padL - 4, y + 3);
  }

  if (unit) {
    ctx.save();
    ctx.translate(9, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.fillStyle = "#9fb0c3";
    ctx.font = "9px sans-serif";
    ctx.fillText(unit, 0, 0);
    ctx.restore();
  }

  ctx.textAlign = "left";
  const fmt = (t) => new Date(t).toLocaleDateString(undefined, { year: "numeric", month: "short" });
  ctx.fillText(fmt(minX), padL, padT + plotH + 14);
  ctx.textAlign = "right";
  ctx.fillText(fmt(maxX), padL + plotW, padT + plotH + 14);
  ctx.textAlign = "left";
}

function showContaminantPopup(feature) {
  const props = feature.properties;
  // GeoJSON-source features serialize non-primitive property values to
  // JSON strings when they come back through a MapLibre event, so the
  // nested `contaminants` object (unlike the flat has_<id>/status fields
  // set in loadContaminants) needs parsing back out here.
  const contaminants =
    typeof props.contaminants === "string" ? JSON.parse(props.contaminants) : props.contaminants;
  const available = CONTAMINANT_TABS.filter((id) => contaminants[id]);
  const initial = available.includes(activeContaminantTab) ? activeContaminantTab : available[0];

  const container = document.createElement("div");
  container.className = "contaminant-popup";

  const title = document.createElement("h3");
  title.textContent = `Site ${props.site}`;
  container.appendChild(title);

  const sector = document.createElement("div");
  sector.className = "muted";
  sector.textContent = `Sector ${props.sector}`;
  container.appendChild(sector);

  let select = null;
  if (available.length > 1) {
    select = document.createElement("select");
    available.forEach((id) => {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = contaminants[id].label;
      if (id === initial) opt.selected = true;
      select.appendChild(opt);
    });
    container.appendChild(select);
  }

  const canvas = document.createElement("canvas");
  canvas.width = 260;
  canvas.height = 140;
  container.appendChild(canvas);

  const reading = document.createElement("div");
  container.appendChild(reading);

  function render(id) {
    const c = contaminants[id];
    drawTimeSeries(canvas, c.series, c.regulatory_limit, c.unit);
    reading.className = `reading ${c.status}`;
    reading.textContent =
      `Latest: ${c.latest_value} ${c.unit} on ${c.latest_date} ` +
      `(limit ${c.regulatory_limit} ${c.unit}, ${c.status} limit)`;
  }

  render(initial);
  if (select) select.addEventListener("change", (e) => render(e.target.value));

  new maplibregl.Popup({ maxWidth: "280px" })
    .setLngLat(feature.geometry.coordinates)
    .setDOMContent(container)
    .addTo(map);
}

function updateContaminantNote() {
  const note = document.getElementById("contaminant-note");
  if (note) {
    note.textContent =
      activeContaminantTab === "ecoli" ? "" : "No public data source found yet for this contaminant.";
  }
  const unitEl = document.getElementById("legend-contaminants-unit");
  if (unitEl) {
    unitEl.textContent =
      `${CONTAMINANT_LABELS[activeContaminantTab]} (${CONTAMINANT_UNITS[activeContaminantTab]})`;
  }
}

async function loadContaminants() {
  try {
    const res = await fetch(`data/contaminants.geojson?_=${Date.now()}`);
    if (!res.ok) throw new Error("no contaminants file");
    const geojson = await res.json();

    for (const feature of geojson.features) {
      const c = feature.properties.contaminants;
      feature.properties.status = Object.values(c).some((x) => x.status === "above") ? "above" : "below";
      for (const id of CONTAMINANT_TABS) feature.properties[`has_${id}`] = !!c[id];
    }

    map.addSource("contaminants", { type: "geojson", data: geojson });

    const [whiteIcon, redIcon] = await Promise.all([
      makeBiohazardIcon("#ffffff"),
      makeBiohazardIcon("#e63946"),
    ]);
    map.addImage("biohazard-white", whiteIcon);
    map.addImage("biohazard-red", redIcon);

    map.addLayer({
      id: "contaminants-icon",
      type: "symbol",
      source: "contaminants",
      filter: ["==", ["get", `has_${activeContaminantTab}`], true],
      layout: {
        "icon-image": ["case", ["==", ["get", "status"], "above"], "biohazard-red", "biohazard-white"],
        "icon-size": 0.5,
        // Always render every site regardless of zoom, same as the
        // aquaculture/outfalls circle layers (which have no collision
        // detection to begin with) - a symbol layer defaults to hiding
        // overlapping icons and revealing more as you zoom in, which
        // made the site count look like it was changing with zoom.
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    });

    map.on("click", "contaminants-icon", (e) => showContaminantPopup(e.features[0]));
    map.on("mouseenter", "contaminants-icon", () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", "contaminants-icon", () => {
      map.getCanvas().style.cursor = "";
    });

    updateContaminantNote();
  } catch (err) {
    console.warn("contaminants not available:", err);
  }
}

document.querySelectorAll("#contaminants-subtabs .seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#contaminants-subtabs .seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    activeContaminantTab = btn.dataset.contaminant;
    if (map.getLayer("contaminants-icon")) {
      map.setFilter("contaminants-icon", ["==", ["get", `has_${activeContaminantTab}`], true]);
    }
    updateContaminantNote();
  });
});

document.getElementById("toggle-contaminants").addEventListener("change", (e) => {
  const visibility = e.target.checked ? "visible" : "none";
  if (map.getLayer("contaminants-icon")) map.setLayoutProperty("contaminants-icon", "visibility", visibility);
  document.getElementById("contaminants-subtabs").style.display = e.target.checked ? "" : "none";
  setLegendVisible("legend-contaminants", e.target.checked);
});

let cachedMeta = null;
let activeWindow = "weekly";

async function loadComposite() {
  const metaEl = document.getElementById("meta");
  try {
    const res = await fetch(`data/composite_meta.json?_=${Date.now()}`);
    if (!res.ok) throw new Error("no composite yet");
    cachedMeta = await res.json();
  } catch (err) {
    metaEl.innerHTML =
      '<p class="muted">Composite not generated yet.</p>' +
      '<p class="muted">Run <code>pipeline/build_composite.py</code>, then reload.</p>';
    return;
  }

  for (const [name, comp] of Object.entries(cachedMeta.composites)) {
    const sourceId = `${name}-source`;
    const layerId = `${name}-layer`;
    map.addSource(sourceId, {
      type: "image",
      url: `data/${comp.file}?_=${Date.now()}`,
      coordinates: comp.image_coordinates,
    });
    map.addLayer({
      id: layerId,
      type: "raster",
      source: sourceId,
      paint: { "raster-opacity": 0.9 },
      layout: { visibility: name === activeWindow ? "visible" : "none" },
    });
  }

  renderMeta();
  renderColorbar(cachedMeta.chlorophyll);
}

function renderMeta() {
  if (!cachedMeta) return;
  const metaEl = document.getElementById("meta");
  const comp = cachedMeta.composites[activeWindow];
  const start = new Date(comp.window_start).toLocaleDateString();
  const end = new Date(comp.window_end).toLocaleDateString();
  const generated = new Date(cachedMeta.generated_at).toLocaleString();
  metaEl.innerHTML = `
    <p><strong>${activeWindow} composite</strong>: ${start} &ndash; ${end}</p>
    <p class="muted">Generated ${generated}</p>
  `;
}

function setActiveWindow(name) {
  activeWindow = name;
  if (!cachedMeta) return;
  for (const key of Object.keys(cachedMeta.composites)) {
    const layerId = `${key}-layer`;
    if (!map.getLayer(layerId)) continue;
    const visible = document.getElementById("toggle-composite").checked && key === name;
    map.setLayoutProperty(layerId, "visibility", visible ? "visible" : "none");
  }
  renderMeta();
}

// Scoped to [data-window] buttons specifically - a plain ".seg-btn"
// selector would also match the contaminants sub-tabs below (same CSS
// class, different data attribute) and cross-deactivate them.
document.querySelectorAll(".seg-btn[data-window]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".seg-btn[data-window]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    setActiveWindow(btn.dataset.window);
  });
});

function renderColorbar(chl) {
  const canvas = document.getElementById("colorbar-canvas");
  const ctx = canvas.getContext("2d");
  const stops = chl.colorbar_stops;
  const grad = ctx.createLinearGradient(0, 0, canvas.width, 0);
  stops.forEach((s, i) => grad.addColorStop(i / (stops.length - 1), s.color));
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const ticksEl = document.getElementById("colorbar-ticks");
  const tickIdx = [0, Math.floor(stops.length / 2), stops.length - 1];
  ticksEl.innerHTML = tickIdx
    .map((i) => `<span>${stops[i].value < 1 ? stops[i].value : Math.round(stops[i].value)}</span>`)
    .join("");
}

// The legend mirrors what's actually visible on the map: each layer's
// legend row (symbol + label) only shows while that layer's toggle is on.
function setLegendVisible(legendId, visible) {
  const el = document.getElementById(legendId);
  if (el) el.style.display = visible ? "" : "none";
}

document.getElementById("toggle-composite").addEventListener("change", (e) => {
  setActiveWindow(activeWindow);
  setLegendVisible("legend-composite", e.target.checked);
  document.getElementById("colorbar").style.display = e.target.checked ? "" : "none";
  document.getElementById("colorbar-ticks").style.display = e.target.checked ? "" : "none";
});

document.getElementById("opacity").addEventListener("input", (e) => {
  if (!cachedMeta) return;
  for (const key of Object.keys(cachedMeta.composites)) {
    const layerId = `${key}-layer`;
    if (map.getLayer(layerId)) map.setPaintProperty(layerId, "raster-opacity", e.target.value / 100);
  }
});

document.getElementById("toggle-aquaculture").addEventListener("change", (e) => {
  const visibility = e.target.checked ? "visible" : "none";
  ["aquaculture-radius", "aquaculture-dot"].forEach((id) => {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visibility);
  });
  setLegendVisible("legend-aquaculture", e.target.checked);
});

document.getElementById("toggle-outfalls").addEventListener("change", (e) => {
  const visibility = e.target.checked ? "visible" : "none";
  ["outfalls-radius", "outfalls-dot"].forEach((id) => {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visibility);
  });
  setLegendVisible("legend-outfalls", e.target.checked);
});

document.getElementById("toggle-pfma").addEventListener("change", (e) => {
  const visibility = e.target.checked ? "visible" : "none";
  ["pfma-subarea-line", "pfma-subarea-label"].forEach((id) => {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visibility);
  });
  setLegendVisible("legend-pfma", e.target.checked);
});

// --- Scale bar (Leaflet/Mapbox-style "nice round number" bar) ---
const NICE_NUMBERS = [1, 2, 5];

function niceScaleMeters(maxMeters) {
  const magnitude = Math.pow(10, Math.floor(Math.log10(maxMeters)));
  for (let i = NICE_NUMBERS.length - 1; i >= 0; i--) {
    const candidate = NICE_NUMBERS[i] * magnitude;
    if (candidate <= maxMeters) return candidate;
  }
  return magnitude;
}

function updateScaleBar() {
  const center = map.getCenter();
  const zoom = map.getZoom();
  const metersPerPixel = (156543.03392 * Math.cos((center.lat * Math.PI) / 180)) / Math.pow(2, zoom);

  const maxBarPixels = 110;
  const niceMeters = niceScaleMeters(metersPerPixel * maxBarPixels);
  const barPixels = niceMeters / metersPerPixel;

  const label = niceMeters >= 1000 ? `${niceMeters / 1000} km` : `${niceMeters} m`;
  document.getElementById("scale-bar-fill").style.width = `${barPixels}px`;
  document.getElementById("scale-bar-label").textContent = label;
}
