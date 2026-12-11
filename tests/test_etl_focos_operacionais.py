import unittest
from datetime import date, datetime, timedelta, timezone
import gzip
import io
import json
from pathlib import Path
import tempfile
from unittest.mock import patch
from urllib.error import HTTPError

import geopandas as gpd
from pyproj import Transformer
from shapely.geometry import box

from scripts.etl_focos_operacionais import annual_older_urls, daily_counts, enrich, load_records, merge_sources, monthly_urls, run, source_urls, window_counts
from scripts.historico_focos_mensais import aggregate_year, combine, main as historical_main, territory_hash
from scripts.prepare_base_layers import prepare
from tests import test_prepare_base_layers


class OperationalFireTests(unittest.TestCase):
    def setUp(self):
        self.end = datetime(2026, 12, 7, 7, 30, tzinfo=timezone.utc)

    def test_recent_files_cover_publication_window_and_utc_day_boundary(self):
        daily, recent = source_urls(self.end)
        self.assertEqual(len(daily), 31)
        self.assertTrue(daily[0].endswith("20261107.csv"))
        self.assertTrue(daily[-1].endswith("20261207.csv"))
        self.assertEqual(len(recent), 73)
        self.assertTrue(recent[0].endswith("20261206_1930.csv"))
        self.assertTrue(recent[-1].endswith("20261207_0730.csv"))
        self.assertEqual([url[-10:-4] for url in monthly_urls(self.end)], ["202609", "202610", "202611"])
        self.assertEqual([url[-10:-4] for url in monthly_urls(datetime(2027, 1, 15, tzinfo=timezone.utc))], ["202610", "202611", "202612"])
        self.assertEqual([url[-10:-4] for url in annual_older_urls(datetime(2027, 1, 15, tzinfo=timezone.utc))], [])
        self.assertEqual([url[-10:-4] for url in annual_older_urls(datetime(2026, 4, 1, tzinfo=timezone.utc))], ["202601"])

    def test_recent_filters_sensors_dates_and_deduplicates_without_frp(self):
        content = b"""lat,lon,satelite,data
-2,-54,NOAA-20,2026-12-07 01:30:00
-3,-54,NOAA-21,2026-12-07 06:00:00
-3,-54,NOAA-21,2026-12-07 06:00:00
-4,-54,GOES-19,2026-12-07 06:00:00
-5,-54,NOAA-20,2026-12-07 07:31:00
"""
        records = load_records([content], "recent", self.end - timedelta(hours=6), self.end)
        self.assertEqual(len(records), 1)
        self.assertEqual(records.iloc[0].satelite, "NOAA-21")
        self.assertTrue(records.frp.isna().all())

    def test_daily_detects_conflicting_identifiers_and_malformed_schema(self):
        content = b"""id,lat,lon,satelite,data_hora_gmt,frp
same,-2,-54,NOAA-20,2026-12-07 06:00:00,1
same,-3,-54,NOAA-20,2026-12-07 06:00:00,1
"""
        with self.assertRaisesRegex(ValueError, "divergentes"):
            load_records([content], "daily", self.end - timedelta(days=7), self.end)
        with self.assertRaisesRegex(ValueError, "sem campos"):
            load_records([b"lat,lon\n"], "recent", self.end - timedelta(hours=6), self.end)
        with self.assertRaisesRegex(ValueError, "fora da data"):
            load_records([content], "daily", self.end - timedelta(days=7), self.end, [(self.end - timedelta(days=1)).date()])

    def test_independent_memberships_count_overlap_without_duplicate_points(self):
        content = b"""id,lat,lon,satelite,data_hora_gmt,frp
one,0,-54,NOAA-20,2026-12-07 06:00:00,12.5
outside,5,-54,NOAA-21,2026-12-07 06:00:00,
"""
        records = load_records([content], "daily", self.end - timedelta(days=7), self.end)
        boundary = gpd.GeoSeries([box(-55, -1, -53, 1)], crs=4326).to_crs(5880).iloc[0]
        layers = {}
        for kind in ("estados", "municipios", "ucs", "tis"):
            layers[kind] = gpd.GeoDataFrame(
                {"area_id": [f"{kind}-a", f"{kind}-b"]},
                geometry=[box(-55, -1, -53, 1), box(-54.5, -.5, -53.5, .5)],
                crs=4326,
            ).to_crs(5880)
        features = enrich(records, boundary, layers)
        self.assertEqual(len(features), 1)
        self.assertEqual(features[0]["properties"]["areas"]["ucs"], ["ucs-a", "ucs-b"])
        self.assertEqual(features[0]["properties"]["areas"]["tis"], ["tis-a", "tis-b"])
        self.assertEqual(features[0]["properties"]["frp"], 12.5)

    def test_merge_prefers_daily_for_exact_duplicates_and_preserves_recent_only(self):
        daily = b"id,lat,lon,satelite,data_hora_gmt,frp\none,-2,-54,NOAA-20,2026-12-07 06:00:00,12\n"
        recent = b"lat,lon,satelite,data\n-2,-54,NOAA-20,2026-12-07 06:00:00\n-3,-54,NOAA-21,2026-12-07 06:10:00\n"
        start = self.end - timedelta(hours=12)
        merged = merge_sources(load_records([daily], "daily", start, self.end), load_records([recent], "recent", start, self.end))
        self.assertEqual(len(merged), 2)
        self.assertEqual(merged.loc[merged.lat == -2, "frp"].iloc[0], 12)
        self.assertTrue(merged.loc[merged.lat == -3, "frp"].isna().all())

    def test_window_counts_keep_sensor_and_overlapping_memberships_at_boundaries(self):
        def feature(hours, sensor, ucs):
            return {"properties": {
                "acq_datetime_utc": (self.end - timedelta(hours=hours)).isoformat(),
                "satellite": sensor,
                "areas": {"estados": ["PA"], "municipios": ["1"], "ucs": ucs, "tis": []},
            }}

        product = window_counts([feature(5, "NOAA-20", ["a", "b"]),
                                 feature(6, "NOAA-21", ["a"]),
                                 feature(12, "NOAA-20", []),
                                 feature(24, "NOAA-20", ["a", "b"]),
                                 feature(48, "NOAA-21", ["a"]),
                                 feature(48.01, "NOAA-21", ["b"])], self.end)
        first, second, third = product["bands"][:3]
        self.assertEqual(first["satellites"]["NOAA-20"]["ucs"], [[["a", "b"], 1]])
        self.assertEqual(first["satellites"]["NOAA-20"]["by_state"]["ucs"], [[[["PA"], ["a", "b"]], 1]])
        self.assertEqual(second["satellites"]["NOAA-21"]["ucs"], [[["a"], 1]])
        self.assertEqual(third["satellites"]["NOAA-20"]["ucs"], [[[], 1]])
        self.assertEqual(product["trend_24h"]["atual"]["NOAA-20"]["total"], 3)
        self.assertEqual(product["trend_24h"]["atual"]["NOAA-20"]["ucs"], [[[], 1], [["a", "b"], 2]])
        self.assertEqual(product["trend_24h"]["anterior"]["NOAA-21"]["ucs"], [[["a"], 1]])

    def test_all_window_boundaries_and_satellite_totals(self):
        limits = (0, 6, 12, 24, 72, 168, 360, 720, 2160)

        def feature(age, sensor):
            return {"properties": {
                "acq_datetime_utc": (self.end - age).isoformat(),
                "satellite": sensor,
                "areas": {"estados": ["PA"], "municipios": ["1"], "ucs": [], "tis": []},
            }}

        features = []
        for start, end in zip(limits, limits[1:]):
            features.extend([
                feature(timedelta(hours=start), "NOAA-20"),
                feature(timedelta(hours=end) - timedelta(seconds=1), "NOAA-21"),
            ])
        features.extend([
            feature(timedelta(hours=2160), "NOAA-20"),
            feature(timedelta(hours=2160, seconds=1), "NOAA-21"),
        ])
        bands = window_counts(features, self.end)["bands"]
        self.assertEqual([band["window"] for band in bands],
                         ["6h", "12h", "24h", "3d", "7d", "15d", "30d", "90d"])
        for sensor in ("NOAA-20", "NOAA-21"):
            self.assertEqual([band["satellites"][sensor]["total"] for band in bands], [1] * 8)
        cumulative = 0
        for index, band in enumerate(bands, 1):
            cumulative += sum(stats["total"] for stats in band["satellites"].values())
            self.assertEqual(cumulative, index * 2, band["window"])

    def test_daily_counts_keep_60_complete_days_and_separate_partial_current_day(self):
        def feature(timestamp, sensor, ucs):
            return {"properties": {"acq_datetime_utc": timestamp, "satellite": sensor,
                                   "areas": {"estados": ["PA"], "municipios": ["1"], "ucs": ucs, "tis": []}}}

        product = daily_counts([
            feature("2026-10-08T00:00:00Z", "NOAA-21", ["a"]),
            feature("2026-12-06T00:00:00Z", "NOAA-20", ["a", "b"]),
            feature("2026-12-06T23:59:59Z", "NOAA-21", ["a"]),
            feature("2026-12-07T00:00:00Z", "NOAA-20", ["a"]),
            feature("2026-12-07T08:00:00Z", "NOAA-20", ["b"]),
            feature("2026-12-08T00:00:00Z", "NOAA-21", ["b"]),
        ], self.end)
        self.assertEqual(len(product["days"]), 60)
        self.assertEqual(product["days"][0]["date"], "2026-10-08")
        self.assertEqual(product["days"][0]["satellites"]["NOAA-21"]["total"], 1)
        last = product["days"][-1]
        self.assertEqual(last["date"], "2026-12-06")
        self.assertEqual(last["satellites"]["NOAA-20"]["ucs"], [[["a", "b"], 1]])
        self.assertEqual(last["satellites"]["NOAA-21"]["total"], 1)
        self.assertEqual(sum(d["satellites"]["NOAA-20"]["total"] for d in product["days"]), 1)
        current = product["current_day"]
        self.assertEqual(current["date"], "2026-12-07")
        self.assertEqual(current["satellites"]["NOAA-20"]["total"], 1)
        self.assertEqual(current["satellites"]["NOAA-20"]["ucs"], [[["a"], 1]])
        self.assertEqual(current["satellites"]["NOAA-20"]["by_state"]["ucs"], [[[["PA"], ["a"]], 1]])
        self.assertEqual(current["satellites"]["NOAA-21"]["total"], 0)

    def test_all_windows_are_nested_and_monthly_data_excludes_boundaries(self):
        lon, lat = Transformer.from_crs(5880, 4326, always_xy=True).transform(test_prepare_base_layers.X + 500, test_prepare_base_layers.Y + 500)
        detections = [
            ("a", "2026-12-07 07:00:00"), ("b", "2026-12-07 01:30:00"),
            ("c", "2026-12-06 19:30:00"), ("d", "2026-12-05 07:30:00"),
            ("e", "2026-11-27 07:30:00"), ("f", "2026-11-12 07:30:00"),
            ("g", "2026-11-07 07:30:00"), ("h", "2026-09-09 07:30:00"),
            ("excluded", "2026-09-08 07:30:00"),
            ("year_start", "2026-01-01 00:00:00"),
        ]

        def fake_get(url):
            month = url[-10:-4]
            rows = ["id,lat,lon,satelite,data_hora_gmt"]
            rows += [f"{id},{lat},{lon},NOAA-20,{timestamp}" for id, timestamp in detections if timestamp[:7].replace("-", "") == month]
            return ("\n".join(rows) + "\n").encode()

        def fake_fetch(urls):
            outputs = []
            for url in urls:
                if "/diario/" in url:
                    day = url[-12:-4]
                    rows = ["id,lat,lon,satelite,data_hora_gmt"]
                    rows += [f"{id},{lat},{lon},NOAA-20,{timestamp}" for id, timestamp in detections if timestamp[:10].replace("-", "") == day]
                else:
                    rows = ["lat,lon,satelite,data"]
                    if url.endswith("20261207_0730.csv"):
                        rows += [f"{lat},{lon},NOAA-20,2026-12-07 07:00:00", f"{lat},{lon},NOAA-21,2026-12-07 06:00:00"]
                outputs.append(("\n".join(rows) + "\n").encode())
            return outputs

        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            test_prepare_base_layers.PrepareBaseLayersTests().create_sources(root)
            territory = root / "territories.gpkg"
            prepare(root, None, territory, root / "base", 0)
            with patch("scripts.etl_focos_operacionais.fetch_many", side_effect=fake_fetch), patch("scripts.etl_focos_operacionais.get_csv", side_effect=fake_get):
                run(territory, root / "live", self.end)
            previous = set()
            for label, count in zip(("6h", "12h", "24h", "3d", "7d", "15d", "30d", "90d"), (2, 3, 4, 5, 5, 6, 7, 9)):
                data = json.loads((root / "live" / f"focos_{label}.geojson").read_text(encoding="utf-8"))
                ids = {feature["properties"]["id"] for feature in data["features"]}
                self.assertEqual(len(ids), count, label)
                self.assertTrue(previous.issubset(ids), label)
                previous = ids
            counts = json.loads((root / "live" / "focos_contagens.json").read_text(encoding="utf-8"))
            self.assertEqual(counts["end_utc_inclusive"], "2026-12-07T07:30:00Z")
            cumulative = 0
            for band, expected in zip(counts["bands"], (2, 3, 4, 5, 5, 6, 7, 9)):
                cumulative += sum(stats["total"] for stats in band["satellites"].values())
                self.assertEqual(cumulative, expected, band["window"])
            daily = json.loads((root / "live" / "focos_diarios.json").read_text(encoding="utf-8"))
            self.assertEqual(len(daily["days"]), 60)
            self.assertEqual(daily["days"][-1]["date"], "2026-12-06")
            self.assertEqual(daily["current_day"]["date"], "2026-12-07")
            self.assertEqual(daily["current_day"]["satellites"]["NOAA-20"]["total"], 2)
            annual = json.loads((root / "live" / "focos_mensais.json").read_text(encoding="utf-8"))
            self.assertEqual(annual["year"], 2026)
            self.assertEqual(len(annual["months"]), 12)
            self.assertEqual(annual["months"][0]["satellites"]["NOAA-20"]["total"], 1)
            self.assertEqual(annual["months"][8]["satellites"]["NOAA-20"]["total"], 2)
            self.assertEqual(sum(m["satellites"][sensor]["total"] for m in annual["months"] for sensor in ("NOAA-20", "NOAA-21")), 11)
            self.assertTrue((root / "live" / "limites_estados.geojson").is_file())
            self.assertTrue((root / "live" / "limites_municipios.geojson").is_file())
            catalog = json.loads((root / "live" / "territorios_focos.json").read_text(encoding="utf-8"))
            for kind in ("ucs", "tis"):
                boundary = json.loads((root / "live" / f"limites_{kind}.geojson").read_text(encoding="utf-8"))
                self.assertEqual({feature["properties"]["area_id"] for feature in boundary["features"]},
                                 {item["id"] for item in catalog[kind]})
                self.assertTrue(all(isinstance(item["estados"], list) for item in catalog[kind]))

    def test_monthly_file_rejects_wrong_month(self):
        csv = b"id,lat,lon,satelite,data_hora_gmt\none,0,-54,NOAA-20,2026-10-01 06:00:00\n"
        with self.assertRaisesRegex(ValueError, "fora do mês"):
            load_records([csv], "monthly", self.end - timedelta(days=90), self.end, expected_months=["202609"])

    def test_historical_availability_and_overlapping_memberships(self):
        boundary = gpd.GeoSeries([box(-55, -1, -53, 1)], crs=4326).to_crs(5880).iloc[0]
        layers = {
            kind: gpd.GeoDataFrame(
                {"area_id": ["a", "b"]},
                geometry=[box(-55, -1, -53, 1), box(-54.5, -.5, -53.5, .5)],
                crs=4326,
            ).to_crs(5880)
            for kind in ("estados", "municipios", "ucs", "tis")
        }
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "historico.csv"
            lines = ["DataHora,Satelite,Latitude,Longitude"]
            lines += [f"2019-01-{day:02d} 14:00:00,NPP-375,0,-54" for day in range(1, 32)]
            lines += [f"2019-01-{day:02d} 14:00:00,NOAA-20,0,-54" for day in range(1, 32)]
            lines += [f"2019-02-{day:02d} 14:00:00,NPP-375,0,-52" for day in range(1, 29)]
            lines += ["2019-02-01 01:59:00,NPP-375,0,-54", "2019-02-01 02:00:00,NPP-375,0,-54"]
            path.write_text("\n".join(lines), encoding="utf-8")
            result = aggregate_year([(path, date(2019, 1, 1), date(2019, 12, 31))], 2019, boundary, layers)
        january = result["months"][0]["reference"]
        self.assertTrue(january["available"])
        self.assertEqual(january["sensor"], "NPP-375")
        self.assertEqual(january["ucs"], [[["a", "b"], 32]])
        self.assertEqual(january["by_state"]["ucs"], [[[["a", "b"], ["a", "b"]], 32]])
        february = result["months"][1]["reference"]
        self.assertTrue(february["available"])
        self.assertEqual(february["total"], 0)
        self.assertFalse(result["months"][2]["reference"]["available"])

    def test_historical_snapshots_must_match_territory(self):
        boundary = box(0, 0, 1, 1)
        layers = {kind: gpd.GeoDataFrame({"area_id": ["1"]}, geometry=[boundary], crs=5880)
                  for kind in ("estados", "municipios", "ucs", "tis")}
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for year in range(2016, 2026):
                with gzip.open(root / f"focos_historicos_{year}.json.gz", "wt", encoding="utf-8") as file:
                    json.dump({"year": year, "version": 3, "territory_sha256": territory_hash(boundary, layers)}, file)
            with patch("scripts.historico_focos_mensais.load_areas", return_value=(boundary, layers, {})):
                combine(root, None, root, 2026)
                self.assertEqual(len(json.loads((root / "focos_historicos.json").read_text(encoding="utf-8"))["years"]), 10)
                with gzip.open(root / "focos_historicos_2025.json.gz", "wt", encoding="utf-8") as file:
                    json.dump({"year": 2025, "version": 3, "territory_sha256": "wrong"}, file)
                with self.assertRaisesRegex(ValueError, "incompatível"):
                    combine(root, None, root, 2026)

    def test_historical_year_end_uses_next_utc_day(self):
        boundary = gpd.GeoSeries([box(-55, -1, -53, 1)], crs=4326).to_crs(5880).iloc[0]
        layers = {kind: gpd.GeoDataFrame({"area_id": ["a"]}, geometry=[boundary], crs=5880)
                  for kind in ("estados", "municipios", "ucs", "tis")}
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            current, following = root / "2019.csv", root / "2020.csv"
            header = "DataHora,Satelite,Latitude,Longitude\n"
            current.write_text(header + "".join(
                f"2019-12-{day:02d} 14:00:00,NPP-375,0,-54\n" for day in range(1, 32)
            ), encoding="utf-8")
            following.write_text(header + "2020-01-01 01:59:00,NPP-375,0,-54\n"
                                 "2020-01-01 02:00:00,NPP-375,0,-54\n"
                                 "2020-01-01 01:59:00,NOAA-20,0,-54\n", encoding="utf-8")
            paths = [(current, date(2019, 1, 1), date(2019, 12, 31))]
            incomplete = aggregate_year(paths, 2019, boundary, layers)["months"][11]["reference"]
            paths.append((following, date(2020, 1, 1), date(2020, 1, 1)))
            complete = aggregate_year(paths, 2019, boundary, layers)["months"][11]["reference"]
        self.assertFalse(incomplete["available"])
        self.assertTrue(complete["available"])
        self.assertEqual(complete["total"], 32)

    def test_historical_download_includes_first_utc_day_of_next_year(self):
        class Response(io.BytesIO):
            headers = type("Headers", (), {"get_content_type": lambda self: "text/csv"})()

            def __init__(self):
                super().__init__(b"DataHora,Satelite,Latitude,Longitude\n")

        with tempfile.TemporaryDirectory() as temp:
            def verify_export(directory, territory, output, years):
                self.assertEqual(years, [2019])
                self.assertTrue((directory / "focos_diario_br_20200101.csv").is_file())
                self.assertEqual(len(list(directory.glob("*.csv"))), 13)

            with patch("sys.argv", ["historico", "--territory", "territory.gpkg",
                                    "--download-year", "2019", "--output-dir", temp]), \
                 patch("scripts.historico_focos_mensais.urlopen", side_effect=lambda *args, **kwargs: Response()) as fetch, \
                 patch("scripts.historico_focos_mensais.export", side_effect=verify_export):
                historical_main()
            self.assertTrue(fetch.call_args_list[-1].args[0].endswith("focos_diario_br_20200101.csv"))

    def test_historical_download_falls_back_to_january_monthly_on_404(self):
        class Response(io.BytesIO):
            headers = type("Headers", (), {"get_content_type": lambda self: "text/csv"})()

            def __init__(self):
                super().__init__(b"DataHora,Satelite,Latitude,Longitude\n")

        def fake_fetch(url, **kwargs):
            if url.endswith("focos_diario_br_20200101.csv"):
                raise HTTPError(url, 404, "Not Found", None, None)
            return Response()

        with tempfile.TemporaryDirectory() as temp:
            def verify_export(directory, territory, output, years):
                self.assertEqual(years, [2019])
                self.assertTrue((directory / "bdqueimadas_2020-01-01_2020-01-31.csv").is_file())
                self.assertEqual(len(list(directory.glob("*.csv"))), 13)

            with patch("sys.argv", ["historico", "--territory", "territory.gpkg",
                                    "--download-year", "2019", "--output-dir", temp]), \
                 patch("scripts.historico_focos_mensais.urlopen", side_effect=fake_fetch) as fetch, \
                 patch("scripts.historico_focos_mensais.export", side_effect=verify_export):
                historical_main()
            self.assertTrue(fetch.call_args_list[-1].args[0].endswith("focos_mensal_br_202001.csv"))


if __name__ == "__main__":
    unittest.main()
