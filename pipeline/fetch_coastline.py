"""
One-time (or run-again-if-you-change-the-ROI) fetch of a coastline layer
for the dashboard, from GSHHG (Global Self-consistent, Hierarchical,
High-resolution Geography database):
https://www.soest.hawaii.edu/pwessel/gshhg/

Downloads the GSHHG shapefile package (~150 MB, cached locally after the
first run), extracts the high-resolution land polygons (GSHHS_h_L1,
level 1 = coastline), clips them to the ROI with a small margin, and
writes web/data/coastline.geojson for the dashboard to load directly.

Requires the `ogr2ogr` command (GDAL) on PATH.

Usage:
    cd pipeline
    python fetch_coastline.py
"""
import os
import subprocess
import zipfile

import requests

from config import ROI_LAT_MAX, ROI_LAT_MIN, ROI_LON_MAX, ROI_LON_MIN, WEB_DATA_DIR

GSHHG_URL = "https://www.soest.hawaii.edu/pwessel/gshhg/gshhg-shp-2.3.7.zip"
_HERE = os.path.dirname(os.path.abspath(__file__))
CACHE_DIR = os.path.join(_HERE, ".gshhg_cache")
RESOLUTION = "h"  # h=high; use "i" (intermediate) for a much smaller file
MARGIN_DEG = 0.5  # a bit of padding so coastline doesn't cut off at the map edge


def _download_zip(dest):
    if os.path.exists(dest):
        print(f"using cached {dest}")
        return
    print(f"downloading GSHHG shapefile package (~150MB) from {GSHHG_URL} ...")
    r = requests.get(GSHHG_URL, stream=True, timeout=300)
    r.raise_for_status()
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with open(dest, "wb") as f:
        for chunk in r.iter_content(1 << 20):
            f.write(chunk)
    print("downloaded.")


def _extract_shapefile(zip_path, resolution, out_dir):
    member_base = f"GSHHS_shp/{resolution}/GSHHS_{resolution}_L1"
    with zipfile.ZipFile(zip_path) as z:
        for ext in ("shp", "shx", "dbf", "prj"):
            z.extract(f"{member_base}.{ext}", out_dir)
    return os.path.join(out_dir, f"{member_base}.shp")


def main():
    zip_path = os.path.join(CACHE_DIR, "gshhg-shp.zip")
    _download_zip(zip_path)

    shp_path = _extract_shapefile(zip_path, RESOLUTION, CACHE_DIR)
    print(f"extracted {shp_path}")

    os.makedirs(WEB_DATA_DIR, exist_ok=True)
    out_path = os.path.join(WEB_DATA_DIR, "coastline.geojson")
    bbox = [
        ROI_LON_MIN - MARGIN_DEG, ROI_LAT_MIN - MARGIN_DEG,
        ROI_LON_MAX + MARGIN_DEG, ROI_LAT_MAX + MARGIN_DEG,
    ]
    subprocess.run(
        ["ogr2ogr", "-f", "GeoJSON", "-clipsrc", *map(str, bbox), out_path, shp_path],
        check=True,
    )
    size_mb = os.path.getsize(out_path) / 1e6
    print(f"wrote {out_path} ({size_mb:.1f} MB)")


if __name__ == "__main__":
    main()
