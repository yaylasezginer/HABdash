"""
Fetch fecal coliform ("E. coli") shellfish water quality data from ECCC's
Shellfish Water Classification Program (SWCP):
https://open.canada.ca/data/en/dataset/6417332a-7f37-49bd-8be9-ce0402deed2a

Canada-wide, biannually-updated CSVs (sites + samples), filtered here to
British Columbia, within the HABdash ROI, and to sites whose
Status_Etat_Code marks them still actively sampled (see config.py). Each
site's full fecal coliform history is embedded directly in the output
GeoJSON so the dashboard can render a time series without a second
fetch; each site's "status" (below/above CSSP's 43 MPN/100mL
single-sample ceiling) is computed from its single most recent sample.

This is the first of three contaminant layers the dashboard's UI expects
(alongside PSP and ASP biotoxins) - those two aren't wired up here
because no public data source has been found for them yet.
properties.contaminants is keyed by contaminant id so adding "psp"/"asp"
later is additive: this script only ever writes the "ecoli" key, and a
site with no current samples is dropped rather than written empty.

Writes web/data/contaminants.geojson.

Usage:
    cd pipeline
    python fetch_contaminants.py
"""
import csv
import io
import json
import os

import requests

from config import (
    CONTAMINANT_THRESHOLDS,
    ROI_LAT_MAX,
    ROI_LAT_MIN,
    ROI_LON_MAX,
    ROI_LON_MIN,
    SWCP_ACTIVE_STATUS_CODE,
    SWCP_SAMPLES_URL,
    SWCP_SITES_URL,
    WEB_DATA_DIR,
)

ECOLI = CONTAMINANT_THRESHOLDS["ecoli"]


def _fetch_csv(url):
    resp = requests.get(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=120)
    resp.raise_for_status()
    return list(csv.DictReader(io.StringIO(resp.content.decode("utf-8"))))


def _in_roi(lat, lon):
    return ROI_LAT_MIN <= lat <= ROI_LAT_MAX and ROI_LON_MIN <= lon <= ROI_LON_MAX


def _iso_date(mdy_datetime):
    # "8/13/1985 0:00" -> "1985-08-13"
    month, day, year = mdy_datetime.split(" ")[0].split("/")
    return f"{int(year):04d}-{int(month):02d}-{int(day):02d}"


def main():
    site_rows = _fetch_csv(SWCP_SITES_URL)
    sites = {}
    for row in site_rows:
        if row["Province"] != "BC" or row["Status_Etat_Code"] != SWCP_ACTIVE_STATUS_CODE:
            continue
        lat, lon = float(row["Latitude"]), float(row["Longitude"])
        if not _in_roi(lat, lon):
            continue
        sites[row["Site"]] = {
            "lat": lat, "lon": lon, "sector": row["Sector_Secteur"], "series": [],
        }
    print(f"{len(sites)} active BC sites in ROI (of {len(site_rows)} Canada-wide)")

    sample_rows = _fetch_csv(SWCP_SAMPLES_URL)
    for row in sample_rows:
        site = sites.get(row["Site"])
        if site is None:
            continue
        site["series"].append([_iso_date(row["Date"]), float(row["FC_MPN_CF_NPP_100_mL"])])

    features = []
    for site_id, site in sites.items():
        if not site["series"]:
            continue
        site["series"].sort(key=lambda pair: pair[0])
        latest_date, latest_value = site["series"][-1]
        status = "above" if latest_value > ECOLI["regulatory_limit"] else "below"
        features.append({
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [site["lon"], site["lat"]]},
            "properties": {
                "site": site_id,
                "sector": site["sector"],
                "contaminants": {
                    "ecoli": {
                        "label": ECOLI["label"],
                        "unit": ECOLI["unit"],
                        "regulatory_limit": ECOLI["regulatory_limit"],
                        "latest_date": latest_date,
                        "latest_value": latest_value,
                        "status": status,
                        "series": site["series"],
                    },
                },
            },
        })

    geojson = {"type": "FeatureCollection", "features": features}
    os.makedirs(WEB_DATA_DIR, exist_ok=True)
    out_path = os.path.join(WEB_DATA_DIR, "contaminants.geojson")
    with open(out_path, "w") as f:
        json.dump(geojson, f)
    print(f"wrote {out_path} ({len(features)} sites with sample history)")


if __name__ == "__main__":
    main()
