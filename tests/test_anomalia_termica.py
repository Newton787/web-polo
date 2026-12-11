import unittest
from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import tempfile
from unittest.mock import patch

import geopandas as gpd
import numpy as np
import pandas as pd
from netCDF4 import Dataset
from pyproj import CRS
from pyproj import Transformer
from shapely.geometry import box

from scripts.anomalia_termica import build_history, build_product
from scripts.noaa_thermal import connect_cache, decode_scan, latest_records, legal_boundary, list_hour, scan_time


class ThermalAnomalyTests(unittest.TestCase):
    def test_decoding_filters_mask_frp_and_geographic_boundary(self):
        crs = CRS.from_proj4("+proj=geos +h=35786023 +lon_0=-75 +a=6378137 +b=6356752.31414 +sweep=x")
        x, y = Transformer.from_crs(4326, crs, always_xy=True).transform(-60, -3)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "scan.nc"
            with Dataset(path, "w") as data:
                data.createDimension("y", 2)
                data.createDimension("x", 3)
                data.time_coverage_start = "2026-12-11T00:00:20.6Z"
                projection = data.createVariable("goes_imager_projection", "i4")
                projection.perspective_point_height = 35786023.0
                projection.longitude_of_projection_origin = -75.0
                projection.semi_major_axis = 6378137.0
                projection.semi_minor_axis = 6356752.31414
                projection.sweep_angle_axis = "x"
                data.createVariable("x", "f8", ("x",))[:] = (x + np.array([-2000, 0, 2000])) / 35786023
                data.createVariable("y", "f8", ("y",))[:] = (y + np.array([1000, -1000])) / 35786023
                data.createVariable("Mask", "i2", ("y", "x"))[:] = [[10, 11, 12], [30, 31, 13]]
                power = data.createVariable("Power", "f4", ("y", "x"), fill_value=-9)
                power[:] = [[1, -9, 3], [4, 5, 6]]
            records = decode_scan(path.read_bytes(), "test", box(-60.03, -3.1, -60.005, -2.9))
        self.assertEqual(sorted(row[-1] for row in records), [1, 4])
        self.assertTrue(all(row[3] == "2026-12-11T00:00:20.6Z" for row in records))

    def test_legal_boundary_includes_all_of_maranhao(self):
        states = gpd.GeoDataFrame({"area_id": ["MA", "PA"]},
                                  geometry=[box(-46, -5, -42, -1), box(-55, -5, -50, -1)], crs=4326)
        boundary = legal_boundary({"estados": states})
        from shapely.geometry import Point
        self.assertTrue(boundary.intersects(Point(-45, -3)))
        self.assertTrue(boundary.intersects(Point(-43, -3)))
        self.assertTrue(boundary.intersects(Point(-52, -3)))

    def test_scan_time_and_incremental_cache(self):
        key = "ABI-L2-FDCF/2026/345/00/OR_ABI-L2-FDCF-M6_G19_s20263450000206_e20263450009514_c20263450009583.nc"
        self.assertEqual(scan_time(key), datetime(2026, 12, 11, tzinfo=timezone.utc))
        record = ("test", -60, -3, "2026-12-11T00:00:20.6Z", 5.0)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "cache.sqlite"
            with patch("scripts.noaa_thermal.list_hour", return_value=[key]), \
                 patch("scripts.noaa_thermal.decode_scan", return_value=[record]) as decode:
                first, missing, _ = latest_records(path, box(-70, -5, -50, 5),
                                                    datetime(2026, 12, 11, 0, 15, tzinfo=timezone.utc),
                                                    fetch=lambda _: b"file")
                second, _, _ = latest_records(path, box(-70, -5, -50, 5),
                                               datetime(2026, 12, 11, 0, 15, tzinfo=timezone.utc),
                                               fetch=lambda _: b"file")
                self.assertEqual(len(first), 1)
                self.assertEqual(len(second), 1)
                self.assertEqual(decode.call_count, 1)
                self.assertTrue(missing)
                with self.assertRaisesRegex(ValueError, "incompatível com o limite"):
                    latest_records(path, box(-71, -5, -50, 5),
                                   datetime(2026, 12, 11, 0, 15, tzinfo=timezone.utc),
                                   fetch=lambda _: b"file")

    def test_incomplete_listing_fails_instead_of_dropping_cached_scans(self):
        incomplete = b'<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>true</IsTruncated></ListBucketResult>'
        with self.assertRaisesRegex(ValueError, "Paginação incompleta"):
            list_hour(datetime(2026, 12, 11, tzinfo=timezone.utc), fetch=lambda _: incomplete)

    def test_old_cache_without_boundary_is_not_reused(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "cache.sqlite"
            connection = sqlite3.connect(path)
            with connection:
                connection.execute("CREATE TABLE scans (slot TEXT PRIMARY KEY, source TEXT NOT NULL)")
                connection.execute("INSERT INTO scans VALUES ('slot', 'source')")
            connection.close()
            with self.assertRaisesRegex(ValueError, "sem identificação do limite"):
                connect_cache(path, box(-70, -5, -50, 5))

    def test_activity_is_relative_to_latest_scan_not_latest_detection(self):
        timestamp = pd.Timestamp("2026-12-10T10:00:20Z")
        records = pd.DataFrame([{
            "id": "test", "lon": -60, "lat": -3, "timestamp": timestamp,
            "frp": 10, "municipality": None, "state": None,
        }])
        layers = {
            kind: gpd.GeoDataFrame({"area_id": []}, geometry=[], crs=5880)
            for kind in ("estados", "municipios", "ucs", "tis")
        }
        product = build_product(records, timestamp, layers, timestamp, pd.Timestamp("2026-12-10T11:09:59Z"))
        self.assertFalse(product["features"][0]["properties"]["active"])
        self.assertEqual(product["metadata"]["latest_detection_utc"], "2026-12-10T10:00:20Z")
        history = build_history(records, pd.Timestamp("2026-12-10T11:09:59Z"), layers)
        self.assertEqual(history[-1]["groups"], [])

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

    def test_empty_scans_still_produce_hourly_history(self):
        records = pd.DataFrame({
            "lon": pd.Series(dtype=float), "lat": pd.Series(dtype=float),
            "timestamp": pd.Series(dtype="datetime64[ns, UTC]"),
        })
        history = build_history(records, pd.Timestamp("2026-12-10T11:09:59Z"), {})
        self.assertEqual(len(history), 72)
        self.assertEqual(history[-1], {"hour_utc": "2026-12-10T11:00:00Z", "groups": []})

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
        incomplete = build_history(records, latest, layers, [pd.Timestamp("2026-12-10T11:10:00Z")])
        self.assertIsNone(incomplete[-1]["groups"])
        self.assertIsNotNone(incomplete[-3]["groups"])


if __name__ == "__main__":
    unittest.main()
