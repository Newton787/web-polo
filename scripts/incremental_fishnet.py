"""Build a persistent daily fishnet count database from BDQueimadas CSVs."""

import argparse
from contextlib import closing
from datetime import date, timedelta
import hashlib
import json
import logging
from pathlib import Path
import sqlite3

import geopandas as gpd
import shapely

try:
    from .etl_fishnet_anomalia import (
        BASELINE_YEARS,
        DEFAULT_CHUNK_SIZE,
        LOCAL_TIMEZONE,
        TARGET_CRS,
        HEX_RADIUS_M,
        REFERENCE_SWITCH_YEAR,
        CsvInput,
        aggregate_csv_files,
        build_anomaly_layer,
        coverage_contains,
        date_in_year,
        discover_csv_inputs,
        generate_hex_grid,
        load_territory,
        parse_date,
        sensor_period_label,
    )
except ImportError:
    from etl_fishnet_anomalia import (
        BASELINE_YEARS,
        DEFAULT_CHUNK_SIZE,
        LOCAL_TIMEZONE,
        TARGET_CRS,
        HEX_RADIUS_M,
        REFERENCE_SWITCH_YEAR,
        CsvInput,
        aggregate_csv_files,
        build_anomaly_layer,
        coverage_contains,
        date_in_year,
        discover_csv_inputs,
        generate_hex_grid,
        load_territory,
        parse_date,
        sensor_period_label,
    )


PERIOD_DAYS = (1, 3, 7, 15, 30)
SCHEMA_VERSION = "1"


def file_hash(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def open_database(path, boundary):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.execute("PRAGMA foreign_keys = ON")
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sources (
            start TEXT PRIMARY KEY,
            end TEXT NOT NULL,
            name TEXT NOT NULL,
            sha256 TEXT NOT NULL,
            size INTEGER NOT NULL,
            mtime_ns INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS daily_counts (
            source_start TEXT NOT NULL REFERENCES sources(start),
            local_date TEXT NOT NULL,
            q INTEGER NOT NULL,
            r INTEGER NOT NULL,
            count INTEGER NOT NULL CHECK(count > 0),
            PRIMARY KEY (source_start, local_date, q, r)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS counts_date ON daily_counts(local_date);
        """
    )
    expected = {
        "schema_version": SCHEMA_VERSION,
        "boundary_sha256": hashlib.sha256(shapely.normalize(boundary).wkb).hexdigest(),
        "grid_crs": TARGET_CRS,
        "hex_side_m": str(HEX_RADIUS_M),
        "timezone": LOCAL_TIMEZONE,
        "sensor_policy": "NPP-375 before 2020; NOAA-20 from 2020; 10:00-22:00",
    }
    existing = dict(db.execute("SELECT key, value FROM metadata"))
    legacy = dict(expected)
    legacy["boundary_sha256"] = hashlib.sha256(boundary.wkb).hexdigest()
    if existing == legacy and existing != expected:
        with db:
            db.execute(
                "UPDATE metadata SET value = ? WHERE key = 'boundary_sha256'",
                (expected["boundary_sha256"],),
            )
        existing = expected
    if existing and existing != expected:
        db.close()
        raise ValueError(
            "A base incremental usa outro território ou outra configuração. "
            "Crie uma nova base e reimporte as fontes."
        )
    if not existing:
        with db:
            db.executemany("INSERT INTO metadata VALUES (?, ?)", expected.items())
    return db


def save_territory(boundary, output):
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(output.stem + ".tmp.gpkg")
    try:
        gpd.GeoDataFrame(
            {"name": ["amazonia_legal"]}, geometry=[boundary], crs=TARGET_CRS
        ).to_file(temporary, layer="amazonia_legal", driver="GPKG")
        temporary.replace(output)
    finally:
        if temporary.exists():
            temporary.unlink()


def import_inputs(
    db, inputs, boundary, chunk_size=DEFAULT_CHUNK_SIZE, replace_daily=False,
    trim_final_utc_day=False,
):
    for item in inputs:
        trim = trim_final_utc_day and item == inputs[-1]
        effective_end = item.coverage_end_utc - timedelta(days=1) if trim else item.coverage_end_utc
        if effective_end < item.coverage_start_utc:
            raise ValueError("Não é possível remover o último dia de uma fonte diária.")
        start, end = item.coverage_start_utc.isoformat(), effective_end.isoformat()
        stat = item.path.stat()
        existing = db.execute(
            "SELECT end, sha256, size, mtime_ns FROM sources WHERE start = ?", (start,)
        ).fetchone()
        replacing = False
        if existing:
            old_end, old_hash, old_size, old_mtime = existing
            if old_end != end:
                raise ValueError(f"Intervalo alterado para {item.path.name}; reimporte em nova base.")
            if stat.st_size != old_size or stat.st_mtime_ns != old_mtime:
                if file_hash(item.path) != old_hash:
                    if not replace_daily or start != end:
                        raise ValueError(
                            f"Fonte {item.path.name} foi alterada; crie uma nova base "
                            "ou autorize a substituição da fonte diária."
                        )
                    replacing = True
                else:
                    with db:
                        db.execute(
                            "UPDATE sources SET size = ?, mtime_ns = ? WHERE start = ?",
                            (stat.st_size, stat.st_mtime_ns, start),
                        )
            if not replacing:
                logging.info("Fonte já importada: %s", item.path.name)
                continue
        if not replacing:
            overlap = db.execute(
                "SELECT name FROM sources WHERE start <= ? AND end >= ? LIMIT 1", (end, start)
            ).fetchone()
            if overlap:
                raise ValueError(f"{item.path.name} sobrepõe a fonte já importada {overlap[0]}.")

        logging.info("Importando %s", item.path.name)
        checksum = file_hash(item.path)
        periods = {
            year: (date(year, 1, 1), date(year, 12, 31))
            for year in range(item.coverage_start_utc.year - 1, item.coverage_end_utc.year + 1)
        }
        counts, summary = aggregate_csv_files(
            [item], periods, boundary, chunk_size=chunk_size, group_by_day=True,
            through_utc=effective_end if trim else None,
        )
        after = item.path.stat()
        if (stat.st_size, stat.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise ValueError(f"Fonte {item.path.name} mudou durante a importação.")
        with db:
            if replacing:
                db.execute("DELETE FROM daily_counts WHERE source_start = ?", (start,))
                db.execute("DELETE FROM sources WHERE start = ?", (start,))
            db.execute(
                "INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?)",
                (start, end, item.path.name, checksum, stat.st_size, stat.st_mtime_ns),
            )
            db.executemany(
                "INSERT INTO daily_counts VALUES (?, ?, ?, ?, ?)",
                (
                    (start, date.fromordinal(day).isoformat(), q, r, count)
                    for (day, q, r), count in counts.items()
                ),
            )
        logging.info(
            "Importada %s: %s registros dentro do território.",
            item.path.name,
            summary["records_inside_territory"],
        )


def shifted_period(start, end, years_back):
    def shift(value):
        return date_in_year(value.year - years_back, value.month, value.day)

    return shift(start), shift(end)


def read_sources(db):
    return [
        CsvInput(Path(name), date.fromisoformat(start), date.fromisoformat(end))
        for start, end, name in db.execute(
            "SELECT start, end, name FROM sources ORDER BY start"
        )
    ]


def query_counts(db, start, end, sources):
    if start > end or start.year < REFERENCE_SWITCH_YEAR:
        raise ValueError(
            "O período-alvo precisa ser crescente e usar apenas NOAA-20 "
            f"(desde {REFERENCE_SWITCH_YEAR})."
        )
    if not coverage_contains(sources, start, end):
        raise ValueError(f"Cobertura UTC incompleta para o período local {start} a {end}.")
    periods = [(end.year, start, end)]
    missing = []
    for offset in range(1, BASELINE_YEARS + 1):
        baseline_start, baseline_end = shifted_period(start, end, offset)
        label = end.year - offset
        if coverage_contains(sources, baseline_start, baseline_end):
            periods.append((label, baseline_start, baseline_end))
        else:
            missing.append(label)
    counts = {}
    for label, period_start, period_end in periods:
        for q, r, count in db.execute(
            "SELECT q, r, SUM(count) FROM daily_counts "
            "WHERE local_date BETWEEN ? AND ? GROUP BY q, r",
            (period_start.isoformat(), period_end.isoformat()),
        ):
            counts[(label, q, r)] = count
    years = sorted(label for label, _, _ in periods[1:])
    return counts, years, sorted(missing), periods


def export_periods(db, boundary, end, output_dir):
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    sources = read_sources(db)
    for days in PERIOD_DAYS:
        start = end - timedelta(days=days - 1)
        if not coverage_contains(sources, start, end):
            raise ValueError(f"Cobertura UTC incompleta para o período local {start} a {end}.")
    grid = generate_hex_grid(boundary)
    web_grid = grid[["hex_id", "geometry"]].to_crs("EPSG:4326")
    if web_grid.geometry.is_empty.any() or not web_grid.geometry.is_valid.all():
        raise ValueError("A grade não pôde ser reprojetada em EPSG:4326.")
    web_grid.geometry = shapely.set_precision(web_grid.geometry.to_numpy(), 0.000001)
    grid_path = output_dir / "anomalia_hex_5km_grid.geojson"
    temp_grid = output_dir / "anomalia_hex_5km_grid.tmp.geojson"
    try:
        web_grid.to_file(temp_grid, driver="GeoJSON")
        temp_grid.replace(grid_path)
    finally:
        if temp_grid.exists():
            temp_grid.unlink()

    for days in PERIOD_DAYS:
        start = end - timedelta(days=days - 1)
        counts, years, missing, periods = query_counts(db, start, end, sources)
        layer = build_anomaly_layer(grid, counts, end.year, years, missing)
        reference_calendar_years = sorted(
            {year for _, first, last in periods[1:] for year in range(first.year, last.year + 1)}
        )
        layer["sensor_ref_periodo"] = sensor_period_label(reference_calendar_years)
        fields = ["focos_atual_noaa20", "media_10a_ref", "desvio_abs", "desvio_pct"]
        default = [0, 0.0, 0.0, None] if years else [0, None, None, None]
        changed = layer.loc[
            (layer["focos_atual_noaa20"] != 0)
            | (layer["media_10a_ref"].notna() & (layer["media_10a_ref"] != 0))
        ]
        values = {}
        for row in changed[["hex_id", *fields]].itertuples(index=False, name=None):
            values[row[0]] = [
                None if value is None or value != value else value for value in row[1:]
            ]
        payload = {
            "source": "INPE BDQueimadas",
            "grid": grid_path.name,
            "fields": fields,
            "default_values": default,
            "values_by_hex_id": values,
            "target_period_local": {
                "start": start.isoformat(),
                "end": end.isoformat(),
                "timezone": LOCAL_TIMEZONE,
                "window": "10:00 inclusive to 22:00 exclusive",
            },
            "coverage_validation": (
                "Declared UTC coverage from source filenames; feed completeness "
                "within each interval is not verified."
            ),
            "baseline_years_used": years,
            "baseline_years_missing": missing,
            "baseline_years_count": len(years),
            "baseline_periods_local": [
                {"label": label, "start": first.isoformat(), "end": last.isoformat()}
                for label, first, last in periods[1:]
            ],
            "sensor_ref_periodo": sensor_period_label(reference_calendar_years),
            "hex_side_m": HEX_RADIUS_M,
            "hex_grid_crs": TARGET_CRS,
            "output_crs": "EPSG:4326",
            "pm25_status": "not_sampled_by_this_pipeline",
        }
        output = output_dir / f"anomalia_hex_5km_{days}d.json"
        temporary = output.with_suffix(".tmp.json")
        try:
            with temporary.open("w", encoding="utf-8") as stream:
                json.dump(payload, stream, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            temporary.replace(output)
        finally:
            if temporary.exists():
                temporary.unlink()
        logging.info("Exportado: %s", output)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", required=True, type=Path)
    parser.add_argument("--territory", required=True, type=Path)
    parser.add_argument("--territory-layer")
    parser.add_argument("--state-column")
    commands = parser.add_subparsers(dest="command", required=True)
    ingest = commands.add_parser("import")
    ingest.add_argument("--input-dir", required=True, type=Path)
    ingest.add_argument("--from-utc", type=parse_date)
    ingest.add_argument("--chunk-size", type=int, default=DEFAULT_CHUNK_SIZE)
    ingest.add_argument("--replace-daily", action="store_true")
    ingest.add_argument(
        "--trim-final-utc-day", action="store_true",
        help="Ignora o último dia UTC do último CSV, caso a extração seja parcial.",
    )
    export = commands.add_parser("export")
    export.add_argument("--end", required=True, type=parse_date)
    export.add_argument("--output-dir", required=True, type=Path)
    territory = commands.add_parser("export-territory")
    territory.add_argument("--output", required=True, type=Path)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    boundary = load_territory(args.territory, args.territory_layer, args.state_column)
    if args.command == "export-territory":
        save_territory(boundary, args.output)
        return
    with closing(open_database(args.database, boundary)) as db:
        if args.command == "import":
            inputs = discover_csv_inputs(args.input_dir)
            if args.from_utc:
                inputs = [item for item in inputs if item.coverage_end_utc >= args.from_utc]
            if not inputs:
                raise ValueError("Nenhum arquivo no período de importação selecionado.")
            import_inputs(
                db, inputs, boundary, args.chunk_size, args.replace_daily,
                args.trim_final_utc_day,
            )
        else:
            export_periods(db, boundary, args.end, args.output_dir)


if __name__ == "__main__":
    main()
