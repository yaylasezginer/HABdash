"""
Fetch BC finfish and shellfish aquaculture facility locations from DFO's
public facility list page (the tables are embedded directly in the HTML,
not a separate downloadable file - DFO's CSV/XLSX export API has been
consistently returning 504 Gateway Timeout):
https://www.dfo-mpo.gc.ca/aquaculture/bc-cb/maps-cartes-eng.html

Writes web/data/aquaculture.geojson: one Point feature per facility,
tagged with licence holder, species (finfish only - DFO's shellfish
table doesn't break out species per site), facility name/type.

Usage:
    cd pipeline
    python fetch_aquaculture.py
"""
import io
import json
import os

import pandas as pd
import requests

from config import WEB_DATA_DIR

DFO_URL = "https://www.dfo-mpo.gc.ca/aquaculture/bc-cb/maps-cartes-eng.html"


def _fetch_tables():
    resp = requests.get(DFO_URL, headers={"User-Agent": "Mozilla/5.0"}, timeout=60)
    resp.raise_for_status()
    tables = pd.read_html(io.StringIO(resp.text))
    # Tables appear in page order: marine finfish, shellfish, landbased, enhancement
    return tables[0], tables[1]


def _facility_feature(row, facility_type, species=None, management_unit_col=None):
    lat, lon = float(row["Latitude"]), float(row["Longitude"])
    props = {
        "facility_type": facility_type,
        "facility_ref": str(row["Facility reference number"]),
        "licence_type": row["Licence type"],
        "licence_holder": row["Licence holder"],
        "facility_name": row.get("Facility common name", row.get("Facility common names")),
        "species": species if species is not None else "Not specified by DFO for shellfish sites",
        "lat": lat,
        "lon": lon,
    }
    if management_unit_col:
        props["management_unit"] = row[management_unit_col]
    return {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [lon, lat]},
        "properties": props,
    }


def main():
    finfish, shellfish = _fetch_tables()
    print(f"fetched {len(finfish)} finfish, {len(shellfish)} shellfish facilities")

    features = []
    for _, row in finfish.iterrows():
        features.append(_facility_feature(
            row, "Finfish", species=row["Licensed species"],
            management_unit_col="Aquaculture management unit",
        ))
    for _, row in shellfish.iterrows():
        features.append(_facility_feature(row, "Shellfish"))

    geojson = {"type": "FeatureCollection", "features": features}

    os.makedirs(WEB_DATA_DIR, exist_ok=True)
    out_path = os.path.join(WEB_DATA_DIR, "aquaculture.geojson")
    with open(out_path, "w") as f:
        json.dump(geojson, f)
    print(f"wrote {out_path} ({len(features)} facilities)")


if __name__ == "__main__":
    main()
