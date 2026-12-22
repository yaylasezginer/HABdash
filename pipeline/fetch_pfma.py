"""
Fetch DFO Pacific Fishery Management Area (PFMA) subarea boundaries and
labels (e.g. "20-5") - shown in the dashboard as "Shellfish harvest
area" since that's the numbering BC shellfish closures actually
reference (e.g. "Subarea 20-5 closed to bivalve harvest").

DFO's own "Fisheries Management Sub Areas" dataset is catalogued at
https://catalogue.data.gov.bc.ca/dataset/dfo-fisheries-management-sub-areas
but isn't actually published on BC's public WFS (checked its
GetCapabilities - absent, despite being marked public in the
catalogue; it's "custom download" only there). It's mirrored instead
as a public, unauthenticated layer on UBC Zoology's GeoServer instance,
which this script queries:
https://soggy.zoology.ubc.ca/geonetwork/srv/eng/catalog.search#/metadata/25ebea3f-f5df-4304-baae-d39065aacee3

The dataset bakes the full coastline into every polygon's boundary
(there's no administrative-only line to isolate from the shoreline),
so even after dropping decimal precision it's extremely dense - ~80MB
raw. GDAL's `-simplify` tolerance is in the *source* layer's units
(meters, for this layer's native Pseudo-Mercator SRS - not the output
degrees, an easy mistake); 100m is used here, imperceptible at any
zoom this dashboard renders at, but cuts the file from ~80MB to ~5MB.
This is a reference/demarcation layer, not a health/legal
classification like the sanitary outfalls data, so that trade is an
easy one to make.

Writes web/data/pfma_subareas.geojson.

Requires the `ogr2ogr` command (GDAL, with WFS driver support) on PATH.

Usage:
    cd pipeline
    python fetch_pfma.py
"""
import os
import subprocess

from config import WEB_DATA_DIR

SUBAREA_WFS = "WFS:https://soggy.zoology.ubc.ca/geoserver/wfs"
SUBAREA_LAYER = "dfo:pfma_v3g_2ew_3xyz_29abcde"

SIMPLIFY_METERS = 100
COORD_PRECISION = 5


def main():
    os.makedirs(WEB_DATA_DIR, exist_ok=True)

    out_path = os.path.join(WEB_DATA_DIR, "pfma_subareas.geojson")
    subprocess.run([
        "ogr2ogr", "-f", "GeoJSON",
        "-t_srs", "EPSG:4326",
        "-select", "mgnt_area,subarea,label,admin_area",
        "-simplify", str(SIMPLIFY_METERS),
        "-lco", f"COORDINATE_PRECISION={COORD_PRECISION}",
        out_path, SUBAREA_WFS, SUBAREA_LAYER,
    ], check=True)
    print(f"wrote {out_path} ({os.path.getsize(out_path) / 1e6:.2f} MB)")


if __name__ == "__main__":
    main()
