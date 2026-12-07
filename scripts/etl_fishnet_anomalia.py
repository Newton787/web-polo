"""Build a 5 km fire-count anomaly fishnet from INPE BDQueimadas CSV files.

CSV filenames must declare inclusive UTC coverage dates, for example:
``bdqueimadas_2025-01-01_2025-12-31.csv``. Put non-overlapping source files
in the input directory. The CSV schema is read from the BDQueimadas headers;
legacy DBSCAN fields are not required.
"""

import argparse
from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
import json
import logging
import math
from pathlib import Path
import re
import unicodedata
from zoneinfo import ZoneInfo

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from pyproj import Transformer
from shapely.geometry import Polygon


TARGET_CRS = "EPSG:5880"
OUTPUT_CRS = "EPSG:4326"
LOCAL_TIMEZONE = "America/Manaus"
REFERENCE_SWITCH_YEAR = 2020
REFERENCE_WINDOW_START_HOUR = 10
REFERENCE_WINDOW_END_HOUR = 22
BASELINE_YEARS = 10
HEX_RADIUS_M = 2500.0
SQRT3 = math.sqrt(3.0)
DEFAULT_CHUNK_SIZE = 200_000
INPUT_RANGE_PATTERN = re.compile(
    r"(?P<start>\d{4}-\d{2}-\d{2}).*?(?P<end>\d{4}-\d{2}-\d{2})",
    re.IGNORECASE,
)
DAILY_INPUT_PATTERN = re.compile(r"^focos_diario_br_(\d{8})\.csv$", re.IGNORECASE)
LEGAL_AMAZON_STATES = {"AC", "AM", "AP", "MA", "MT", "PA", "RO", "RR", "TO"}
STATE_CODES = {
    "11": "RO", "12": "AC", "13": "AM", "14": "RR", "15": "PA",
    "16": "AP", "17": "TO", "21": "MA", "51": "MT",
}
STATE_NAMES = {
    "acre": "AC", "amapa": "AP", "amazonas": "AM", "maranhao": "MA",
    "mato grosso": "MT", "para": "PA", "rondonia": "RO",
    "roraima": "RR", "tocantins": "TO",
}


@dataclass(frozen=True)
class CsvInput:
    path: Path
    coverage_start_utc: date
    coverage_end_utc: date


def normalize_name(value):
    text = unicodedata.normalize("NFKD", str(value))
    text = text.encode("ascii", "ignore").decode("ascii").lower()
    return re.sub(r"[^a-z0-9]", "", text)


def reference_sensor(year):
    return "NPP-375" if int(year) < REFERENCE_SWITCH_YEAR else "NOAA-20"


def parse_date(value):
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError) as exc:
        raise argparse.ArgumentTypeError(
            f"Data inválida {value!r}; use AAAA-MM-DD."
        ) from exc


def discover_csv_inputs(input_dir):
    paths = sorted(input_dir.glob("*.csv"))
    if not paths:
        raise ValueError(f"Nenhum CSV encontrado em {input_dir}.")

    inputs = []
    for path in paths:
        match = INPUT_RANGE_PATTERN.search(path.name)
        daily_match = DAILY_INPUT_PATTERN.fullmatch(path.name)
        if match:
            coverage_start = date.fromisoformat(match.group("start"))
            coverage_end = date.fromisoformat(match.group("end"))
        elif daily_match:
            coverage_start = datetime.strptime(daily_match.group(1), "%Y%m%d").date()
            coverage_end = coverage_start
        else:
            raise ValueError(
                f"O nome {path.name!r} não informa o período UTC inclusivo "
                "AAAA-MM-DD_AAAA-MM-DD."
            )
        if coverage_start > coverage_end:
            raise ValueError(f"Período inválido no nome do arquivo {path.name!r}.")
        inputs.append(CsvInput(path, coverage_start, coverage_end))

    inputs.sort(key=lambda item: (item.coverage_start_utc, item.coverage_end_utc))
    for previous, current in zip(inputs, inputs[1:]):
        if current.coverage_start_utc <= previous.coverage_end_utc:
            raise ValueError(
                "Arquivos de entrada declaram períodos UTC sobrepostos: "
                f"{previous.path.name} e {current.path.name}. Escolha uma única "
                "versão de cada período para evitar dupla contagem."
            )
    return inputs


def required_utc_dates(local_start, local_end):
    local_zone = ZoneInfo(LOCAL_TIMEZONE)
    start_local = datetime.combine(
        local_start, time(REFERENCE_WINDOW_START_HOUR), tzinfo=local_zone
    )
    end_local_exclusive = datetime.combine(
        local_end, time(REFERENCE_WINDOW_END_HOUR), tzinfo=local_zone
    )
    last_included_local = end_local_exclusive - timedelta(microseconds=1)
    start_utc = start_local.astimezone(timezone.utc).date()
    end_utc = last_included_local.astimezone(timezone.utc).date()
    return start_utc, end_utc


def coverage_contains(inputs, local_start, local_end):
    required_start, required_end = required_utc_dates(local_start, local_end)
    cursor = required_start
    for item in inputs:
        if item.coverage_end_utc < cursor:
            continue
        if item.coverage_start_utc > cursor:
            return False
        cursor = max(cursor, item.coverage_end_utc + timedelta(days=1))
        if cursor > required_end:
            return True
    return False


def date_in_year(year, month, day):
    try:
        return date(year, month, day)
    except ValueError:
        last_day = (date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)).day
        return date(year, month, last_day)


def period_for_year(target_start, target_end, year):
    start = date_in_year(year, target_start.month, target_start.day)
    end = date_in_year(year, target_end.month, target_end.day)
    if start > end:
        raise ValueError(f"Período inválido ao projetar datas para o ano {year}.")
    return start, end


def choose_complete_baseline_years(target_start, target_end, inputs, history_years=BASELINE_YEARS):
    target_year = target_start.year
    complete_years = []
    missing_years = []
    periods = {}
    for year in range(target_year - history_years, target_year):
        start, end = period_for_year(target_start, target_end, year)
        if coverage_contains(inputs, start, end):
            complete_years.append(year)
            periods[year] = (start, end)
        else:
            missing_years.append(year)
    return complete_years, missing_years, periods


def inputs_for_periods(inputs, periods):
    required_ranges = [
        required_utc_dates(start, end)
        for start, end in periods.values()
    ]
    return [
        item
        for item in inputs
        if any(
            item.coverage_start_utc <= required_end
            and item.coverage_end_utc >= required_start
            for required_start, required_end in required_ranges
        )
    ]


def reference_mask(timestamps_utc, satellites, periods):
    if (
        pd.api.types.is_datetime64_any_dtype(timestamps_utc.dtype)
        and timestamps_utc.dt.tz is not None
    ):
        timestamps = timestamps_utc
    else:
        timestamps = pd.to_datetime(timestamps_utc, errors="coerce", utc=True)
    if timestamps.isna().any():
        raise ValueError(
            f"{int(timestamps.isna().sum())} valores inválidos em DataHora."
        )

    local = timestamps.dt.tz_convert(LOCAL_TIMEZONE)
    years = local.dt.year
    hours = local.dt.hour + local.dt.minute / 60 + local.dt.second / 3600
    local_dates = local.dt.date
    date_mask = pd.Series(False, index=local.index)
    for year, (start, end) in periods.items():
        date_mask |= (
            years.eq(year)
            & local_dates.ge(start)
            & local_dates.le(end)
        )

    sensors = satellites.fillna("").map(normalize_name)
    expected = years.map(
        lambda year: normalize_name(reference_sensor(year)) if year in periods else ""
    )
    mask = (
        date_mask
        & hours.ge(REFERENCE_WINDOW_START_HOUR)
        & hours.lt(REFERENCE_WINDOW_END_HOUR)
        & sensors.eq(expected)
    )
    return mask, years


def resolve_csv_columns(columns):
    normalized = {}
    for column in columns:
        key = normalize_name(column)
        normalized.setdefault(key, []).append(column)

    candidates = {
        "datetime": {"datahora", "datahoragmt"},
        "satellite": {"satelite"},
        "latitude": {"latitude", "lat"},
        "longitude": {"longitude", "lon", "long"},
    }
    resolved = {}
    for role, names in candidates.items():
        matches = [column for name in names for column in normalized.get(name, [])]
        if len(matches) != 1:
            raise ValueError(
                f"Não foi possível identificar unicamente a coluna {role}: {matches}."
            )
        resolved[role] = matches[0]
    return resolved


def hex_coordinates(x, y):
    x = np.asarray(x, dtype=float)
    y = np.asarray(y, dtype=float)
    q = (SQRT3 / 3 * x - y / 3) / HEX_RADIUS_M
    r = (2 * y / 3) / HEX_RADIUS_M
    s = -q - r
    rq, rr, rs = np.rint(q), np.rint(r), np.rint(s)
    dq, dr, ds = np.abs(rq - q), np.abs(rr - r), np.abs(rs - s)
    fix_q = (dq > dr) & (dq > ds)
    fix_r = ~fix_q & (dr > ds)
    rq = np.where(fix_q, -rr - rs, rq)
    rr = np.where(fix_r, -rq - rs, rr)
    return rq.astype(np.int64), rr.astype(np.int64)


def generate_hex_grid(boundary):
    shapely.prepare(boundary)
    xmin, ymin, xmax, ymax = boundary.bounds
    r_min = math.floor((ymin - HEX_RADIUS_M) / (1.5 * HEX_RADIUS_M))
    r_max = math.ceil((ymax + HEX_RADIUS_M) / (1.5 * HEX_RADIUS_M))
    angles = np.radians(np.arange(30, 390, 60))
    dx = HEX_RADIUS_M * np.cos(angles)
    dy = HEX_RADIUS_M * np.sin(angles)
    half_width = SQRT3 * HEX_RADIUS_M / 2
    rows = []

    for r in range(r_min, r_max + 1):
        q_min = math.floor((xmin - half_width) / (SQRT3 * HEX_RADIUS_M) - r / 2)
        q_max = math.ceil((xmax + half_width) / (SQRT3 * HEX_RADIUS_M) - r / 2)
        for q in range(q_min, q_max + 1):
            center_x = SQRT3 * HEX_RADIUS_M * (q + r / 2)
            center_y = 1.5 * HEX_RADIUS_M * r
            polygon = Polygon(zip(center_x + dx, center_y + dy))
            if shapely.intersects(boundary, polygon):
                rows.append((q, r, f"{q}_{r}", polygon))

    if not rows:
        raise ValueError("A geometria territorial não intercepta a grade de 5 km.")
    return gpd.GeoDataFrame(
        rows, columns=("q", "r", "hex_id", "geometry"), geometry="geometry", crs=TARGET_CRS
    )


def state_abbreviation(value):
    if pd.isna(value):
        return None
    text = normalize_name(value)
    if text in {normalize_name(state) for state in LEGAL_AMAZON_STATES}:
        return text.upper()
    name = unicodedata.normalize("NFKD", str(value)).encode("ascii", "ignore")
    name = re.sub(r"[^a-zA-Z ]", "", name.decode("ascii").lower()).strip()
    if name in STATE_NAMES:
        return STATE_NAMES[name]
    try:
        code = str(int(float(value)))
    except (TypeError, ValueError, OverflowError):
        return None
    if len(code) > 2:
        code = str(int(code) // 100_000)
    return STATE_CODES.get(code.zfill(2))


def load_territory(path, layer=None, state_column=None):
    path = Path(path)
    selected_layer = layer
    if path.suffix.lower() == ".gpkg":
        layers = gpd.list_layers(path)["name"].tolist()
        if selected_layer is None:
            normalized_layers = {normalize_name(name): name for name in layers}
            selected_layer = next(
                (
                    normalized_layers[name]
                    for name in ("amazonialegal", "limiteamazonialegal")
                    if name in normalized_layers
                ),
                None,
            )
            if selected_layer is None:
                selected_layer = next(
                    (name for name in layers if normalize_name(name) == "estados"),
                    None,
                )
            if selected_layer is None and len(layers) == 1:
                selected_layer = layers[0]
            if selected_layer is None:
                raise ValueError(
                    "O GeoPackage contém várias camadas sem uma camada "
                    "Amazônia Legal identificável. Informe --territory-layer."
                )
        frame = gpd.read_file(path, layer=selected_layer)
    else:
        frame = gpd.read_file(path)

    if frame.empty or frame.crs is None:
        raise ValueError("A camada territorial está vazia ou não possui CRS definido.")

    is_state_layer = normalize_name(selected_layer or "") == "estados" or state_column is not None
    if is_state_layer:
        if state_column is None:
            candidates = {
                normalize_name(name): name
                for name in frame.columns
                if name != frame.geometry.name
            }
            state_column = next(
                (
                    candidates[name]
                    for name in (
                        "siglauf",
                        "abbrevstate",
                        "uf",
                        "cduf",
                        "codestate",
                        "coduf",
                        "cdgeocuf",
                        "namestate",
                        "nmuf",
                    )
                    if name in candidates
                ),
                None,
            )
        if state_column not in frame.columns:
            raise ValueError(
                "A camada estados precisa de uma coluna de UF/código; "
                "informe --state-column."
            )
        abbreviations = frame[state_column].map(state_abbreviation)
        selected = frame.loc[abbreviations.isin(LEGAL_AMAZON_STATES)].copy()
        found = set(abbreviations.loc[abbreviations.isin(LEGAL_AMAZON_STATES)])
        if found != LEGAL_AMAZON_STATES:
            missing = sorted(LEGAL_AMAZON_STATES - found)
            raise ValueError(
                f"A camada estados não contém as 9 UFs da Amazônia Legal; faltam {missing}."
            )
        frame = selected

    geometries = frame.geometry.dropna()
    geometries = geometries.loc[~geometries.is_empty].make_valid()
    if geometries.empty:
        raise ValueError("A geometria territorial não contém feições válidas.")
    boundary = shapely.union_all(geometries.to_numpy())
    boundary = gpd.GeoSeries([boundary], crs=frame.crs).to_crs(TARGET_CRS).iloc[0]
    if boundary.is_empty or not boundary.is_valid:
        raise ValueError("Não foi possível validar a geometria territorial reprojetada.")
    return boundary


def aggregate_csv_files(
    inputs, periods, boundary, chunk_size=DEFAULT_CHUNK_SIZE, group_by_day=False,
    through_utc=None,
):
    if chunk_size < 1:
        raise ValueError("chunk_size precisa ser maior que zero.")
    transformer = Transformer.from_crs(OUTPUT_CRS, TARGET_CRS, always_xy=True)
    boundary_wgs84 = gpd.GeoSeries([boundary], crs=TARGET_CRS).to_crs(OUTPUT_CRS).iloc[0]
    shapely.prepare(boundary)
    west, south, east, north = boundary_wgs84.bounds
    counts = Counter()
    selected_count = 0
    in_boundary_count = 0

    for item in inputs:
        header = pd.read_csv(item.path, nrows=0)
        columns = resolve_csv_columns(header.columns)
        usecols = list(columns.values())
        reader = pd.read_csv(
            item.path,
            usecols=usecols,
            chunksize=chunk_size,
            low_memory=False,
        )
        try:
            for chunk in reader:
                timestamps = pd.to_datetime(
                    chunk[columns["datetime"]], errors="coerce", utc=True
                )
                if timestamps.isna().any():
                    raise ValueError(
                        f"{item.path.name}: {int(timestamps.isna().sum())} valores "
                        "inválidos em DataHora."
                    )
                utc_dates = timestamps.dt.date
                outside_declared_coverage = (
                    utc_dates.lt(item.coverage_start_utc)
                    | utc_dates.gt(item.coverage_end_utc)
                )
                if outside_declared_coverage.any():
                    raise ValueError(
                        f"{item.path.name}: {int(outside_declared_coverage.sum())} "
                        "registros estão fora do intervalo UTC declarado no nome."
                    )
                try:
                    mask, years = reference_mask(
                        timestamps, chunk[columns["satellite"]], periods
                    )
                except ValueError as exc:
                    raise ValueError(f"{item.path.name}: {exc}") from exc
                if through_utc is not None:
                    mask &= utc_dates.le(through_utc)
                selected = chunk.loc[mask]
                if selected.empty:
                    continue
                if group_by_day:
                    selected_groups = timestamps.loc[mask].dt.tz_convert(
                        LOCAL_TIMEZONE
                    ).dt.date.map(date.toordinal).to_numpy(dtype=np.int64)
                else:
                    selected_groups = years.loc[mask].to_numpy(dtype=np.int64)
                lat = pd.to_numeric(
                    selected[columns["latitude"]], errors="coerce"
                ).to_numpy(dtype=float)
                lon = pd.to_numeric(
                    selected[columns["longitude"]], errors="coerce"
                ).to_numpy(dtype=float)
                valid = (
                    np.isfinite(lat)
                    & np.isfinite(lon)
                    & (np.abs(lat) <= 90)
                    & (np.abs(lon) <= 180)
                )
                if not valid.all():
                    raise ValueError(
                        f"{item.path.name}: {int((~valid).sum())} coordenadas "
                        "inválidas em registros selecionados."
                    )

                in_bounds = (
                    (lon >= west)
                    & (lon <= east)
                    & (lat >= south)
                    & (lat <= north)
                )
                selected_count += len(selected)
                if not in_bounds.any():
                    continue
                x, y = transformer.transform(lon[in_bounds], lat[in_bounds])
                x, y = np.asarray(x), np.asarray(y)
                projected_points = shapely.points(x, y)
                inside = shapely.covers(boundary, projected_points)
                in_boundary_count += int(inside.sum())
                if not inside.any():
                    continue

                q, r = hex_coordinates(x[inside], y[inside])
                grouped = np.column_stack((selected_groups[in_bounds][inside], q, r))
                unique, amounts = np.unique(grouped, axis=0, return_counts=True)
                for (year, axial_q, axial_r), amount in zip(unique, amounts):
                    counts[(int(year), int(axial_q), int(axial_r))] += int(amount)
        finally:
            reader.close()

    return counts, {
        "selected_reference_records": selected_count,
        "records_inside_territory": in_boundary_count,
    }


def sensor_period_label(years):
    if not years:
        return ""
    groups = []
    start = previous = years[0]
    sensor = reference_sensor(start)
    for year in years[1:]:
        current_sensor = reference_sensor(year)
        if year != previous + 1 or current_sensor != sensor:
            groups.append((sensor, start, previous))
            sensor, start = current_sensor, year
        previous = year
    groups.append((sensor, start, previous))
    return "; ".join(
        f"{name} {start}-{end}" if start != end else f"{name} {start}"
        for name, start, end in groups
    )


def build_anomaly_layer(grid, counts, target_year, baseline_years, missing_years):
    current_counts = []
    means = []
    deviations = []
    deviation_percentages = []
    for q, r in zip(grid["q"], grid["r"]):
        current = counts.get((target_year, int(q), int(r)), 0)
        baseline = [
            counts.get((year, int(q), int(r)), 0)
            for year in baseline_years
        ]
        mean = sum(baseline) / len(baseline) if baseline else None
        deviation = current - mean if mean is not None else None
        percent = (
            deviation * 100 / mean
            if mean is not None and mean != 0
            else None
        )
        current_counts.append(current)
        means.append(mean)
        deviations.append(deviation)
        deviation_percentages.append(percent)

    result = grid.drop(columns=["q", "r"]).copy()
    result["focos_atual_noaa20"] = current_counts
    result["media_10a_ref"] = means
    result["sensor_ref_periodo"] = sensor_period_label(baseline_years)
    result["desvio_abs"] = deviations
    result["desvio_pct"] = deviation_percentages
    result["baseline_years_count"] = len(baseline_years)
    result["baseline_years"] = ",".join(map(str, baseline_years))
    result["baseline_missing_years"] = ",".join(map(str, missing_years))
    for field in (
        "uf",
        "municipio",
        "uso_predominante",
        "fundiario_predominante",
        "pm25_dias_acima_15",
        "pm25_max_dias_consecutivos",
        "pm25_sampling_method",
        "pm25_source_scale_m",
    ):
        result[field] = None
    return result


def write_outputs(layer, metadata, output_path):
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    temp_geojson = output_path.with_name(output_path.stem + ".tmp.geojson")
    temp_metadata = output_path.with_name(output_path.stem + ".metadata.tmp.json")
    metadata_path = output_path.with_name(output_path.stem + ".metadata.json")
    try:
        layer.to_crs(OUTPUT_CRS).to_file(temp_geojson, driver="GeoJSON")
        temp_geojson.replace(output_path)
        temp_metadata.write_text(
            json.dumps(metadata, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        temp_metadata.replace(metadata_path)
    finally:
        if temp_geojson.exists():
            temp_geojson.unlink()
        if temp_metadata.exists():
            temp_metadata.unlink()
    return metadata_path


def run_pipeline(
    input_dir,
    territory_path,
    output_path,
    target_start,
    target_end,
    territory_layer=None,
    state_column=None,
    chunk_size=DEFAULT_CHUNK_SIZE,
):
    if target_start.year != target_end.year or target_start > target_end:
        raise ValueError(
            "target-start e target-end devem formar um período crescente "
            "dentro do mesmo ano."
        )
    target_year = target_start.year
    if target_year < REFERENCE_SWITCH_YEAR:
        raise ValueError(
            f"O ano-alvo precisa ser {REFERENCE_SWITCH_YEAR} ou posterior para usar NOAA-20."
        )

    inputs = discover_csv_inputs(Path(input_dir))
    if not coverage_contains(inputs, target_start, target_end):
        utc_start, utc_end = required_utc_dates(target_start, target_end)
        raise ValueError(
            f"A cobertura dos CSVs não inclui todo o período-alvo local "
            f"{target_start}–{target_end} ({utc_start}–{utc_end} UTC)."
        )

    baseline_years, missing_years, baseline_periods = choose_complete_baseline_years(
        target_start, target_end, inputs
    )
    periods = dict(baseline_periods)
    periods[target_year] = (target_start, target_end)
    processing_inputs = inputs_for_periods(inputs, periods)
    if missing_years:
        logging.warning(
            "Anos históricos sem cobertura completa e excluídos da média: %s",
            ", ".join(map(str, missing_years)),
        )
    if not baseline_years:
        logging.warning(
            "Nenhum ano histórico completo; a média e a anomalia serão nulas."
        )

    boundary = load_territory(territory_path, territory_layer, state_column)
    grid = generate_hex_grid(boundary)
    counts, record_summary = aggregate_csv_files(
        processing_inputs, periods, boundary, chunk_size=chunk_size
    )
    layer = build_anomaly_layer(
        grid, counts, target_year, baseline_years, missing_years
    )

    metadata = {
        "updated_utc": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "source": "INPE BDQueimadas",
        "source_files": [item.path.name for item in processing_inputs],
        "source_coverage_utc": [
            {
                "file": item.path.name,
                "start": item.coverage_start_utc.isoformat(),
                "end": item.coverage_end_utc.isoformat(),
            }
            for item in processing_inputs
        ],
        "coverage_validation": (
            "Declared inclusive UTC dates parsed from filenames; this does not "
            "verify feed availability within a declared interval."
        ),
        "target_period_local": {
            "start": target_start.isoformat(),
            "end": target_end.isoformat(),
            "timezone": LOCAL_TIMEZONE,
            "window": "10:00 inclusive to 22:00 exclusive",
        },
        "sensor_policy": {
            "historical_until_2019": "NPP-375",
            "from_2020": "NOAA-20",
            "NOAA-21_in_reference": False,
        },
        "baseline_years_used": baseline_years,
        "baseline_years_missing": missing_years,
        "baseline_years_count": len(baseline_years),
        "sensor_ref_periodo": sensor_period_label(baseline_years),
        "hex_side_m": HEX_RADIUS_M,
        "hex_grid_crs": TARGET_CRS,
        "output_crs": OUTPUT_CRS,
        "projection_note": (
            "EPSG:5880 is not equal-area and does not eliminate area distortion."
        ),
        "boundary_scope": (
            "Point counts are restricted to the supplied territory; intersecting "
            "hexagons retain their full 5 km geometry."
        ),
        "pm25_status": "not_sampled_by_this_pipeline",
        **record_summary,
    }
    metadata_path = write_outputs(layer, metadata, output_path)
    logging.info("GeoJSON escrito em %s.", output_path)
    logging.info("Metadados escritos em %s.", metadata_path)
    logging.info(
        "Hexágonos: %s; focos selecionados: %s; dentro do território: %s.",
        len(layer),
        record_summary["selected_reference_records"],
        record_summary["records_inside_territory"],
    )
    return layer, metadata


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", required=True, type=Path)
    parser.add_argument("--territory", required=True, type=Path)
    parser.add_argument(
        "--territory-layer",
        help="Camada da Amazônia Legal; por padrão tenta detectá-la ou usa 'estados'.",
    )
    parser.add_argument(
        "--state-column",
        help="Coluna de UF/código caso a camada selecionada seja 'estados'.",
    )
    parser.add_argument("--target-start", required=True, type=parse_date)
    parser.add_argument("--target-end", required=True, type=parse_date)
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("data/live/anomalia_hex_5km.geojson"),
    )
    parser.add_argument(
        "--chunk-size", type=int, default=DEFAULT_CHUNK_SIZE
    )
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    run_pipeline(
        args.input_dir,
        args.territory,
        args.output,
        args.target_start,
        args.target_end,
        territory_layer=args.territory_layer,
        state_column=args.state_column,
        chunk_size=args.chunk_size,
    )


if __name__ == "__main__":
    main()
