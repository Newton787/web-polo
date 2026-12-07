import unittest
from datetime import datetime, timedelta, timezone

import geopandas as gpd
from shapely.geometry import box

from scripts.etl_focos_operacionais import enrich, load_records, source_urls


class OperationalFireTests(unittest.TestCase):
    def setUp(self):
        self.end = datetime(2026, 12, 7, 7, 30, tzinfo=timezone.utc)

    def test_recent_files_cover_publication_window_and_utc_day_boundary(self):
        daily, recent = source_urls(self.end)
        self.assertEqual(len(daily), 8)
        self.assertTrue(daily[0].endswith("20261130.csv"))
        self.assertTrue(daily[-1].endswith("20261207.csv"))
        self.assertEqual(len(recent), 37)
        self.assertTrue(recent[0].endswith("20261207_0130.csv"))
        self.assertTrue(recent[-1].endswith("20261207_0730.csv"))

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


if __name__ == "__main__":
    unittest.main()
