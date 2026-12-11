import datetime as dt
import json
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

from scripts import etl_vento


class WindForecastTests(unittest.TestCase):
    def setUp(self):
        self.start = dt.datetime(2026, 12, 10, 18, tzinfo=dt.timezone.utc)
        self.rows = [
            [etl_vento.utc_text(self.start + frame * etl_vento.STEP), lat, lon, 2.5, -1.5]
            for frame in range(etl_vento.FRAME_COUNT)
            for lat in range(etl_vento.NORTH, etl_vento.SOUTH - 1, -1)
            for lon in range(etl_vento.WEST, etl_vento.EAST + 1)
        ]
        self.table = {
            "columnNames": ["time", "latitude", "longitude", "ugrd10m", "vgrd10m"],
            "columnUnits": ["UTC", "degrees_north", "degrees_east", "m s-1", "m s-1"],
            "rows": self.rows,
        }

    def test_builds_nine_ordered_frames_with_wind_components(self):
        result = etl_vento.convert(self.table, self.start, self.start)
        self.assertEqual(len(result["frames"]), 9)
        self.assertEqual(result["frames"][8]["time"], "2026-12-11T18:00:00Z")
        self.assertEqual(result["frames"][0]["u"][0], 2.5)
        self.assertEqual(result["frames"][0]["v"][-1], -1.5)

    def test_rejects_missing_or_duplicated_values(self):
        for rows in (self.rows[:-1], [self.rows[0], *self.rows[:-1]]):
            with self.subTest(length=len(rows)), self.assertRaises(ValueError):
                etl_vento.convert({**self.table, "rows": rows}, self.start, self.start)
        invalid = [row[:] for row in self.rows]
        invalid[0][3] = None
        with self.assertRaises(ValueError):
            etl_vento.convert({**self.table, "rows": invalid}, self.start, self.start)

    def test_upstream_failure_publishes_explicit_error(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "vento.json"
            args = ["etl_vento.py", "--output", str(output)]
            with patch("sys.argv", args), patch("urllib.request.urlopen", side_effect=urllib.error.URLError("indisponível")):
                self.assertEqual(etl_vento.main(), 1)
            self.assertIn("indisponível", json.loads(output.read_text(encoding="utf-8"))["error"])

    def test_fresh_shared_cache_avoids_another_request(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "vento.json"
            cache = Path(directory) / "cache.json"
            now = dt.datetime.now(dt.timezone.utc)
            payload = etl_vento.convert(self.table, self.start, now)
            etl_vento.write_json(cache, payload)
            args = ["etl_vento.py", "--output", str(output), "--cache", str(cache)]
            with patch("sys.argv", args), patch("urllib.request.urlopen") as request:
                self.assertEqual(etl_vento.main(), 0)
                request.assert_not_called()
            self.assertEqual(json.loads(output.read_text(encoding="utf-8")), payload)


if __name__ == "__main__":
    unittest.main()
