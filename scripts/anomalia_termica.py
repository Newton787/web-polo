"""Generate representative GOES-19 points from the INPE daily CSV feed."""

import argparse
from datetime import datetime, timedelta, timezone
import io
import json
import logging
from pathlib import Path
import unicodedata

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

if __package__:
    from .etl_focos_operacionais import AREAS, DAILY_URL, get_csv, load_areas
else:
    from etl_focos_operacionais import AREAS, DAILY_URL, get_csv, load_areas


def normalized(value):
    if pd.isna(value):
        return ""
    text = unicodedata.normalize("NFKD", str(value).strip().casefold())
    return "".join(char for char in text if not unicodedata.combining(char))


def read_daily(content, day):
    frame = pd.read_csv(io.BytesIO(content), skipinitialspace=True, low_memory=False)
    columns = {normalized(column): column for column in frame.columns}
    aliases = {
        "id": ("id",),
        "lat": ("lat", "latitude"),
        "lon": ("lon", "longitude"),
        "timestamp": ("data_hora_gmt", "datahora"),
        "satellite": ("satelite",),
        "country": ("pais",),
        "biome": ("bioma",),
        "municipality": ("municipio",),
        "state": ("estado",),
        "frp": ("frp",),
    }
    selected = {}
    for field, names in aliases.items():
        column = next((columns[name] for name in names if name in columns), None)
        if column is None and field not in ("id", "municipality", "state"):
            raise ValueError(f"CSV diário sem coluna obrigatória: {field}.")
        if column is not None:
            selected[field] = column
    result = frame.rename(columns={column: field for field, column in selected.items()})
    result = result.loc[
        result["satellite"].map(normalized).eq("goes-19")
        & result["country"].map(normalized).eq("brasil")
        & result["biome"].map(normalized).eq("amazonia")
    ].copy()
    for field in ("id", "municipality", "state"):
        if field not in result:
            result[field] = None
    result["frp"] = pd.to_numeric(result["frp"], errors="raise")
    result = result.loc[np.isfinite(result["frp"]) & result["frp"].ge(0)].copy()
    result["timestamp"] = pd.to_datetime(result["timestamp"], utc=True, errors="coerce")
    if result["timestamp"].isna().any() or (result["timestamp"].dt.date != day).any():
        raise ValueError(f"Data inválida ou fora do dia declarado: {day}.")
    for field in ("lat", "lon"):
        result[field] = pd.to_numeric(result[field], errors="coerce")
    if result[["lat", "lon"]].isna().any().any() or (
        ~result["lat"].between(-90, 90) | ~result["lon"].between(-180, 180)
    ).any():
        raise ValueError(f"Coordenadas inválidas no arquivo diário de {day}.")
    return result[["id", "lat", "lon", "timestamp", "municipality", "state", "frp"]]


def latest_records(end_day, fetch=get_csv, history_hours=72):
    """Search daily files backwards until the latest qualifying window is complete."""
    day = end_day
    frames = []
    latest = None
    while True:
        url = DAILY_URL + f"focos_diario_br_{day:%Y%m%d}.csv"
        logging.info("Anomalia térmica: lendo %s", url)
        frame = read_daily(fetch(url), day)
        if not frame.empty:
            frames.append(frame)
            if latest is None:
                latest = frame["timestamp"].max()
        if latest is not None and day <= (latest - pd.Timedelta(hours=history_hours)).date():
            records = pd.concat(frames, ignore_index=True)
            return records.loc[records["timestamp"] >= latest - pd.Timedelta(hours=history_hours)].copy(), latest
        day -= timedelta(days=1)


def cluster_points(points):
    union = shapely.union_all(points.geometry.buffer(3500).array)
    polygons = sorted(shapely.get_parts(union), key=lambda geom: (geom.bounds, geom.wkb))
    clusters = gpd.GeoDataFrame(
        {"cluster_id": range(1, len(polygons) + 1)}, geometry=polygons, crs=points.crs
    )
    joined = gpd.sjoin(points, clusters, how="left", predicate="intersects")
    if len(joined) != len(points) or joined["cluster_id"].isna().any():
        raise ValueError("Não foi possível atribuir um único agrupamento a cada foco.")
    joined["tie_id"] = joined["id"].fillna("").astype(str)
    return joined.sort_values(
        ["cluster_id", "timestamp", "frp", "lat", "lon", "tie_id"],
        ascending=[True, False, False, True, True, True], na_position="last", kind="stable",
    )


def area_memberships(representatives, layers):
    memberships = {}
    for kind, layer in layers.items():
        joined_areas = gpd.sjoin(
            representatives[["geometry"]], layer[["area_id", "geometry"]],
            how="inner", predicate="intersects",
        )
        memberships[kind] = joined_areas.groupby(level=0)["area_id"].agg(
            lambda values: sorted(set(values))
        ).to_dict()
    return memberships


def build_history(records, latest, layers):
    """Reconstruct active clusters at the end of each UTC hour."""
    latest = pd.Timestamp(latest)
    last_hour = latest.floor("h")
    points = gpd.GeoDataFrame(
        records.reset_index(drop=True),
        geometry=gpd.points_from_xy(records["lon"], records["lat"]),
        crs="EPSG:4326",
    ).to_crs("EPSG:5880")
    samples = []
    representatives = []
    for offset in range(71, -1, -1):
        hour = last_hour - pd.Timedelta(hours=offset)
        hour_end = latest if offset == 0 else hour + pd.Timedelta(hours=1) - pd.Timedelta(nanoseconds=1)
        in_hour = points["timestamp"].between(hour, hour_end)
        sample = {"hour_utc": hour.isoformat().replace("+00:00", "Z"), "groups": []}
        samples.append(sample)
        if not in_hour.any():
            continue
        end = points.loc[in_hour, "timestamp"].max()
        window = points.loc[points["timestamp"].between(end - pd.Timedelta(hours=72), end)]
        joined = cluster_points(window)
        current = joined.drop_duplicates("cluster_id")
        current = current.loc[current["timestamp"].ge(hour)].copy()
        current["sample_index"] = len(samples) - 1
        representatives.append(current)
    if not representatives:
        return samples
    all_representatives = gpd.GeoDataFrame(
        pd.concat(representatives, ignore_index=True), geometry="geometry", crs=points.crs
    )
    memberships = area_memberships(all_representatives, layers)
    grouped = [{} for _ in samples]
    for index, row in all_representatives.iterrows():
        key = tuple(tuple(memberships[kind].get(index, [])) for kind in AREAS)
        counts = grouped[int(row["sample_index"])]
        counts[key] = counts.get(key, 0) + 1
    for sample, counts in zip(samples, grouped):
        sample["groups"] = [
            {"areas": {kind: list(ids) for kind, ids in zip(AREAS, key)}, "count": count}
            for key, count in counts.items()
        ]
    return samples


def build_product(records, latest, layers, generated):
    metadata = {
        "source": "INPE BDQueimadas — arquivos diários do Brasil",
        "generated_utc": generated.isoformat().replace("+00:00", "Z"),
        "latest_detection_utc": latest.isoformat().replace("+00:00", "Z") if latest is not None else None,
        "window_minutes": 72 * 60,
        "buffer_metres": 3500,
        "provisional": True,
    }
    if records.empty:
        return {"type": "FeatureCollection", "metadata": metadata, "features": []}
    points = gpd.GeoDataFrame(
        records.reset_index(drop=True),
        geometry=gpd.points_from_xy(records["lon"], records["lat"]),
        crs="EPSG:4326",
    ).to_crs("EPSG:5880")
    joined = cluster_points(points)
    representatives = joined.drop_duplicates("cluster_id").copy().reset_index(drop=True)
    sizes = joined.groupby("cluster_id").size().to_dict()
    joined["interval"] = joined["timestamp"].dt.floor("10min")
    latest_interval = joined.groupby("cluster_id")["interval"].transform("max")
    joined = joined.loc[joined["interval"] >= latest_interval - pd.Timedelta(minutes=110)].copy()
    joined["valid_frp"] = joined["frp"].where(np.isfinite(joined["frp"]) & joined["frp"].ge(0))
    intervals = joined.groupby(["cluster_id", "interval"])["valid_frp"].agg(["mean", "count", "size"])
    series = {}
    for (cluster_id, interval), values in intervals.iterrows():
        series.setdefault(cluster_id, []).append({
            "interval_utc": interval.isoformat().replace("+00:00", "Z"),
            "frp_mean": float(values["mean"]) if values["count"] else None,
            "frp_count": int(values["count"]),
            "detection_count": int(values["size"]),
        })
    memberships = area_memberships(representatives, layers)
    representatives = representatives.to_crs("EPSG:4326")
    features = []
    for index, row in representatives.iterrows():
        properties = {
            "cluster_id": int(row["cluster_id"]),
            "cluster_count": int(sizes[row["cluster_id"]]),
            "active": bool(row["timestamp"].floor("h") == latest.floor("h")),
            "interval_frp": series[row["cluster_id"]],
            "satellite": "GOES-19",
            "acq_datetime_utc": row["timestamp"].isoformat().replace("+00:00", "Z"),
            "municipality": None if pd.isna(row["municipality"]) else str(row["municipality"]),
            "state": None if pd.isna(row["state"]) else str(row["state"]),
            "frp": None if pd.isna(row["frp"]) else float(row["frp"]),
            "areas": {kind: memberships[kind].get(index, []) for kind in AREAS},
        }
        features.append({
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [row.geometry.x, row.geometry.y]},
            "properties": properties,
        })
    return {"type": "FeatureCollection", "metadata": metadata, "features": features}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--territory", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path("data/live"))
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    generated = datetime.now(timezone.utc)
    records, latest = latest_records(generated.date(), history_hours=144)
    _, layers, _ = load_areas(args.territory)
    current = records.loc[records["timestamp"] >= latest - pd.Timedelta(hours=72)].copy()
    product = build_product(current, latest, layers, generated)
    product["history"] = build_history(records, latest, layers)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    path = args.output_dir / "anomalia_termica.geojson"
    path.write_text(json.dumps(product, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    logging.info("Anomalia térmica: %d agrupamentos; última detecção %s", len(product["features"]), latest)


if __name__ == "__main__":
    main()
