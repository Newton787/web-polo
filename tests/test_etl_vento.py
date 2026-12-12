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
        self.now = dt.datetime.now(dt.timezone.utc)
        self.start = self.now.replace(hour=(self.now.hour // 3) * 3, minute=0, second=0, microsecond=0)
        self.run = self.now.replace(hour=(self.now.hour // 6) * 6, minute=0, second=0, microsecond=0)

    def payload(self, level, run=None):
        values = [1.5] * (etl_vento.WIDTH * etl_vento.HEIGHT)
        return {
            "version": 3, "level": level, "run_utc": etl_vento.utc_text(run or self.run),
            "generated_utc": etl_vento.utc_text(self.now), "grid": etl_vento.GRID,
            "frames": [{"time": etl_vento.utc_text(self.start + index * etl_vento.STEP), "u": values, "v": values}
                       for index in range(etl_vento.FRAME_COUNT)],
        }

    def test_extracts_only_required_ranges(self):
        content = b"\n".join([
            b"1:0:d=2026121106:UGRD:850 mb:3 hour fcst:",
            b"2:10:d=2026121106:VGRD:850 mb:3 hour fcst:",
            b"3:20:d=2026121106:UGRD:10 m above ground:3 hour fcst:",
            b"4:30:d=2026121106:VGRD:10 m above ground:3 hour fcst:",
            b"5:40:d=2026121106:TMP:surface:3 hour fcst:",
        ])
        ranges = etl_vento.index_ranges(content)
        self.assertEqual(ranges[("UGRD", "850 mb")], (0, 9))
        self.assertEqual(ranges[("VGRD", "10 m above ground")], (30, 39))
        with self.assertRaises(ValueError):
            etl_vento.index_ranges(content.replace(b"VGRD:850 mb", b"TMP:850 mb"))

    def test_rejects_expired_or_incomplete_cached_forecasts(self):
        payload = self.payload("10m")
        self.assertTrue(etl_vento.valid_cache(payload, "10m", self.now))
        self.assertFalse(etl_vento.valid_cache(payload, "850hpa", self.now))
        self.assertFalse(etl_vento.valid_cache(payload, "10m", self.start + 9 * etl_vento.STEP))
        invalid = {**payload, "run_utc": etl_vento.utc_text(self.run + dt.timedelta(hours=1))}
        self.assertFalse(etl_vento.valid_cache(invalid, "10m", self.now))
        self.assertFalse(etl_vento.valid_cache({**payload, "frames": []}, "10m", self.now))
        payload["frames"][0]["u"] = [1]
        self.assertFalse(etl_vento.valid_cache(payload, "10m", self.now))

    def test_upstream_failure_preserves_valid_forecasts_with_warning(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cache, upper = root / "cache.json", root / "cache_850.json"
            for path, level in ((cache, "10m"), (upper, "850hpa")):
                etl_vento.write_json(path, self.payload(level))
            output = root / "vento.json"
            args = ["etl_vento.py", "--output", str(output), "--cache", str(cache), "--cache-850", str(upper)]
            with patch("sys.argv", args), patch.object(etl_vento, "available_run", side_effect=urllib.error.URLError("indisponível")):
                self.assertEqual(etl_vento.main(), 1)
            for path in (output, root / "vento_850.json"):
                result = json.loads(path.read_text(encoding="utf-8"))
                self.assertIn("indisponível", result["warning"])
                self.assertEqual(result["run_utc"], etl_vento.utc_text(self.run))

    def test_existing_outputs_are_used_when_cache_is_not_configured(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "vento.json"
            for path, level in ((output, "10m"), (output.with_name("vento_850.json"), "850hpa")):
                etl_vento.write_json(path, self.payload(level))
            with patch("sys.argv", ["etl_vento.py", "--output", str(output)]), \
                    patch.object(etl_vento, "available_run", side_effect=urllib.error.URLError("indisponível")):
                self.assertEqual(etl_vento.main(), 1)
            for path in (output, output.with_name("vento_850.json")):
                self.assertIn("indisponível", json.loads(path.read_text(encoding="utf-8"))["warning"])

    def test_newest_cached_cycle_is_not_replaced_by_older_source(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cache, upper = root / "cache.json", root / "cache_850.json"
            for path, level in ((cache, "10m"), (upper, "850hpa")):
                etl_vento.write_json(path, self.payload(level))
            output = root / "vento.json"
            args = ["etl_vento.py", "--output", str(output), "--cache", str(cache), "--cache-850", str(upper)]
            with patch("sys.argv", args), patch.object(etl_vento, "available_run", return_value=self.run - dt.timedelta(hours=6)), \
                    patch.object(etl_vento, "fetch_frame") as fetch:
                self.assertEqual(etl_vento.main(), 0)
                fetch.assert_not_called()
            self.assertEqual(json.loads(output.read_text(encoding="utf-8"))["run_utc"], etl_vento.utc_text(self.run))

    def test_new_cycle_generates_both_levels(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "vento.json"
            def frame(run, valid):
                values = [2.5] * (etl_vento.WIDTH * etl_vento.HEIGHT)
                return {level: {"time": etl_vento.utc_text(valid), "u": values, "v": values}
                        for level in etl_vento.LEVELS}
            with patch("sys.argv", ["etl_vento.py", "--output", str(output)]), \
                    patch.object(etl_vento, "available_run", return_value=self.run), \
                    patch.object(etl_vento, "fetch_frame", side_effect=frame):
                self.assertEqual(etl_vento.main(), 0)
            for path, level in ((output, "10m"), (output.with_name("vento_850.json"), "850hpa")):
                data = json.loads(path.read_text(encoding="utf-8"))
                self.assertEqual(data["level"], level)
                self.assertEqual(data["run_utc"], etl_vento.utc_text(self.run))
                self.assertEqual(len(data["frames"]), 9)

    def test_failure_without_valid_cache_publishes_errors(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "vento.json"
            with patch("sys.argv", ["etl_vento.py", "--output", str(output)]), \
                    patch.object(etl_vento, "available_run", side_effect=urllib.error.URLError("indisponível")):
                self.assertEqual(etl_vento.main(), 1)
            for path in (output, output.with_name("vento_850.json")):
                self.assertIn("indisponível", json.loads(path.read_text(encoding="utf-8"))["error"])


if __name__ == "__main__":
    unittest.main()
