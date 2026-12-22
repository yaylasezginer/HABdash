"""
HABdash pipeline configuration.

Region of interest: Oregon border to Alaska, west to Ocean Station Papa.
Adjust these values and re-run the pipeline to change coverage.

Data source: Hakai Institute's daily Sentinel-3A/3B OLCI chlorophyll
product (POLYMER atmospheric correction), via their public ERDDAP:
https://catalogue.hakai.org/erddap/griddap/sentinel_3A_POLYMER.html
No auth needed, and it's processed specifically for this coast, so it's
both higher-resolution (300m native) and far more current (same-day)
than NASA's global PACE product this project used before.

Coverage note: Hakai's product covers ~47.0-59.5 N, 139.0-121.5 W, which
is slightly smaller than our configured ROI (doesn't quite reach Ocean
Station Papa or the full Gulf of Alaska) - the fetch just clips to
whatever intersection exists; the dashboard shows nothing (transparent)
outside that.
"""

# Bounding box (degrees). West edge sits at Ocean Station Papa's longitude.
ROI_LAT_MIN = 46.0     # just south of the OR/WA border (~46.25 N)
ROI_LAT_MAX = 60.5     # Gulf of Alaska / Prince William Sound
ROI_LON_MIN = -145.0   # Ocean Station Papa is ~50.1 N, 144.9 W
ROI_LON_MAX = -122.0   # coast, including Puget Sound / inside passages

# Reference point: NOAA Ocean Station Papa
STATION_PAPA = {"name": "Ocean Station Papa", "lat": 50.1, "lon": -144.9}

HAKAI_ERDDAP_URL = "https://catalogue.hakai.org/erddap/griddap/sentinel_3A_POLYMER.nc"
# Hakai's actual data bounds are a hair inside these round numbers;
# requesting exactly 47.0/59.5/-139.0/-121.504412 gets rejected as
# "outside the axis range", so pad inward slightly.
HAKAI_LAT_MIN = 47.01
HAKAI_LAT_MAX = 59.49
HAKAI_LON_MIN = -138.99
HAKAI_LON_MAX = -121.51

# Native resolution is 300m; a stride of 3 (~900m effective) keeps a
# multi-day fetch over this whole region to a reasonable file size while
# still being much finer than the PACE product this replaced.
GRID_STRIDE = 3

# Single days are mostly cloud gaps over this coast - these two window
# lengths (the per-pixel median over non-cloudy days in the window) are
# both computed and offered as a toggle in the dashboard, trading
# recency for coverage.
COMPOSITE_WINDOWS = {
    "weekly": 7,
    "monthly": 30,
}

# Hakai's own dataset metadata recommends this exact display range/scale
# (colorBarMinimum/Maximum/Scale in the ERDDAP metadata).
CHLOR_MIN = 0.15
CHLOR_MAX = 40.0
# cmocean's "algae" - a perceptually-uniform sequential green colormap
# purpose-built for chlorophyll/biomass data. Registered as "cmo.algae"
# once the cmocean package is imported (see composite.py).
CHLOR_COLORMAP = "cmo.algae"

# Contaminant testing sites (shellfish safety layer). ECCC's Shellfish
# Water Classification Program (SWCP) publishes Canada-wide fecal
# coliform ("E. coli") results; no public source has been found yet for
# PSP or ASP biotoxin results, so those two contaminant ids are reserved
# in CONTAMINANT_THRESHOLDS but no fetch script produces them.
# https://open.canada.ca/data/en/dataset/6417332a-7f37-49bd-8be9-ce0402deed2a
SWCP_SITES_URL = (
    "https://data-donnees.az.ec.gc.ca/api/file"
    "?path=%2Fsubstances%2Fmonitor"
    "%2Fshellfish-water-classification-program-marine-water-quality-data-in-canada"
    "%2FShellfish_Sites_Mollusques.csv"
)
SWCP_SAMPLES_URL = (
    "https://data-donnees.az.ec.gc.ca/api/file"
    "?path=%2Fsubstances%2Fmonitor"
    "%2Fshellfish-water-classification-program-marine-water-quality-data-in-canada"
    "%2FShellfish_Samples_Mollusques_Echantillons.csv"
)
# Status_Etat_Code in the sites file: not documented in ECCC's own data
# dictionary, but checked empirically against sample recency - "1" sites
# are 99.7% likely to have a sample since 2023, "0" sites are 98%
# likely to predate 2023, so "1" is treated as "still actively sampled".
SWCP_ACTIVE_STATUS_CODE = "1"

# The Canadian Shellfish Sanitation Program (CSSP) classifies a growing
# area "Approved" when fecal coliform's median/geometric mean is
# <=14 MPN/100mL AND no more than 10% of samples exceed 43 MPN/100mL -
# a multi-sample statistic over a survey, not a single-reading limit.
# The dashboard only has "most recent single sample" per site to show,
# so 43 MPN/100mL (the standard's own single-sample ceiling) is used as
# the per-reading above/below cut for that site's biohazard marker color.
# https://inspection.canada.ca/en/food-guidance-commodity/fish/canadian-shellfish-sanitation-program
CONTAMINANT_THRESHOLDS = {
    "ecoli": {
        "label": "E. coli (fecal coliform)",
        "unit": "MPN/100 mL",
        "regulatory_limit": 43,
    },
    "psp": {"label": "Paralytic Shellfish Poisoning Biotoxin", "unit": "µg/100g", "regulatory_limit": 80},
    "asp": {"label": "Amnesic Shellfish Poisoning Toxin", "unit": "ppm", "regulatory_limit": 20},
}

import os as _os

# Anchored to the project root (one level up from pipeline/) so these
# paths are correct no matter what directory you run the scripts from.
_ROOT = _os.path.dirname(_os.path.dirname(_os.path.abspath(__file__)))
COMPOSITE_DIR = _os.path.join(_ROOT, "data", "composite")
WEB_DATA_DIR = _os.path.join(_ROOT, "web", "data")
