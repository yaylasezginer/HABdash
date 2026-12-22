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

document.querySelectorAll(".seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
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
