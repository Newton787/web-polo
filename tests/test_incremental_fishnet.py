import json
import gzip
import hashlib
import sqlite3
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

import pandas as pd
import shapely
from pyproj import Transformer
from shapely.geometry import box

from scripts.etl_fishnet_anomalia import (
    aggregate_csv_files,
    discover_csv_inputs,
    hex_coordinates,
)
from scripts.incremental_fishnet import (
    export_periods,
    import_inputs,
    open_database,
    query_counts,
    read_sources,
    save_territory,
)
from scripts.fetch_bdqueimadas_daily import dates_to_fetch
from scripts.etl_fishnet_anomalia import load_territory
from scripts.migrate_reference_2020 import OLD_POLICY, NEW_POLICY, apply


class IncrementalFishnetTests(unittest.TestCase):
    def test_reference_migration_is_atomic_and_preserves_other_years(self):
        boundary = box(0, 0, 1000, 1000)
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            database = root / "counts.sqlite"
            db = open_database(database, boundary)
            with db:
                db.execute("UPDATE metadata SET value = ? WHERE key = 'sensor_policy'", (OLD_POLICY,))
                for year in (2019, 2020):
                    start = f"{year}-01-01"
                    db.execute("INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?)",
                               (start, f"{year}-12-31", f"{year}.csv", f"hash{year}", 1, 1))
                db.executemany("INSERT INTO daily_counts VALUES (?, ?, ?, ?, ?)", [
                    ("2019-01-01", "2019-01-01", 1, 2, 4),
                    ("2020-01-01", "2019-12-31", 1, 2, 5),
                    ("2020-01-01", "2020-01-01", 1, 2, 6),
                ])
            db.close()
            payload = {"version": 1, "boundary_sha256": hashlib.sha256(shapely.normalize(boundary).wkb).hexdigest(),
                       "sources": [
                           {"start": "2019-01-01", "end": "2019-12-31", "sha256": "hash2019",
                            "counts": [["2019-01-01", 1, 2, 9]]},
                           {"start": "2020-01-01", "end": "2020-12-31", "sha256": "wrong", "counts": []},
                       ]}
            patch_file = root / "patch.json.gz"
            def write_patch():
                with gzip.open(patch_file, "wt", encoding="utf-8") as file:
                    json.dump(payload, file)
            write_patch()
            with patch("scripts.migrate_reference_2020.load_territory", return_value=boundary):
                with self.assertRaisesRegex(ValueError, "Fonte alterada"):
                    apply(database, None, patch_file)
                db = sqlite3.connect(database)
                self.assertEqual(db.execute("SELECT count FROM daily_counts WHERE local_date='2019-01-01'").fetchone()[0], 4)
                db.close()
                payload["sources"][1]["sha256"] = "hash2020"
                write_patch()
                apply(database, None, patch_file)
                apply(database, None, patch_file)
            db = open_database(database, boundary)
            self.assertEqual(dict(db.execute("SELECT key,value FROM metadata"))["sensor_policy"], NEW_POLICY)
            self.assertEqual(db.execute("SELECT local_date,count FROM daily_counts ORDER BY local_date").fetchall(),
                             [("2019-01-01", 9), ("2020-01-01", 6)])
            db.close()

    def test_daily_ingestion_idempotence_and_year_boundary(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            raw = root / "raw"
            raw.mkdir()
            rows = {
                "20151231": [],
                "20160101": [
                    ("2016-01-01 01:00:00", "NPP-375", -54.0, 0.0),
                    ("2016-01-01 15:00:00", "NPP-375", -54.0, 0.0),
                    ("2016-01-01 15:00:00", "NPP-375D", -54.0, 0.0),
                ],
                "20160102": [],
                "20251231": [],
                "20260101": [
                    ("2026-01-01 01:00:00", "NOAA-20", -54.0, 0.0),
                    ("2026-01-01 15:00:00", "NOAA-20", -54.0, 0.0),
                    ("2026-01-01 15:00:00", "NOAA-21", -54.0, 0.0),
                ],
                "20260102": [],
            }
            for day, records in rows.items():
                pd.DataFrame(
                    records, columns=["data_hora_gmt", "satelite", "lon", "lat"]
                ).to_csv(raw / f"focos_diario_br_{day}.csv", index=False)
            x, y = Transformer.from_crs(
                "EPSG:4326", "EPSG:5880", always_xy=True
            ).transform(-54.0, 0.0)
            boundary = box(x - 10000, y - 10000, x + 10000, y + 10000)
            inputs = discover_csv_inputs(raw)
            db = open_database(root / "counts.sqlite", boundary)
            try:
                import_inputs(db, inputs, boundary, chunk_size=2)
                import_inputs(db, inputs, boundary, chunk_size=2)
                sources = read_sources(db)
                counts, years, missing, periods = query_counts(
                    db, date(2025, 12, 31), date(2026, 1, 1), sources
                )
                self.assertEqual(years, [2016])
                self.assertEqual(len(missing), 9)
                self.assertEqual(
                    periods[-1], (2016, date(2015, 12, 31), date(2016, 1, 1))
                )
                self.assertEqual(sum(v for (year, _, _), v in counts.items() if year == 2026), 2)
                self.assertEqual(sum(v for (year, _, _), v in counts.items() if year == 2016), 2)
                with self.assertRaisesRegex(ValueError, "Cobertura UTC incompleta"):
                    query_counts(db, date(2026, 1, 2), date(2026, 1, 2), sources)
                modified = raw / "focos_diario_br_20260101.csv"
                modified.write_text(modified.read_text() + "\n", encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "foi alterada"):
                    import_inputs(db, inputs, boundary, chunk_size=2)
                pd.DataFrame(
                    [("2026-01-01 15:00:00", "NOAA-20", -54.0, 0.0)],
                    columns=["data_hora_gmt", "satelite", "lon", "lat"],
                ).to_csv(modified, index=False)
                import_inputs(db, inputs, boundary, chunk_size=2, replace_daily=True)
                updated, _, _, _ = query_counts(
                    db, date(2025, 12, 31), date(2026, 1, 1), read_sources(db)
                )
                self.assertEqual(
                    sum(v for (year, _, _), v in updated.items() if year == 2026), 1
                )
            finally:
                db.close()

    def test_daily_and_original_aggregation_match(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "bdqueimadas_2025-01-01_2025-01-02.csv"
            pd.DataFrame(
                {
                    "DataHora": ["2025-01-01 15:00:00", "2025-01-02 01:00:00"],
                    "Satelite": ["NOAA-20", "NOAA-20"],
                    "Latitude": [0.0, 0.0],
                    "Longitude": [-54.0, -54.0],
                }
            ).to_csv(path, index=False)
            x, y = Transformer.from_crs(
                "EPSG:4326", "EPSG:5880", always_xy=True
            ).transform(-54.0, 0.0)
            boundary = box(x - 10000, y - 10000, x + 10000, y + 10000)
            inputs = discover_csv_inputs(path.parent)
            periods = {2025: (date(2025, 1, 1), date(2025, 1, 1))}
            annual, _ = aggregate_csv_files(inputs, periods, boundary)
            daily, _ = aggregate_csv_files(inputs, periods, boundary, group_by_day=True)
            self.assertEqual(
                annual,
                {(date.fromordinal(day).year, q, r): count for (day, q, r), count in daily.items()},
            )

    def test_sparse_exports_and_daily_download_plan(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            x, y = Transformer.from_crs(
                "EPSG:4326", "EPSG:5880", always_xy=True
            ).transform(-54.0, -5.0)
            boundary = box(x - 100, y - 100, x + 100, y + 100)
            q, r = hex_coordinates([x], [y])
            q, r = int(q[0]), int(r[0])
            db = open_database(root / "counts.sqlite", boundary)
            try:
                with db:
                    db.executemany(
                        "INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?)",
                        [
                            ("2025-01-01", "2025-01-31", "2025.csv", "hash", 0, 0),
                            ("2026-01-01", "2026-01-31", "2026.csv", "hash", 0, 0),
                            ("2026-02-01", "2026-02-01", "day.csv", "hash", 0, 0),
                        ],
                    )
                    db.executemany(
                        "INSERT INTO daily_counts VALUES (?, ?, ?, ?, ?)",
                        [
                            ("2025-01-01", "2025-01-01", q, r, 1),
                            ("2026-01-01", "2026-01-01", q, r, 2),
                        ],
                    )
                self.assertEqual(
                    dates_to_fetch(db, date(2026, 2, 3)),
                    [date(2026, 2, 1), date(2026, 2, 2), date(2026, 2, 3)],
                )
                export_periods(db, boundary, date(2026, 1, 30), root / "out")
                payload = json.loads(
                    (root / "out" / "anomalia_hex_5km_30d.json").read_text(encoding="utf-8")
                )
                self.assertEqual(
                    payload["values_by_hex_id"][f"{q}_{r}"], [2, 1.0, 1.0, 100.0]
                )
                self.assertEqual(payload["default_values"], [0, 0.0, 0.0, None])
                self.assertEqual(payload["baseline_years_count"], 1)
                self.assertTrue((root / "out" / payload["grid"]).is_file())
            finally:
                db.close()

    def test_partial_last_utc_day_can_be_replaced_by_daily_source(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            raw = root / "raw"
            daily = root / "daily"
            raw.mkdir()
            daily.mkdir()
            columns = ["DataHora", "Satelite", "Latitude", "Longitude"]
            pd.DataFrame(
                [
                    ("2026-01-01 15:00:00", "NOAA-20", 0.0, -54.0),
                    ("2026-01-02 01:00:00", "NOAA-20", 0.0, -54.0),
                ],
                columns=columns,
            ).to_csv(raw / "bdqueimadas_2026-01-01_2026-01-02.csv", index=False)
            pd.DataFrame(
                [("2026-01-02 01:00:00", "NOAA-20", 0.0, -54.0)],
                columns=columns,
            ).to_csv(daily / "focos_diario_br_20260102.csv", index=False)
            x, y = Transformer.from_crs(
                "EPSG:4326", "EPSG:5880", always_xy=True
            ).transform(-54.0, 0.0)
            boundary = box(x - 10000, y - 10000, x + 10000, y + 10000)
            db = open_database(root / "counts.sqlite", boundary)
            try:
                import_inputs(db, discover_csv_inputs(raw), boundary, trim_final_utc_day=True)
                self.assertEqual(read_sources(db)[0].coverage_end_utc, date(2026, 1, 1))
                self.assertEqual(db.execute("SELECT SUM(count) FROM daily_counts").fetchone()[0], 1)
                import_inputs(db, discover_csv_inputs(daily), boundary)
                self.assertEqual(db.execute("SELECT SUM(count) FROM daily_counts").fetchone()[0], 2)
            finally:
                db.close()

    def test_exported_territory_reopens_same_database(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            x, y = Transformer.from_crs(
                "EPSG:4326", "EPSG:5880", always_xy=True
            ).transform(-54.0, -5.0)
            boundary = box(x - 100, y - 100, x + 100, y + 100)
            db = open_database(root / "counts.sqlite", boundary)
            db.close()
            territory_path = root / "territory.gpkg"
            save_territory(boundary, territory_path)
            db = open_database(root / "counts.sqlite", load_territory(territory_path))
            db.close()


if __name__ == "__main__":
    unittest.main()
