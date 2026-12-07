"""Rebuild and atomically migrate the affected 2019 fishnet counts."""

import argparse
from contextlib import closing
from datetime import date
import gzip
import hashlib
import json
from pathlib import Path
import sqlite3

import shapely

if __package__:
    from .etl_fishnet_anomalia import CsvInput, aggregate_csv_files, load_territory
    from .incremental_fishnet import file_hash
else:
    from etl_fishnet_anomalia import CsvInput, aggregate_csv_files, load_territory
    from incremental_fishnet import file_hash


OLD_POLICY = "NPP-375 before 2019; NOAA-20 from 2019; 10:00-22:00"
NEW_POLICY = "NPP-375 before 2020; NOAA-20 from 2020; 10:00-22:00"


def build(database, territory, input_dir, output):
    boundary = load_territory(territory)
    with closing(sqlite3.connect(database)) as db:
        metadata = dict(db.execute("SELECT key, value FROM metadata"))
        if metadata.get("sensor_policy") != OLD_POLICY:
            raise ValueError("A base não usa a política de referência anterior.")
        expected = hashlib.sha256(shapely.normalize(boundary).wkb).hexdigest()
        if metadata.get("boundary_sha256") != expected:
            raise ValueError("O território não corresponde à base da fishnet.")
        sources = []
        for year in (2019, 2020):
            start, end = f"{year}-01-01", f"{year}-12-31"
            row = db.execute("SELECT end, name, sha256 FROM sources WHERE start = ?", (start,)).fetchone()
            if not row or row[0] != end:
                raise ValueError(f"Fonte anual necessária não encontrada: {year}.")
            path = input_dir / row[1]
            if file_hash(path) != row[2]:
                raise ValueError(f"A fonte histórica não corresponde à base: {path}.")
            item = CsvInput(path, date.fromisoformat(start), date.fromisoformat(end))
            counts, _ = aggregate_csv_files([item], {2019: (date(2019, 1, 1), date(2019, 12, 31))}, boundary, group_by_day=True)
            sources.append({
                "start": start, "end": end, "sha256": row[2],
                "counts": [[date.fromordinal(day).isoformat(), q, r, count]
                           for (day, q, r), count in sorted(counts.items())],
            })
    patch = {"version": 1, "boundary_sha256": expected, "sources": sources}
    with gzip.open(output, "wt", encoding="utf-8") as file:
        json.dump(patch, file, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def apply(database, territory, patch_path):
    boundary = load_territory(territory)
    expected = hashlib.sha256(shapely.normalize(boundary).wkb).hexdigest()
    with gzip.open(patch_path, "rt", encoding="utf-8") as file:
        patch = json.load(file)
    if patch.get("version") != 1 or patch.get("boundary_sha256") != expected:
        raise ValueError("Correção histórica incompatível com o território.")
    sources = patch.get("sources")
    if not isinstance(sources, list) or [item.get("start") for item in sources] != ["2019-01-01", "2020-01-01"]:
        raise ValueError("Fontes da correção histórica inválidas.")
    with closing(sqlite3.connect(database)) as db:
        db.execute("PRAGMA foreign_keys = ON")
        metadata = dict(db.execute("SELECT key, value FROM metadata"))
        expected_metadata = {"schema_version": "1", "boundary_sha256": expected,
                             "grid_crs": "EPSG:5880", "hex_side_m": "2500.0",
                             "timezone": "America/Manaus"}
        if any(metadata.get(key) != value for key, value in expected_metadata.items()):
            raise ValueError("A configuração da base não corresponde à correção histórica.")
        if metadata.get("sensor_policy") == NEW_POLICY:
            return
        if metadata.get("sensor_policy") != OLD_POLICY:
            raise ValueError("Política da base incompatível com a migração.")
        with db:
            for source in sources:
                row = db.execute("SELECT end, sha256 FROM sources WHERE start = ?", (source["start"],)).fetchone()
                if row != (source.get("end"), source.get("sha256")):
                    raise ValueError(f"Fonte alterada ou ausente: {source['start']}.")
                counts = source.get("counts")
                if not isinstance(counts, list) or any(
                    not isinstance(item, list) or len(item) != 4 or
                    not isinstance(item[0], str) or not item[0].startswith("2019-") or
                    any(not isinstance(value, int) or isinstance(value, bool) for value in item[1:]) or item[3] <= 0
                    for item in counts
                ):
                    raise ValueError("Contagens da correção histórica inválidas.")
                db.execute("DELETE FROM daily_counts WHERE source_start = ? AND local_date BETWEEN '2019-01-01' AND '2019-12-31'", (source["start"],))
                db.executemany("INSERT INTO daily_counts VALUES (?, ?, ?, ?, ?)",
                               ((source["start"], *item) for item in counts))
            db.execute("UPDATE metadata SET value = ? WHERE key = 'sensor_policy'", (NEW_POLICY,))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--territory", type=Path, required=True)
    parser.add_argument("--patch", type=Path, required=True)
    parser.add_argument("--build-from", type=Path)
    args = parser.parse_args()
    if args.build_from:
        build(args.database, args.territory, args.build_from, args.patch)
    else:
        apply(args.database, args.territory, args.patch)


if __name__ == "__main__":
    main()
