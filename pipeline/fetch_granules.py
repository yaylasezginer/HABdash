"""
Pull the last N days of chlorophyll from Hakai Institute's public
ERDDAP (no auth needed). Fetches the longest configured window once
(e.g. 30 days for "monthly") - shorter windows (e.g. "weekly") are then
just a slice of the same already-downloaded day-stack, so no repeat
network fetch is needed per window length.
"""
import datetime as dt
import tempfile

import numpy as np
import requests
import xarray as xr

from config import (
    COMPOSITE_WINDOWS,
    GRID_STRIDE,
    HAKAI_ERDDAP_URL,
    HAKAI_LAT_MAX,
    HAKAI_LAT_MIN,
    HAKAI_LON_MAX,
    HAKAI_LON_MIN,
)


def _latest_available_date():
    url = HAKAI_ERDDAP_URL.replace(".nc", ".csv") + "?time[(last)]"
    resp = requests.get(url, timeout=60)
    resp.raise_for_status()
    # response is a small CSV: header rows then one "YYYY-MM-DDT..." line
    for line in resp.text.splitlines():
        if line.startswith("20"):
            return dt.datetime.strptime(line[:10], "%Y-%m-%d").date()
    raise SystemExit(f"Could not parse latest time from Hakai ERDDAP response:\n{resp.text}")


def load_day_stack(days):
    """Returns (chlor (T, H, W) float32 array - NaN-masked, dates list of
    date objects ascending, lat 1D array (uniform, north-first), lon 1D
    array)."""
    end_date = _latest_available_date()
    start_date = end_date - dt.timedelta(days=days - 1)
    print(f"latest available day: {end_date}; fetching back to {start_date} ({days} days)")

    query = (
        f"chl_conc[({start_date}):1:({end_date})]"
        f"[({HAKAI_LAT_MIN}):{GRID_STRIDE}:({HAKAI_LAT_MAX})]"
        f"[({HAKAI_LON_MIN}):{GRID_STRIDE}:({HAKAI_LON_MAX})]"
    )
    url = f"{HAKAI_ERDDAP_URL}?{query}"
    print(f"requesting {url}")
    resp = requests.get(url, timeout=600)
    resp.raise_for_status()

    with tempfile.NamedTemporaryFile(suffix=".nc") as tmp:
        tmp.write(resp.content)
        tmp.flush()
        ds = xr.open_dataset(tmp.name)
        chlor = ds["chl_conc"].values  # (time, lat, lon), NaN-masked already
        times = ds["time"].values
        lat = ds["latitude"].values
        lon = ds["longitude"].values

    dates = [dt.datetime.utcfromtimestamp(t.astype("datetime64[s]").astype(int)).date() for t in times]
    print(f"got {len(dates)} day(s) ({dates[0]}..{dates[-1]}), grid {lat.shape[0]}x{lon.shape[0]}")

    chlor, lat = _regrid_to_uniform_lat(chlor, lat)
    return chlor, dates, lat, lon


def composite_median(chlor, dates, window_days, row_chunk=200):
    """Among the last `window_days` of the (already date-ascending) day
    stack, take the per-pixel median across days that have a value,
    ignoring cloud/no-data days. Computed in row-chunks rather than one
    big nanmedian call - this container's memory is a cgroup shared with
    other Jupyter activity, and a 30-day stack at full width is big
    enough that one whole-array nanmedian call has OOM'd before."""
    end_date = dates[-1]
    start_date = end_date - dt.timedelta(days=window_days - 1)
    indices = [i for i, d in enumerate(dates) if d >= start_date]
    window_stack = chlor[indices]  # (n_days, H, W)

    height = window_stack.shape[1]
    composite = np.full(window_stack.shape[1:], np.nan, dtype=np.float32)
    for row_start in range(0, height, row_chunk):
        row_end = min(row_start + row_chunk, height)
        with np.errstate(all="ignore"):
            composite[row_start:row_end] = np.nanmedian(window_stack[:, row_start:row_end, :], axis=0)

    valid_pct = 100 * np.mean(~np.isnan(composite))
    print(f"{window_days}-day median composite ({start_date}..{end_date}): {valid_pct:.1f}% of ROI has a value")
    return composite, str(start_date), str(end_date)


def _regrid_to_uniform_lat(chlor, lat):
    """Hakai's latitude axis runs south-to-north (every other dataset
    we've used ran north-to-south) and is NOT evenly spaced (~10%
    variation between steps - confirmed by inspecting the raw grid).
    Downstream code assumes row 0 = north and a constant cell size for
    building an affine transform; skipping this step is what made the
    whole image come out visibly warped/misplaced. Linear-interpolate
    each column onto a uniform, north-to-south latitude axis spanning
    the same range and same point count, which both fixes the row order
    and makes a simple affine transform valid. Works on a (H, W) or
    (T, H, W) array - lat is always the second-to-last axis.
    """
    uniform_lat = np.linspace(lat.max(), lat.min(), num=lat.shape[0])  # descending = north first
    regridded = np.empty_like(chlor)
    flat = chlor.reshape(-1, chlor.shape[-2], chlor.shape[-1])
    flat_out = regridded.reshape(-1, chlor.shape[-2], chlor.shape[-1])
    for t in range(flat.shape[0]):
        for j in range(flat.shape[2]):
            flat_out[t, :, j] = np.interp(uniform_lat, lat, flat[t, :, j])
    return regridded, uniform_lat


if __name__ == "__main__":
    max_days = max(COMPOSITE_WINDOWS.values())
    chlor, dates, lat, lon = load_day_stack(max_days)
    for name, days in COMPOSITE_WINDOWS.items():
        composite, start, end = composite_median(chlor, dates, days)
        print(f"{name}: {start}..{end}")
