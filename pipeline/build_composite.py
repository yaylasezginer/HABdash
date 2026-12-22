"""
One-shot entry point: pull the longest configured window (COMPOSITE_WINDOWS
in config.py) of Hakai Institute Sentinel-3 OLCI chlorophyll data over
the ROI once, build each configured composite (e.g. weekly, monthly)
from that same data, and write colormapped images into web/data/ for
the dashboard to pick up.

Usage:
    cd pipeline
    python build_composite.py
"""
import composite
import fetch_granules
from config import COMPOSITE_WINDOWS


def main():
    max_days = max(COMPOSITE_WINDOWS.values())
    print(f"== fetching {max_days} days of chlorophyll over the ROI from Hakai's ERDDAP ==")
    chlor, dates, lat, lon = fetch_granules.load_day_stack(max_days)

    print("== building composites ==")
    composites = {}
    for name, days in COMPOSITE_WINDOWS.items():
        comp, start, end = fetch_granules.composite_median(chlor, dates, days)
        composites[name] = (comp, start, end)

    print("== rendering chlorophyll images ==")
    composite.write_outputs(composites, lat, lon)
    print("== done. Serve web/ and reload the dashboard. ==")


if __name__ == "__main__":
    main()
