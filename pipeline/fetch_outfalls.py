"""
Fetch sanitary (wastewater) outfall locations from Environment Canada's
Wastewater Systems Effluent Regulations (WSER) public reported-data file:
https://data-donnees.az.ec.gc.ca/api/file?path=%2Fsubstances%2Fplaninfrastruture%2Fwastewater-systems-effluent-regulations-reported-data%2FResaeu-Wser-identification.csv

The CSV is Canada-wide and latin-1 encoded (bilingual headers with
accented French text). Filtered here to facilities within the HABdash
ROI, status "operational" (WSER also lists decommissioned systems,
which aren't currently discharging), and within INLAND_LIMIT_KM of the
coastline - a plain lat/lon ROI box also catches inland BC towns that
happen to fall inside it (e.g. Prince George, Fort Nelson, hundreds of
km from salt water), so proximity to the coastline (from
web/data/coastline.geojson, already fetched by fetch_coastline.py) is
what actually separates marine/estuarine outfalls from inland river and
lake discharges. There's a clean gap in the data between the furthest
genuinely estuarine site (Delta, on the tidal Fraser River, ~9km from
open coastline) and the nearest inland one (~18km), so 10km cleanly
splits the two groups. Every in-ROI, near-coast row happens to be in
British Columbia - this dataset has no Alaska coverage (US facilities
aren't federally regulated under Canada's Fisheries Act).

Writes web/data/outfalls.geojson: one Point feature per final discharge
point, tagged with owner, system name, city, average daily effluent
volume, treatment type, and receiving water body.

Usage:
    cd pipeline
    python fetch_coastline.py   # if web/data/coastline.geojson doesn't exist yet
    python fetch_outfalls.py
"""
import csv
import io
import json
import math
import os

import requests
from shapely.geometry import Point, shape
from shapely.ops import transform, unary_union
from shapely.strtree import STRtree

from config import ROI_LAT_MAX, ROI_LAT_MIN, ROI_LON_MAX, ROI_LON_MIN, WEB_DATA_DIR

INLAND_LIMIT_KM = 10
COASTLINE_PATH = os.path.join(WEB_DATA_DIR, "coastline.geojson")
# Local equirectangular projection (km), centered on the ROI - good
# enough for short-range distance comparisons against a fixed threshold.
_CENTER_LAT = (ROI_LAT_MIN + ROI_LAT_MAX) / 2
_KM_PER_DEG_LAT = 110.574
_KM_PER_DEG_LON = 111.320 * math.cos(math.radians(_CENTER_LAT))

WSER_URL = (
    "https://data-donnees.az.ec.gc.ca/api/file"
    "?path=%2Fsubstances%2Fplaninfrastruture"
    "%2Fwastewater-systems-effluent-regulations-reported-data"
    "%2FResaeu-Wser-identification.csv"
)

LAT_COL = "Latitude/ Latitude"
LON_COL = "Longitude/ Longitude"
STATUS_COL = "État du système (Anglais)/ System status (English)"
OWNER_COL = "Nom du propriétaire/ Owner Name"
SYSTEM_COL = "Nom du système / System Name"
CITY_COL = "Ville/ City"
VOLUME_COL = (
    "Volume journalier moyen de l'effluent (m3) / Average Daily Effluent Volume (m3)"
)
TREATMENT_COL = "Types de traitement (Anglais)/ Treatment Types (English)"
WATER_BODY_COL = (
    "Nom de la masse d'eau fréquentée par les poissons"
    "/ Name of body of water frequented by fish"
)
FACILITY_ID_COL = "Identification de l'installation/ Facility Identification"


def _in_roi(lat, lon):
    return ROI_LAT_MIN <= lat <= ROI_LAT_MAX and ROI_LON_MIN <= lon <= ROI_LON_MAX


def _project(x, y, z=None):
    return (x * _KM_PER_DEG_LON, y * _KM_PER_DEG_LAT)


def _load_coastline_tree():
    if not os.path.exists(COASTLINE_PATH):
        raise SystemExit(
            f"{COASTLINE_PATH} not found - run fetch_coastline.py first "
            "(outfalls are filtered by distance to the coastline)."
        )
    with open(COASTLINE_PATH) as f:
        coastline_gj = json.load(f)
    land = unary_union([shape(feat["geometry"]) for feat in coastline_gj["features"]])
    boundary = transform(_project, land.boundary)
    parts = list(boundary.geoms) if boundary.geom_type == "MultiLineString" else [boundary]
    return parts, STRtree(parts)


def _km_from_coast(parts, tree, lat, lon):
    pt = Point(*_project(lon, lat))
    nearest = parts[tree.nearest(pt)]
    return pt.distance(nearest)


def _fetch_rows():
    resp = requests.get(WSER_URL, headers={"User-Agent": "Mozilla/5.0"}, timeout=60)
    resp.raise_for_status()
    text = resp.content.decode("latin-1")
    return list(csv.DictReader(io.StringIO(text)))


def main():
    coastline_parts, coastline_tree = _load_coastline_tree()

    rows = _fetch_rows()
    print(f"fetched {len(rows)} WSER facility records (Canada-wide)")

    features = []
    skipped_inland = 0
    for row in rows:
        if row[STATUS_COL].strip().lower() != "operational":
            continue
        try:
            lat, lon = float(row[LAT_COL]), float(row[LON_COL])
        except ValueError:
            continue
        if not _in_roi(lat, lon):
            continue
        if _km_from_coast(coastline_parts, coastline_tree, lat, lon) > INLAND_LIMIT_KM:
            skipped_inland += 1
            continue
        features.append({
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {
                "facility_id": row[FACILITY_ID_COL],
                "owner": row[OWNER_COL],
                "system_name": row[SYSTEM_COL],
                "city": row[CITY_COL],
                "avg_daily_volume_m3": row[VOLUME_COL],
                "treatment_type": row[TREATMENT_COL],
                "water_body": row[WATER_BODY_COL],
                "lat": lat,
                "lon": lon,
            },
        })

    geojson = {"type": "FeatureCollection", "features": features}

    os.makedirs(WEB_DATA_DIR, exist_ok=True)
    out_path = os.path.join(WEB_DATA_DIR, "outfalls.geojson")
    with open(out_path, "w") as f:
        json.dump(geojson, f)
    print(
        f"wrote {out_path} ({len(features)} operational, coastal outfalls in ROI; "
        f"skipped {skipped_inland} operational-but-inland, >{INLAND_LIMIT_KM}km from coast)"
    )


if __name__ == "__main__":
    main()
