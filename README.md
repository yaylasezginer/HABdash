# HABdash

A chlorophyll-a dashboard for the Pacific Northwest / Gulf of Alaska,
built on Hakai Institute's daily Sentinel-3A/3B OLCI product
(POLYMER atmospheric correction):
https://catalogue.hakai.org/erddap/griddap/sentinel_3A_POLYMER.html

## Region of interest

- South: Oregon/Washington border area (46.0&deg; N)
- North: Gulf of Alaska (60.5&deg; N)
- West: Ocean Station Papa, 144.9&deg; W (ROI west edge set to 145.0&deg; W)
- East: the coast (122.0&deg; W)

Hakai's product itself only covers ~47.0-59.5&deg; N, 139.0-121.5&deg; W,
a bit smaller than this ROI (it doesn't quite reach Ocean Station Papa or
the full Gulf of Alaska) - the dashboard just shows nothing (transparent)
outside that overlap.

Edit `pipeline/config.py` to change the ROI, the compositing window
length, grid resolution (stride), or the color stretch.

## Project layout

```
HABdash/
  pipeline/
    config.py          ROI, compositing window, color stretch - edit this first
    fetch_granules.py  pulls the last N days from Hakai's ERDDAP, no auth needed
    composite.py         per-pixel median composite, colormap, Web Mercator prewarp, exports
    build_composite.py   runs both steps end to end
    fetch_coastline.py   one-time GSHHG coastline fetch (run once, or again if you change the ROI)
    fetch_pfma.py        DFO Pacific Fishery Management subarea boundaries/labels, i.e. "shellfish harvest areas" (re-run occasionally to refresh)
    fetch_aquaculture.py BC finfish/shellfish facility locations from DFO (re-run anytime to refresh)
    fetch_outfalls.py    operational sanitary outfall locations from ECCC's WSER data (re-run anytime to refresh)
    fetch_contaminants.py fecal coliform ("E. coli") shellfish testing sites from ECCC's SWCP data (re-run anytime to refresh)
  web/                 Static dashboard (MapLibre GL JS, no Mapbox token, no basemap tiles)
    index.html / app.js / style.css
    data/              chlorophyll PNGs + coastline/shellfish-area/aquaculture/outfalls GeoJSON + metadata land here
  data/
    composite/         GeoTIFF output (gitignored)
```

## Setup

```
cd HABdash/pipeline
pip install -r requirements.txt
```

No account or API key needed - Hakai's ERDDAP is public.

## Running the pipeline

```
cd HABdash/pipeline
python build_composite.py          # chlorophyll data (run this often - it's daily)
python fetch_coastline.py          # coastline (one-time, or again if you change the ROI)
python fetch_pfma.py               # shellfish harvest area (PFMA subarea) boundaries (re-run occasionally - DFO updates it periodically)
python fetch_aquaculture.py        # BC aquaculture facilities (re-run occasionally - DFO updates it periodically)
python fetch_outfalls.py           # sanitary outfall locations (re-run occasionally - ECCC updates it periodically)
python fetch_contaminants.py       # shellfish contaminant testing sites (re-run anytime - ECCC updates it biannually)
```

`build_composite.py` finds the most recent day Hakai has published,
fetches the longest window in `COMPOSITE_WINDOWS` (config.py; default
30 days) once over the ROI at ~900m effective resolution (300m native,
stride 3), then builds each configured composite (default: `weekly` = 7
days, `monthly` = 30 days) from that same fetch as the per-pixel
**median** across whichever days in that window aren't cloud/no-data -
single days are mostly cloud gaps over this coast, so some window is
needed for usable coverage, and the dashboard lets you toggle between
the two to trade recency for coverage. It writes, per composite name:

- `web/data/<name>.png` &mdash; Web-Mercator-prewarped image the dashboard loads
- `data/composite/<name>.tif` &mdash; georeferenced GeoTIFF (plain EPSG:4326, for GIS use)

and one shared `web/data/composite_meta.json` (date window, color scale, bounds) covering all composites.

Re-run it daily (e.g. a cron job) to keep the dashboard current.

## Running the dashboard

```
cd HABdash/web
python -m http.server 8000
```

Then open http://localhost:8000 (or, if you're on a JupyterHub, your
hub's proxy path to that port - `localhost` won't resolve from your
browser if the notebook server isn't on your own machine). Before the
pipeline has run once, the map still loads (coastline, Ocean Station
Papa marker) and the panel just says the composite hasn't been
generated yet.

## Why a prewarp step, and why GeoTIFF stays in EPSG:4326

MapLibre/Mapbox GL's "image" source linearly stretches a raster between
4 corner points - it does not reproject pixel-by-pixel. Hakai's grid is
linear in plate-carree (equal spacing in degrees), but the map renders
in Web Mercator, where the north-south scale factor is `1/cos(lat)` -
across this ROI's ~14.5&deg; of latitude that's a ~41% difference
between the north and south edges. Feeding MapLibre the raw lat/lon
image makes it visibly misaligned against correctly-projected vector
data (like the coastline), worse toward the northern end of the ROI.
`composite.py` pre-warps a *separate* copy of the image to EPSG:3857
specifically for the web display; the GeoTIFF export is kept in plain
EPSG:4326 since that's the more generally useful CRS for GIS reuse.

## Color scale

Chlorophyll-a (mg/m&sup3;), log-scaled, 0.15-40 - matching Hakai's own
recommended display range for this product (`colorBarMinimum`/
`colorBarMaximum`/`colorBarScale` in their ERDDAP metadata) - rendered
with cmocean's `algae` colormap, a perceptually-uniform sequential green
scale purpose-built for chlorophyll/biomass data. Tunable in `config.py`.

## Known data caveats (from Hakai's own dataset documentation)

- Relative error for chlorophyll can be high (~83%) versus validation
  data, particularly an underestimation bias at high concentrations.
- An unresolved diagonal striping artifact periodically appears, mostly
  above Vancouver Island, and can occasionally evade the land mask.
- Turbid regions (e.g. the Fraser River plume, fjords) have higher
  uncertainty.

## Shellfish harvest area layer

DFO Pacific Fishery Management Area (PFMA) *subarea* demarcations and
labels (e.g. "20-5") - shown in the dashboard as "Shellfish harvest
area" since that's the numbering BC shellfish closures actually
reference (e.g. "Subarea 20-5 closed to bivalve harvest").

DFO's own "Fisheries Management Sub Areas" dataset is catalogued at
https://catalogue.data.gov.bc.ca/dataset/dfo-fisheries-management-sub-areas
but, despite being marked public there, isn't actually exposed on BC's
public WFS (checked its `GetCapabilities` - absent). It's publicly
mirrored, unauthenticated, on UBC Zoology's GeoServer instance instead,
which `fetch_pfma.py` queries:
https://soggy.zoology.ubc.ca/geonetwork/srv/eng/catalog.search#/metadata/25ebea3f-f5df-4304-baae-d39065aacee3

The dataset bakes the full coastline into every polygon's boundary (no
separate administrative-only line to isolate from the shoreline), so
even lightly simplified it would be ~80MB raw. GDAL's `-simplify`
tolerance is in the *source* layer's units (meters, for this layer's
native Pseudo-Mercator SRS - not the output degrees, an easy mistake);
100m is used, imperceptible at any zoom this dashboard renders at, but
cuts the file from ~80MB down to ~5MB. This is a reference/demarcation
layer rather than a health or legal classification, so that trade is
an easy one to make here (unlike the sanitary outfalls layer's
coastline-distance filter, which stayed conservative).

Boundaries/labels only render from zoom 8 onward, so the full-coast
view isn't drowned in ~500 overlapping subarea numbers. Labels needed
a `glyphs` (font) source added to the map style - the only non-token,
non-Mapbox option used is MapLibre's own free demo font server.

## Aquaculture facilities layer

Finfish and shellfish facility points, from DFO's licence holder list:
https://www.dfo-mpo.gc.ca/aquaculture/bc-cb/maps-cartes-eng.html

DFO's own CSV/XLSX export API (linked from the Open Canada dataset page)
has been consistently returning `504 Gateway Timeout` regardless of
retries, so `fetch_aquaculture.py` instead parses the HTML tables
embedded directly in that page (they're complete - 65 finfish + 462
shellfish sites - not just a preview). Each point shows licence holder
and species on hover; DFO's shellfish table doesn't break out species
per site (shellfish tenures often cover multiple species), so those
popups say so rather than guessing. The red ring around each dot is a
true 125m radius at every zoom level (computed from latitude and zoom
in a MapLibre expression, not a fixed pixel size).

## Sanitary outfalls layer

Operational wastewater final discharge points, from Environment and
Climate Change Canada's Wastewater Systems Effluent Regulations (WSER)
reported-data file (a Canada-wide, latin-1-encoded bilingual CSV):
https://data-donnees.az.ec.gc.ca/api/file?path=%2Fsubstances%2Fplaninfrastruture%2Fwastewater-systems-effluent-regulations-reported-data%2FResaeu-Wser-identification.csv

`fetch_outfalls.py` filters to records whose status is "operational"
(WSER also lists decommissioned systems) and whose coordinates fall
inside the HABdash ROI - but a plain lat/lon box also catches inland BC
towns that happen to fall inside it (Prince George, Fort Nelson,
Smithers, and ~40 others, hundreds of km from salt water in some
cases), so it additionally drops any point more than 10km from the
coastline (`web/data/coastline.geojson`, via Shapely's nearest-distance
query - there's a clean gap in the data between the furthest genuinely
estuarine site, ~9km, and the nearest inland one, ~18km). Every
remaining record happens to be in British Columbia, since this dataset
has no Alaska coverage (US facilities aren't regulated under Canada's
Fisheries Act). Each point shows owner, system name, city, average
daily effluent volume, and receiving water body on hover. The brown
ring around each dot is a true 300m radius at every zoom level, same
approach as the aquaculture layer's 125m rings.

Run `fetch_coastline.py` before `fetch_outfalls.py` if
`web/data/coastline.geojson` doesn't exist yet - the outfalls script
needs it for the distance filter.

## Contaminants layer

Shellfish contaminant testing sites, from ECCC's Shellfish Water
Classification Program (SWCP):
https://open.canada.ca/data/en/dataset/6417332a-7f37-49bd-8be9-ce0402deed2a

The dashboard's UI has three sub-tabs - E. coli, PSP (Paralytic
Shellfish Poisoning) Biotoxin, and ASP (Amnesic Shellfish Poisoning)
Toxin - but only E. coli has a working fetch script right now; no public
data source has been found yet for PSP or ASP results in this region,
so their sub-tabs show no markers. `properties.contaminants` in the
output GeoJSON is keyed by contaminant id, so adding a `fetch_psp.py`/
`fetch_asp.py` later that writes a `"psp"`/`"asp"` key per site (same
shape as `"ecoli"`) is all that's needed to light those tabs up - no
other code changes.

SWCP's own data is Canada-wide (six provinces) and includes long-retired
sites; `fetch_contaminants.py` filters to British Columbia, within the
HABdash ROI, and to sites whose `Status_Etat_Code` is `"1"` - undocumented
in ECCC's own data dictionary, but checked empirically against sample
recency (99.7% of `"1"` sites have a sample since 2023; 98% of `"0"`
sites don't), so treated here as "still actively sampled".

Each site's full fecal coliform ("E. coli", technically the broader
fecal coliform group the lab assay measures) history is embedded
directly in the GeoJSON as `[date, MPN/100mL]` pairs, so the dashboard
can draw a time series on click with no second fetch. Marker color comes
from each site's single most recent sample against 43 MPN/100mL - the
Canadian Shellfish Sanitation Program's (CSSP) single-sample ceiling for
an "Approved" growing area (the full standard is a multi-sample
statistic over a survey - median/geometric mean &le;14 MPN/100mL AND no
more than 10% of samples over 43 - which a single reading can't
reproduce):
https://inspection.canada.ca/en/food-guidance-commodity/fish/canadian-shellfish-sanitation-program

The biohazard marker icon is Wikimedia Commons' `Biohazard_symbol.svg`
("ineligible for copyright ... common property"), rasterized at runtime
in `app.js` with the color swapped per site status - not loaded as an
external image, since it's small enough to inline as an SVG data URI.

## Map library note

The dashboard uses **MapLibre GL JS** (the open-source continuation of
Mapbox GL JS v1) and has no Mapbox access token, and no basemap tiles at
all - just a plain background, the GSHHG coastline, and the chlorophyll
overlay (plus the shellfish harvest area/aquaculture/outfalls
overlays). The one exception is the `glyphs` font source needed for
the shellfish harvest area layer's text labels, pointed at MapLibre's
own free, tokenless demo font
server - still no Mapbox account or API key involved. The API is close
enough to Mapbox GL JS that swapping in `mapboxgl` + a real access
token + a basemap style later would be a small change in `app.js` if
you ever want one.
