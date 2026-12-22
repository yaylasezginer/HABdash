"""
Render chlorophyll-a concentration (chlor_a, mg/m^3) from Hakai
Institute's Sentinel-3 OLCI product into a colormapped RGBA image, using
their recommended display range/scale (0.15-40 mg/m^3, log).
"""
import datetime as dt
import json
import os

import cmocean  # noqa: F401 - import side effect registers "cmo.*" colormaps with matplotlib
import matplotlib
import numpy as np
import rasterio
from matplotlib import cm
from PIL import Image
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, calculate_default_transform, reproject, transform as warp_transform

from config import (
    CHLOR_COLORMAP,
    CHLOR_MAX,
    CHLOR_MIN,
    COMPOSITE_DIR,
    ROI_LAT_MAX,
    ROI_LAT_MIN,
    ROI_LON_MAX,
    ROI_LON_MIN,
    WEB_DATA_DIR,
)


def compute_chlorophyll_rgba(chlor_a, vmin=CHLOR_MIN, vmax=CHLOR_MAX, cmap_name=CHLOR_COLORMAP):
    valid = ~np.isnan(chlor_a) & (chlor_a > 0)
    log_val = np.log10(np.clip(np.nan_to_num(chlor_a, nan=vmin), vmin, vmax))
    norm = (log_val - np.log10(vmin)) / (np.log10(vmax) - np.log10(vmin))
    norm = np.clip(norm, 0, 1)

    cmap = matplotlib.colormaps[cmap_name]
    rgba = (cmap(norm) * 255).astype(np.uint8)  # (H, W, 4)
    rgba[:, :, 3] = np.where(valid, 255, 0).astype(np.uint8)
    return rgba


def colorbar_stops(vmin=CHLOR_MIN, vmax=CHLOR_MAX, cmap_name=CHLOR_COLORMAP, n=9):
    cmap = matplotlib.colormaps[cmap_name]
    log_vals = np.linspace(np.log10(vmin), np.log10(vmax), n)
    values = 10 ** log_vals
    stops = []
    for v, t in zip(values, np.linspace(0, 1, n)):
        r, g, b, _ = cmap(t)
        hex_color = "#{:02x}{:02x}{:02x}".format(int(r * 255), int(g * 255), int(b * 255))
        stops.append({"value": round(float(v), 3), "color": hex_color})
    return stops


def _reproject_to_webmercator(rgba, src_transform, src_crs="EPSG:4326"):
    """MapLibre/Mapbox GL's "image" source linearly interpolates the raw
    pixel grid between 4 corner lon/lat points - it does NOT re-project
    pixel-by-pixel. Our source grid is linear in plate-carree (equal
    spacing in degrees), but the map renders in Web Mercator, where the
    north-south scale factor varies with latitude (1/cos(lat): ~1.44x at
    46N vs ~2.03x at 60.5N across this ROI, a ~41% difference). Feeding
    MapLibre a plate-carree image directly makes it visibly misaligned
    against correctly-projected vector data (like the coastline),
    worse at the northern end of the image. Pre-warping to EPSG:3857
    here makes the pixel grid linear in the same projection MapLibre
    renders in, so the image source's simple corner-to-corner stretch
    lines up exactly with the coastline at every latitude.
    """
    dst_crs = "EPSG:3857"
    height, width = rgba.shape[0], rgba.shape[1]
    dst_transform, dst_width, dst_height = calculate_default_transform(
        src_crs, dst_crs, width, height,
        *rasterio.transform.array_bounds(height, width, src_transform),
    )

    dst = np.zeros((dst_height, dst_width, 4), dtype=np.uint8)
    for b in range(4):
        reproject(
            source=rgba[:, :, b],
            destination=dst[:, :, b],
            src_transform=src_transform,
            src_crs=src_crs,
            dst_transform=dst_transform,
            dst_crs=dst_crs,
            resampling=Resampling.nearest,
        )

    merc_west, merc_south, merc_east, merc_north = rasterio.transform.array_bounds(
        dst_height, dst_width, dst_transform
    )
    xs, ys = warp_transform(dst_crs, "EPSG:4326", [merc_west, merc_east], [merc_south, merc_north])
    west, east = xs
    south, north = ys
    return dst, (west, south, east, north)


def render_one(name, chlor_a, lat, lon):
    """Writes <name>.tif (EPSG:4326, GIS use) and <name>.png (Web Mercator
    prewarped, for the dashboard). Returns the image_coordinates corners
    (lon/lat) for the PNG, for the dashboard's image source."""
    rgba = compute_chlorophyll_rgba(chlor_a)

    os.makedirs(COMPOSITE_DIR, exist_ok=True)
    os.makedirs(WEB_DATA_DIR, exist_ok=True)

    # lat/lon are pixel *centers* (standard for NASA L3M grids) - the
    # true image edges are half a cell further out in each direction.
    # Using the centers directly as edges shrinks the image by a
    # half-pixel on every side, which showed up as the land/no-data mask
    # being visibly offset from the real coastline.
    cell_lat = abs(lat[0] - lat[1])
    cell_lon = abs(lon[1] - lon[0])
    west, east = lon.min() - cell_lon / 2, lon.max() + cell_lon / 2
    south, north = lat.min() - cell_lat / 2, lat.max() + cell_lat / 2
    transform_4326 = from_bounds(west, south, east, north, rgba.shape[1], rgba.shape[0])

    tif_path = os.path.join(COMPOSITE_DIR, f"{name}.tif")
    with rasterio.open(
        tif_path, "w", driver="GTiff",
        height=rgba.shape[0], width=rgba.shape[1], count=4,
        dtype=rgba.dtype, crs="EPSG:4326", transform=transform_4326,
    ) as dst:
        for b in range(4):
            dst.write(rgba[:, :, b], b + 1)
    print(f"wrote {tif_path}")

    # Separate, Mercator-prewarped version of the same data for the web
    # dashboard - see _reproject_to_webmercator for why this is needed.
    rgba_merc, (web_west, web_south, web_east, web_north) = _reproject_to_webmercator(rgba, transform_4326)

    png_path = os.path.join(WEB_DATA_DIR, f"{name}.png")
    Image.fromarray(rgba_merc, mode="RGBA").save(png_path)
    print(f"wrote {png_path}")

    return [
        [float(web_west), float(web_north)],
        [float(web_east), float(web_north)],
        [float(web_east), float(web_south)],
        [float(web_west), float(web_south)],
    ]


def write_outputs(composites, lat, lon):
    """composites: dict of name -> (chlor_a array, window_start, window_end)"""
    now = dt.datetime.now(dt.timezone.utc)
    meta = {
        "generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "bounds": {
            "south": ROI_LAT_MIN, "north": ROI_LAT_MAX,
            "west": ROI_LON_MIN, "east": ROI_LON_MAX,
        },
        "chlorophyll": {
            "units": "mg/m^3",
            "scale": "log10",
            "min": CHLOR_MIN,
            "max": CHLOR_MAX,
            "colormap": CHLOR_COLORMAP,
            "colorbar_stops": colorbar_stops(),
        },
        "composites": {},
        "source": (
            "Hakai Institute, daily Sentinel-3A/3B OLCI chlorophyll-a "
            "(POLYMER atmospheric correction, 300m native), per-pixel "
            "median across all non-cloudy days in the window. "
            "https://catalogue.hakai.org/erddap/griddap/sentinel_3A_POLYMER.html"
        ),
    }

    for name, (chlor_a, window_start, window_end) in composites.items():
        image_coordinates = render_one(name, chlor_a, lat, lon)
        meta["composites"][name] = {
            "file": f"{name}.png",
            "window_start": window_start,
            "window_end": window_end,
            "image_coordinates": image_coordinates,
        }

    meta_path = os.path.join(WEB_DATA_DIR, "composite_meta.json")
    with open(meta_path, "w") as f:
        json.dump(meta, f, indent=2)
    print(f"wrote {meta_path}")


def main():
    import fetch_granules
    from config import COMPOSITE_WINDOWS

    max_days = max(COMPOSITE_WINDOWS.values())
    chlor, dates, lat, lon = fetch_granules.load_day_stack(max_days)

    composites = {}
    for name, days in COMPOSITE_WINDOWS.items():
        composite, start, end = fetch_granules.composite_median(chlor, dates, days)
        composites[name] = (composite, start, end)

    write_outputs(composites, lat, lon)


if __name__ == "__main__":
    main()
