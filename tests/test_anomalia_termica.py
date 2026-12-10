import unittest
from datetime import date, datetime, timezone

import geopandas as gpd
import pandas as pd
from pyproj import Transformer
from shapely.geometry import box

from scripts.anomalia_termica import build_history, build_product, latest_records, read_daily


class ThermalAnomalyTests(unittest.TestCase):
    def test_filters_and_selects_latest_inclusive_72_hour_window(self):
        header = "id,lat,lon,data_hora_gmt,satelite,pais,bioma,municipio,estado,frp\n"
        files = {
            "20261210": header + (
                "new,-3,-60,2026-12-10 00:20:00,GOES-19,Brasil,Amazônia,Manaus,AM,10\n"
                "other,-3,-60,2026-12-10 00:30:00,NOAA-20,Brasil,Amazônia,Manaus,AM,5\n"
                "biome,-3,-60,2026-12-10 00:40:00,GOES-19,Brasil,Cerrado,Manaus,AM,5\n"
                "country,-3,-60,2026-12-10 00:50:00,GOES-19,Peru,Amazônia,Manaus,AM,5\n"
                "missing,-3,-60,2026-12-10 01:00:00,GOES-19,Brasil,Amazônia,Manaus,AM,\n"
                "invalid-frp,-3,-60,2026-12-10 01:10:00,GOES-19,Brasil,Amazônia,Manaus,AM,-999\n"
                "zero,-3,-60,2026-12-10 00:00:00,GOES-19,Brasil,Amazônia,Manaus,AM,0\n"
            ),
            "20261207": header + (
                "edge,-3,-60,2026-12-07 00:20:00,GOES-19,Brasil,Amazônia,Manaus,AM,5\n"
                "old,-3,-60,2026-12-07 00:19:59,GOES-19,Brasil,Amazônia,Manaus,AM,5\n"
            ),
        }
        for day in range(8, 10):
            files[f"202612{day:02d}"] = header
        records, latest = latest_records(
            date(2026, 12, 10), lambda url: files[url[-12:-4]].encode("utf-8")
        )
        self.assertEqual(latest.isoformat(), "2026-12-10T00:20:00+00:00")
        self.assertEqual(set(records["id"]), {"new", "edge", "zero"})

    def test_empty_current_day_uses_latest_available_detection(self):
        header = "lat,lon,data_hora_gmt,satelite,pais,bioma,frp\n"
        files = {
            "20261210": header,
            "20261209": header + "-3,-60,2026-12-09 19:00:00,goes-19,BRASIL,amazonia,1\n",
        }
        for day in range(6, 9):
            files[f"202612{day:02d}"] = header
        records, latest = latest_records(
            date(2026, 12, 10), lambda url: files[url[-12:-4]].encode("utf-8")
        )
        self.assertEqual(len(records), 1)
        self.assertEqual(latest.isoformat(), "2026-12-09T19:00:00+00:00")

    def test_history_fetch_includes_six_days_for_reconstruction(self):
        header = "lat,lon,data_hora_gmt,satelite,pais,bioma,frp\n"
        files = {f"202612{day:02d}": header for day in range(4, 11)}
        files["20261210"] += "-3,-60,2026-12-10 00:20:00,GOES-19,Brasil,Amazônia,1\n"
        files["20261204"] += "-3,-60,2026-12-04 00:20:00,GOES-19,Brasil,Amazônia,1\n"
        records, latest = latest_records(
            date(2026, 12, 10), lambda url: files[url[-12:-4]].encode("utf-8"), history_hours=144
        )
        self.assertEqual(len(records), 2)
        self.assertEqual(latest.isoformat(), "2026-12-10T00:20:00+00:00")

    def test_malformed_matching_timestamp_is_rejected(self):
        csv = "lat,lon,data_hora_gmt,satelite,pais,bioma,frp\n-3,-60,invalid,GOES-19,Brasil,Amazônia,1\n"
        with self.assertRaisesRegex(ValueError, "Data inválida"):
            read_daily(csv.encode("utf-8"), date(2026, 12, 10))

    def test_daily_file_without_frp_is_rejected(self):
        csv = "lat,lon,data_hora_gmt,satelite,pais,bioma\n-3,-60,2026-12-10 00:00:00,GOES-19,Brasil,Amazônia\n"
        with self.assertRaisesRegex(ValueError, "frp"):
            read_daily(csv.encode("utf-8"), date(2026, 12, 10))

    def test_connected_buffers_choose_one_latest_and_preserve_membership(self):
        transform = Transformer.from_crs(5880, 4326, always_xy=True)
        coordinates = [transform.transform(x, 10000000) for x in (5000000, 5006500, 5013000, 5021000)]
        records = pd.DataFrame([
            {"id": str(i), "lon": lon, "lat": lat, "timestamp": pd.Timestamp(time),
             "frp": frp, "municipality": "Cidade", "state": "AM"}
            for i, ((lon, lat), time, frp) in enumerate(zip(
                coordinates,
                ["2026-12-10T00:00:00Z", "2026-12-10T00:20:00Z",
                 "2026-12-10T00:20:00Z", "2026-12-10T00:10:00Z"],
                [1, 2, 9, 3],
            ))
        ])
        layers = {
            kind: gpd.GeoDataFrame({"area_id": ["area"]}, geometry=[box(4990000, 9990000, 5020000, 10010000)], crs=5880)
            for kind in ("estados", "municipios", "ucs", "tis")
        }
        result = build_product(records, records.timestamp.max(), layers, datetime(2026, 12, 10, tzinfo=timezone.utc))
        self.assertEqual(len(result["features"]), 2)
        first, second = result["features"]
        self.assertEqual(first["properties"]["cluster_count"], 3)
        self.assertEqual(first["properties"]["frp"], 9)
        self.assertEqual(first["properties"]["interval_frp"], [
            {"interval_utc": "2026-12-10T00:00:00Z", "frp_mean": 1.0, "frp_count": 1, "detection_count": 1},
            {"interval_utc": "2026-12-10T00:20:00Z", "frp_mean": 5.5, "frp_count": 2, "detection_count": 2}
        ])
        self.assertEqual(first["properties"]["areas"]["ucs"], ["area"])
        self.assertEqual(second["properties"]["cluster_count"], 1)
        self.assertEqual(second["properties"]["interval_frp"][0]["interval_utc"], "2026-12-10T00:10:00Z")
        self.assertEqual(second["properties"]["areas"]["estados"], [])
        self.assertAlmostEqual(first["geometry"]["coordinates"][0], coordinates[2][0], places=6)

    def test_interval_frp_excludes_unavailable_values_but_keeps_detection_counts(self):
        records = pd.DataFrame([
            {"id": str(i), "lon": -60, "lat": -3, "timestamp": pd.Timestamp(time),
             "frp": frp, "municipality": None, "state": None}
            for i, (time, frp) in enumerate([
                ("2026-12-10T10:00:00Z", 99.0),
                ("2026-12-10T10:10:00Z", 20.0), ("2026-12-10T10:19:59Z", None),
                ("2026-12-10T12:00:00Z", -999.0),
            ])
        ])
        layers = {
            kind: gpd.GeoDataFrame({"area_id": []}, geometry=[], crs=5880)
            for kind in ("estados", "municipios", "ucs", "tis")
        }
        result = build_product(records, records.timestamp.max(), layers, datetime(2026, 12, 10, tzinfo=timezone.utc))
        properties = result["features"][0]["properties"]
        self.assertEqual(properties["cluster_count"], 4)
        self.assertEqual(properties["interval_frp"], [
            {"interval_utc": "2026-12-10T10:10:00Z", "frp_mean": 20.0, "frp_count": 1, "detection_count": 2},
            {"interval_utc": "2026-12-10T12:00:00Z", "frp_mean": None, "frp_count": 0, "detection_count": 1},
        ])

    def test_all_clusters_are_returned_with_latest_utc_hour_activity(self):
        records = pd.DataFrame([
            {"id": str(i), "lon": lon, "lat": -3, "timestamp": pd.Timestamp(time),
             "frp": 10, "municipality": None, "state": None}
            for i, (lon, time) in enumerate([
                (-60, "2026-12-10T21:59:59Z"),
                (-60, "2026-12-10T22:00:00Z"),
                (-61, "2026-12-10T21:59:59Z"),
                (-62, "2026-12-10T22:40:00Z"),
            ])
        ])
        layers = {
            kind: gpd.GeoDataFrame({"area_id": []}, geometry=[], crs=5880)
            for kind in ("estados", "municipios", "ucs", "tis")
        }
        generated = datetime(2026, 12, 10, tzinfo=timezone.utc)
        features = build_product(records, records.timestamp.max(), layers, generated)["features"]
        self.assertEqual(len(features), 3)
        active = [feature for feature in features if feature["properties"]["active"]]
        inactive = [feature for feature in features if not feature["properties"]["active"]]
        self.assertEqual(len(active), 2)
        self.assertEqual(len(inactive), 1)
        self.assertAlmostEqual(inactive[0]["geometry"]["coordinates"][0], -61)
        self.assertEqual(inactive[0]["properties"]["acq_datetime_utc"], "2026-12-10T21:59:59Z")
        later = pd.concat([records, pd.DataFrame([{
            "id": "later", "lon": -61, "lat": -3, "timestamp": pd.Timestamp("2026-12-10T23:00:00Z"),
            "frp": 10, "municipality": None, "state": None,
        }])], ignore_index=True)
        later_features = build_product(later, later.timestamp.max(), layers, generated)["features"]
        self.assertEqual(len(later_features), 3)
        reactivated = [feature for feature in later_features if feature["properties"]["active"]]
        self.assertEqual(len(reactivated), 1)
        self.assertEqual(reactivated[0]["properties"]["cluster_count"], 2)
        self.assertAlmostEqual(reactivated[0]["geometry"]["coordinates"][0], -61)

    def test_empty_collection(self):
        result = build_product(pd.DataFrame(), None, {}, datetime(2026, 12, 10, tzinfo=timezone.utc))
        self.assertEqual(result["features"], [])
        self.assertIsNone(result["metadata"]["latest_detection_utc"])

    def test_history_reconstructs_clusters_and_historical_membership(self):
        transform = Transformer.from_crs(5880, 4326, always_xy=True)
        coordinates = [transform.transform(x, 10000000) for x in (5000000, 5013000, 5006500)]
        records = pd.DataFrame([
            {"id": str(i), "lon": lon, "lat": lat, "timestamp": pd.Timestamp(time),
             "frp": 10, "municipality": None, "state": None}
            for i, ((lon, lat), time) in enumerate(zip(coordinates, [
                "2026-12-10T10:00:00Z", "2026-12-10T10:30:00Z", "2026-12-10T12:20:00Z",
            ]))
        ])
        layers = {
            kind: gpd.GeoDataFrame({"area_id": ["area"]}, geometry=[box(4990000, 9990000, 5010000, 10010000)], crs=5880)
            for kind in ("estados", "municipios", "ucs", "tis")
        }
        latest = records.timestamp.max()
        history = build_history(records, latest, layers)
        self.assertEqual(len(history), 72)
        self.assertEqual(history[-3]["hour_utc"], "2026-12-10T10:00:00Z")
        self.assertEqual(sum(group["count"] for group in history[-3]["groups"]), 2)
        self.assertEqual(sum(group["count"] for group in history[-3]["groups"] if group["areas"]["estados"]), 1)
        self.assertEqual(history[-2]["groups"], [])
        self.assertEqual(sum(group["count"] for group in history[-1]["groups"]), 1)
        self.assertEqual(history[-1]["groups"][0]["areas"]["estados"], ["area"])
        product = build_product(records, latest, layers, datetime(2026, 12, 10, tzinfo=timezone.utc))
        self.assertEqual(sum(group["count"] for group in history[-1]["groups"]),
                         sum(feature["properties"]["active"] for feature in product["features"]))


if __name__ == "__main__":
    unittest.main()
