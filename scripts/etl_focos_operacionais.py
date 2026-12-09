"""Export rolling NOAA-20/21 detections and independent territorial membership."""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import logging
from pathlib import Path
import tempfile
from urllib.request import urlopen

import geopandas as gpd
import pandas as pd
import shapely

if __package__:
    from .prepare_base_layers import web_layer
else:
    from prepare_base_layers import web_layer


DAILY_URL = "https://dataserver-coids.inpe.br/queimadas/queimadas/focos/csv/diario/Brasil/"
MONTHLY_URL = "https://dataserver-coids.inpe.br/queimadas/queimadas/focos/csv/mensal/Brasil/"
TEN_MINUTE_URL = "https://dataserver-coids.inpe.br/queimadas/queimadas/focos/csv/10min/"
SENSORS = ("NOAA-20", "NOAA-21")
OPTIONAL_FIELDS = {
    "frp": "frp",
    "risco_fogo": "risco_fogo",
    "dia_sem_chuva": "numero_dias_sem_chuva",
    "precipitacao_mm": "precipitacao",
}
AREAS = {
    "estados": ("abbrev_state", "name_state"),
    "municipios": ("code_muni", "name_muni"),
    "ucs": ("uc_id", "nome_uc"),
    "tis": ("code_indigenous_land", "name_indigenous_land"),
}
STATE_CROSS_AREAS = tuple(kind for kind in AREAS if kind != "estados")
TERRITORY_LAYERS = {
    "estados": "estados",
    "municipios": "municipios",
    "ucs": "unidades_conservacao",
    "tis": "terras_indigenas",
}
WINDOWS = {
    "6h": timedelta(hours=6),
    "12h": timedelta(hours=12),
    "24h": timedelta(hours=24),
    "3d": timedelta(days=3),
    "7d": timedelta(days=7),
    "15d": timedelta(days=15),
    "30d": timedelta(days=30),
    "90d": timedelta(days=90),
}


def area_id(value):
    if pd.isna(value):
        raise ValueError("Identificador territorial ausente.")
    if isinstance(value, (float, int)) and float(value).is_integer():
        return str(int(value))
    return str(value)


def get_csv(url):
    with urlopen(url, timeout=90) as response:
        content_type = response.headers.get_content_type()
        if content_type not in ("text/csv", "text/plain", "application/octet-stream"):
            raise ValueError(f"Conteúdo inesperado em {url}: {content_type}.")
        return response.read()


def fetch_many(urls):
    with ThreadPoolExecutor(max_workers=6) as pool:
        return list(pool.map(get_csv, urls))


def source_urls(end):
    first_day = (end - timedelta(days=30)).date()
    days = [(first_day + timedelta(days=i)) for i in range((end.date() - first_day).days + 1)]
    daily = [DAILY_URL + f"focos_diario_br_{day:%Y%m%d}.csv" for day in days]
    ten_min = [
        TEN_MINUTE_URL + f"focos_10min_{end - timedelta(minutes=10 * i):%Y%m%d_%H%M}.csv"
        for i in range(72, -1, -1)
    ]
    return daily, ten_min


def months_between(start, last):
    month = start.date().replace(day=1)
    urls = []
    while month <= last.date():
        urls.append(MONTHLY_URL + f"focos_mensal_br_{month:%Y%m}.csv")
        month = (month.replace(day=28) + timedelta(days=4)).replace(day=1)
    return urls


def monthly_urls(end):
    return months_between(end - timedelta(days=90), end - timedelta(days=30))


def annual_older_urls(end):
    start = datetime(end.year, 1, 1, tzinfo=timezone.utc)
    last = end - timedelta(days=90)
    return months_between(start, last) if last >= start else []


def add_annual_features(counts, ids, features, year):
    for feature in features:
        properties = feature["properties"]
        timestamp = datetime.fromisoformat(properties["acq_datetime_utc"].replace("Z", "+00:00"))
        if timestamp.year != year:
            continue
        identifier = properties["id"]
        if identifier in ids:
            raise ValueError("Identificador duplicado entre fontes da série anual.")
        ids.add(identifier)
        month, sensor = timestamp.month, properties["satellite"]
        counts[(month, sensor, "total", ())] += 1
        for kind in AREAS:
            counts[(month, sensor, kind, tuple(properties["areas"][kind]))] += 1
        states = tuple(properties["areas"]["estados"])
        for kind in STATE_CROSS_AREAS:
            counts[(month, sensor, f"by_state:{kind}", (states, tuple(properties["areas"][kind])))] += 1


def annual_product(counts, end, urls):
    months = []
    for month in range(1, end.month + 1):
        satellites = {}
        for sensor in SENSORS:
            satellites[sensor] = {
                "total": counts[(month, sensor, "total", ())],
                **{kind: [] for kind in AREAS},
                "by_state": {kind: [] for kind in STATE_CROSS_AREAS},
            }
        months.append({"month": month, "satellites": satellites})
    for (month, sensor, kind, ids), count in sorted(counts.items()):
        if kind.startswith("by_state:"):
            months[month - 1]["satellites"][sensor]["by_state"][kind.removeprefix("by_state:")].append(
                [[list(ids[0]), list(ids[1])], count]
            )
        elif kind != "total":
            months[month - 1]["satellites"][sensor][kind].append([list(ids), count])
    return {
        "year": end.year,
        "end_utc_inclusive": end.isoformat().replace("+00:00", "Z"),
        "source_files": urls,
        "coverage_note": "Dados provisórios; registros podem chegar com atraso ou ser revisados.",
        "months": months,
    }


def window_counts(features, end):
    counts = Counter()
    for feature in features:
        properties = feature["properties"]
        timestamp = datetime.fromisoformat(properties["acq_datetime_utc"].replace("Z", "+00:00"))
        labels = []
        for label, duration in WINDOWS.items():
            if timestamp > end - duration:
                labels.append(label)
                break
        if end - timedelta(hours=24) <= timestamp <= end:
            labels.append("atual")
        elif end - timedelta(hours=48) <= timestamp < end - timedelta(hours=24):
            labels.append("anterior")
        sensor = properties["satellite"]
        for label in labels:
            counts[(label, sensor, "total", ())] += 1
            for kind in AREAS:
                counts[(label, sensor, kind, tuple(properties["areas"][kind]))] += 1
            states = tuple(properties["areas"]["estados"])
            for kind in STATE_CROSS_AREAS:
                counts[(label, sensor, f"by_state:{kind}", (states, tuple(properties["areas"][kind])))] += 1
    bands = []
    products = {}
    for label in (*WINDOWS, "atual", "anterior"):
        satellites = {
            sensor: {
                "total": counts[(label, sensor, "total", ())],
                **{kind: [] for kind in AREAS},
                "by_state": {kind: [] for kind in STATE_CROSS_AREAS},
            }
            for sensor in SENSORS
        }
        products[label] = satellites
        if label in WINDOWS:
            bands.append({"window": label, "satellites": satellites})
    for (label, sensor, kind, ids), count in sorted(counts.items()):
        if kind.startswith("by_state:"):
            products[label][sensor]["by_state"][kind.removeprefix("by_state:")].append(
                [[list(ids[0]), list(ids[1])], count]
            )
        elif kind != "total":
            products[label][sensor][kind].append([list(ids), count])
    return {
        "end_utc_inclusive": end.isoformat().replace("+00:00", "Z"),
        "bands": bands,
        "trend_24h": {label: products[label] for label in ("atual", "anterior")},
    }


def daily_counts(features, end):
    last = end.date() - timedelta(days=1)
    current = end.date()
    first = last - timedelta(days=59)
    counts = Counter()
    for feature in features:
        properties = feature["properties"]
        timestamp = datetime.fromisoformat(properties["acq_datetime_utc"].replace("Z", "+00:00"))
        if timestamp > end:
            continue
        day = timestamp.date()
        if first <= day <= last or day == current:
            sensor = properties["satellite"]
            counts[(day, sensor, "total", ())] += 1
            for kind in AREAS:
                counts[(day, sensor, kind, tuple(properties["areas"][kind]))] += 1
            states = tuple(properties["areas"]["estados"])
            for kind in STATE_CROSS_AREAS:
                counts[(day, sensor, f"by_state:{kind}", (states, tuple(properties["areas"][kind])))] += 1
    days = []
    for offset in range(60):
        day = first + timedelta(days=offset)
        satellites = {
            sensor: {
                "total": counts[(day, sensor, "total", ())],
                **{kind: [] for kind in AREAS},
                "by_state": {kind: [] for kind in STATE_CROSS_AREAS},
            }
            for sensor in SENSORS
        }
        days.append({"date": day.isoformat(), "satellites": satellites})
    current_satellites = {
        sensor: {
            "total": counts[(current, sensor, "total", ())],
            **{kind: [] for kind in AREAS},
            "by_state": {kind: [] for kind in STATE_CROSS_AREAS},
        }
        for sensor in SENSORS
    }
    for (day, sensor, kind, ids), count in sorted(counts.items()):
        if kind.startswith("by_state:"):
            target = current_satellites if day == current else days[(day - first).days]["satellites"]
            target[sensor]["by_state"][kind.removeprefix("by_state:")].append(
                [[list(ids[0]), list(ids[1])], count]
            )
        elif kind != "total":
            target = current_satellites if day == current else days[(day - first).days]["satellites"]
            target[sensor][kind].append([list(ids), count])
    return {
        "end_utc_inclusive": end.isoformat().replace("+00:00", "Z"),
        "days": days,
        "current_day": {"date": current.isoformat(), "satellites": current_satellites},
    }


def load_records(contents, kind, start, end, expected_dates=None, expected_months=None, bbox=None):
    if expected_dates is not None and len(contents) != len(expected_dates):
        raise ValueError("Quantidade de arquivos e datas esperadas não coincide.")
    if expected_months is not None and len(contents) != len(expected_months):
        raise ValueError("Quantidade de arquivos e meses esperados não coincide.")
    frames = []
    time_column = "data" if kind == "recent" else "data_hora_gmt"
    required = {"lat", "lon", "satelite", time_column}
    if kind != "recent":
        required.add("id")
    for index, content in enumerate(contents):
        for frame in pd.read_csv(io.BytesIO(content), skipinitialspace=True, low_memory=False, chunksize=100000):
            if not required.issubset(frame.columns):
                raise ValueError(f"CSV {kind} sem campos: {sorted(required - set(frame.columns))}.")
            frame = frame.loc[frame["satelite"].isin(SENSORS)].copy()
            if frame.empty:
                continue
            frame["timestamp"] = pd.to_datetime(frame[time_column], utc=True, errors="coerce")
            if frame["timestamp"].isna().any():
                raise ValueError(f"CSV {kind} contém data inválida para os sensores selecionados.")
            if expected_dates is not None and (frame["timestamp"].dt.date != expected_dates[index]).any():
                raise ValueError("O arquivo diário contém detecções fora da data declarada no nome.")
            if expected_months is not None and (frame["timestamp"].dt.strftime("%Y%m") != expected_months[index]).any():
                raise ValueError("O arquivo mensal contém detecções fora do mês declarado no nome.")
            frame = frame.loc[(frame["timestamp"] > start) & (frame["timestamp"] <= end)].copy()
            for col in ("lat", "lon"):
                frame[col] = pd.to_numeric(frame[col], errors="coerce")
            if frame[["lat", "lon"]].isna().any().any() or (~frame["lat"].between(-90, 90)).any() or (~frame["lon"].between(-180, 180)).any():
                raise ValueError(f"CSV {kind} contém coordenadas inválidas.")
            if bbox is not None:
                west, south, east, north = bbox
                frame = frame.loc[frame.lon.between(west, east) & frame.lat.between(south, north)].copy()
            if kind != "recent":
                if frame["id"].isna().any() or frame["id"].astype(str).str.strip().eq("").any():
                    raise ValueError(f"O arquivo {kind} contém identificador ausente.")
                frame["id"] = frame["id"].astype(str)
            else:
                frame["id"] = [
                    hashlib.sha256(f"{sensor}|{timestamp.isoformat()}|{lat:.6f}|{lon:.6f}".encode()).hexdigest()
                    for sensor, timestamp, lat, lon in zip(frame["satelite"], frame["timestamp"], frame["lat"], frame["lon"])
                ]
            for output, source in OPTIONAL_FIELDS.items():
                frame[output] = pd.to_numeric(frame[source], errors="raise") if kind != "recent" and source in frame else None
            frames.append(frame[["id", "lat", "lon", "satelite", "timestamp", *OPTIONAL_FIELDS]])
    if not frames:
        return pd.DataFrame(columns=["id", "lat", "lon", "satelite", "timestamp", *OPTIONAL_FIELDS])
    result = pd.concat(frames, ignore_index=True)
    duplicated = result.loc[result.duplicated("id", keep=False)]
    for _, group in duplicated.groupby("id"):
        if len(group[["lat", "lon", "satelite", "timestamp", *OPTIONAL_FIELDS]].drop_duplicates()) != 1:
            raise ValueError("Registros com o mesmo identificador possuem valores divergentes.")
    return result.drop_duplicates("id").reset_index(drop=True)


def merge_sources(daily, recent):
    keys = ["lat", "lon", "satelite", "timestamp"]
    if daily.empty:
        return recent.copy()
    if recent.empty:
        return daily.copy()
    recent_only = recent.merge(daily[keys].drop_duplicates(), on=keys, how="left", indicator=True)
    recent_only = recent_only.loc[recent_only["_merge"] == "left_only", recent.columns]
    return pd.concat([daily, recent_only], ignore_index=True)


def load_areas(path):
    boundary_frame = gpd.read_file(path, layer="limite")
    if len(boundary_frame) != 1 or boundary_frame.crs is None or not boundary_frame.geometry.is_valid.all():
        raise ValueError("Limite territorial inválido.")
    boundary = boundary_frame.to_crs("EPSG:5880").geometry.iloc[0]
    layers, catalog = {}, {}
    for kind, (id_field, name_field) in AREAS.items():
        frame = gpd.read_file(path, layer=TERRITORY_LAYERS[kind])
        if frame.empty or frame.crs is None or frame.geometry.isna().any() or not frame.geometry.is_valid.all():
            raise ValueError(f"Camada territorial inválida: {kind}.")
        required_fields = {id_field, name_field}
        if kind == "municipios":
            required_fields.add("abbrev_state")
        if kind == "ucs":
            required_fields.add("esfera")
        if not required_fields.issubset(frame.columns) or frame[name_field].isna().any():
            raise ValueError(f"Camada territorial sem identificador ou nome: {kind}.")
        frame = frame.to_crs("EPSG:5880")
        frame["area_id"] = frame[id_field].map(area_id)
        if frame["area_id"].duplicated().any():
            raise ValueError(f"Identificador territorial duplicado: {kind}.")
        frame["area_name"] = frame[name_field].astype(str)
        layers[kind] = frame[["area_id", "area_name", "geometry"]]
        catalog[kind] = []
        for _, row in frame.iterrows():
            item = {"id": row["area_id"], "nome": row["area_name"]}
            if kind == "municipios" and pd.notna(row["abbrev_state"]):
                item["uf"] = str(row["abbrev_state"])
            if kind == "ucs" and pd.notna(row["esfera"]):
                item["esfera"] = str(row["esfera"])
            catalog[kind].append(item)
    state_layer = layers["estados"][["area_id", "geometry"]].rename(columns={"area_id": "state_id"})
    for kind in ("ucs", "tis"):
        joined = gpd.sjoin(
            layers[kind][["area_id", "geometry"]],
            state_layer,
            how="left",
            predicate="intersects",
        )
        memberships = joined.groupby("area_id")["state_id"].agg(
            lambda values: sorted(set(values.dropna().astype(str)))
        ).to_dict()
        for item in catalog[kind]:
            item["estados"] = memberships.get(item["id"], [])
    return boundary, layers, catalog


def enrich(records, boundary, layers):
    if records.empty:
        return []
    projected_boundary = gpd.GeoSeries([boundary], crs="EPSG:5880").to_crs("EPSG:4326").iloc[0]
    west, south, east, north = projected_boundary.bounds
    records = records.loc[records.lon.between(west, east) & records.lat.between(south, north)].copy()
    points = gpd.GeoDataFrame(records, geometry=gpd.points_from_xy(records.lon, records.lat), crs="EPSG:4326").to_crs("EPSG:5880")
    shapely.prepare(boundary)
    points = points.loc[shapely.intersects(boundary, points.geometry.array)].copy().reset_index(drop=True)
    memberships = {}
    for kind, frame in layers.items():
        joined = gpd.sjoin(points[["geometry"]], frame[["area_id", "geometry"]], how="inner", predicate="intersects")
        memberships[kind] = joined.groupby(level=0)["area_id"].agg(lambda values: sorted(set(values))).to_dict()
    features = []
    for index, row in points.iterrows():
        properties = {
            "id": row["id"], "satellite": row["satelite"],
            "acq_datetime_utc": row["timestamp"].isoformat().replace("+00:00", "Z"),
            "areas": {kind: memberships[kind].get(index, []) for kind in AREAS},
        }
        for field in OPTIONAL_FIELDS:
            properties[field] = None if pd.isna(row[field]) else float(row[field])
        features.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [row["lon"], row["lat"]]}, "properties": properties})
    return features


def export_boundaries(territory, layers, catalog, output_dir):
    for kind, fields in (
        ("estados", ("name_state", "abbrev_state")),
        ("municipios", ("code_muni", "name_muni", "abbrev_state")),
        ("ucs", ("area_id",)),
        ("tis", ("area_id",)),
    ):
        frame = layers[kind] if kind in ("ucs", "tis") else gpd.read_file(territory, layer=TERRITORY_LAYERS[kind]).to_crs("EPSG:5880")
        web, _ = web_layer(frame, fields, 100)
        path = output_dir / f"limites_{kind}.geojson"
        web.to_file(path, driver="GeoJSON", COORDINATE_PRECISION=6)
        check = gpd.read_file(path)
        if len(check) != len(web) or check.geometry.isna().any() or check.geometry.is_empty.any() or not check.geometry.is_valid.all():
            raise ValueError(f"Limites de {kind} inválidos após serialização.")
        if kind in ("ucs", "tis") and set(check["area_id"]) != {item["id"] for item in catalog[kind]}:
            raise ValueError(f"Limites de {kind} não correspondem ao catálogo.")


def run(territory, output_dir, end):
    if end.tzinfo is None or end.utcoffset() != timedelta(0) or end.second or end.microsecond or end.minute % 10:
        raise ValueError("O instante final deve ser UTC e alinhado a 10 minutos.")
    daily_urls, recent_urls = source_urls(end)
    older_urls = monthly_urls(end)
    daily_dates = [datetime.strptime(url[-12:-4], "%Y%m%d").date() for url in daily_urls]
    boundary, layers, catalog = load_areas(territory)
    bbox = gpd.GeoSeries([boundary], crs="EPSG:5880").to_crs("EPSG:4326").total_bounds
    older = []
    for url in older_urls:
        older.append(load_records([get_csv(url)], "monthly", end - timedelta(days=90), end - timedelta(days=30),
                                  expected_months=[url[-10:-4]], bbox=bbox))
    daily = load_records(fetch_many(daily_urls), "daily", end - timedelta(days=30), end, daily_dates)
    recent = load_records(fetch_many(recent_urls), "recent", end - timedelta(hours=12), end)
    records = pd.concat([*older, merge_sources(daily, recent)], ignore_index=True)
    if records["id"].duplicated().any():
        raise ValueError("Identificador duplicado entre fontes mensais e recentes.")
    output_dir.mkdir(parents=True, exist_ok=True)
    features = enrich(records, boundary, layers)
    (output_dir / "focos_contagens.json").write_text(
        json.dumps(window_counts(features, end), ensure_ascii=False, separators=(",", ":"), allow_nan=False),
        encoding="utf-8",
    )
    (output_dir / "focos_diarios.json").write_text(
        json.dumps(daily_counts(features, end), ensure_ascii=False, separators=(",", ":"), allow_nan=False),
        encoding="utf-8",
    )
    for label, duration in WINDOWS.items():
        start = end - duration
        selected = [
            feature for feature in features
            if datetime.fromisoformat(feature["properties"]["acq_datetime_utc"].replace("Z", "+00:00")) > start
        ]
        result = {
            "type": "FeatureCollection",
            "metadata": {
                "start_utc_exclusive": start.isoformat().replace("+00:00", "Z"),
                "end_utc_inclusive": end.isoformat().replace("+00:00", "Z"),
                "source": "INPE BDQueimadas — arquivos mensais, diários e de 10 minutos" if label == "90d" else "INPE BDQueimadas — arquivos diários e de 10 minutos",
                "provisional": True,
                "coverage_note": "Registros podem chegar com atraso ou ser revisados; a existência dos arquivos não comprova completude.",
                "identity_note": "Arquivos de 10 minutos não têm ID; registros idênticos por sensor, horário e coordenadas são conciliados com os diários.",
                "source_files": (older_urls if label == "90d" else []) + daily_urls + recent_urls,
                "count": len(selected),
            },
            "features": selected,
        }
        (output_dir / f"focos_{label}.geojson").write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
        logging.info("%s: %s focos", label, len(selected))
    annual_counts, annual_ids = Counter(), set()
    add_annual_features(annual_counts, annual_ids, features, end.year)
    del result, selected, features, records, daily, recent, older
    year_start = datetime(end.year, 1, 1, tzinfo=timezone.utc)
    annual_urls = annual_older_urls(end)
    for url in annual_urls:
        older_records = load_records(
            [get_csv(url)], "monthly", year_start - timedelta(microseconds=1), end - timedelta(days=90),
            expected_months=[url[-10:-4]], bbox=bbox,
        )
        older_features = enrich(older_records, boundary, layers)
        add_annual_features(annual_counts, annual_ids, older_features, end.year)
        del older_records, older_features
        logging.info("Série anual: %s", url)
    annual = annual_product(annual_counts, end, annual_urls + older_urls + daily_urls + recent_urls)
    (output_dir / "focos_mensais.json").write_text(json.dumps(annual, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    (output_dir / "territorios_focos.json").write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    export_boundaries(territory, layers, catalog, output_dir)


def export_operational_territory(source, destination):
    if source.resolve() == destination.resolve():
        raise ValueError("A saída não pode sobrescrever a fonte territorial.")
    load_areas(source)
    if destination.exists():
        raise FileExistsError(f"A saída já existe: {destination}.")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        output = Path(temp) / "territorios.gpkg"
        boundary = gpd.read_file(source, layer="limite")
        boundary[["geometry"]].to_file(output, layer="limite", driver="GPKG")
        for kind, (id_field, name_field) in AREAS.items():
            frame = gpd.read_file(source, layer=TERRITORY_LAYERS[kind])
            fields = [id_field, name_field]
            if kind == "municipios":
                fields.append("abbrev_state")
            if kind == "ucs":
                fields.append("esfera")
            frame[fields + ["geometry"]].to_file(output, layer=TERRITORY_LAYERS[kind], driver="GPKG")
        load_areas(output)
        output.replace(destination)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--territory", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path("data/live"))
    parser.add_argument("--export-territory", type=Path, help="Gerar GeoPackage derivado mínimo, sem baixar focos.")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    if args.export_territory:
        export_operational_territory(args.territory, args.export_territory)
        return
    now = datetime.now(timezone.utc)
    end = now.replace(minute=now.minute // 10 * 10, second=0, microsecond=0) - timedelta(minutes=10)
    run(args.territory, args.output_dir, end)


if __name__ == "__main__":
    main()
