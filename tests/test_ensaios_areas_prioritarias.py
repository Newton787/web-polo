import datetime as dt
import json
import math
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from pyproj import Transformer
from shapely.geometry import Point, box, mapping
from shapely.ops import transform
from shapely.strtree import STRtree

from scripts.etl_fishnet_anomalia import HEX_RADIUS_M, hex_coordinates
from tools.ensaios_areas_prioritarias import delineate, kernel_grid, load_points
from tools.filtrar_prioritarias_celulas import occupied_cells, run


class PriorityExperimentTests(unittest.TestCase):
    def test_counts_only_distinct_occupied_cells_within_core(self):
        coordinates = np.array([[0.0, 0.0], [100.0, 100.0], [4330.0, 0.0], [10000.0, 0.0]])
        tree = STRtree([Point(x, y) for x, y in coordinates])
        self.assertEqual(occupied_cells(box(-200, -200, 200, 200), tree, coordinates), (2, 1, 1, 1))
        self.assertEqual(occupied_cells(box(-200, -200, 4500, 200), tree, coordinates), (3, 2, 2, 1))
        self.assertEqual(occupied_cells(box(-200, -200, 4500, 200), tree, coordinates, 2), (3, 2, 1, 1))
        self.assertEqual(occupied_cells(box(-200, -200, 4500, 200), tree, coordinates, 3), (3, 2, 0, 0))
        self.assertEqual(occupied_cells(box(20000, 20000, 21000, 21000), tree, coordinates, 2), (0, 0, 0, 0))
        with self.assertRaises(ValueError):
            occupied_cells(box(-200, -200, 4500, 200), tree, coordinates, 0)

    def test_ten_focos_is_inclusive(self):
        coordinates = np.array([[0.0, 0.0]] * 9 + [[4330.0, 0.0]] * 10 + [[8660.0, 0.0]] * 11)
        tree = STRtree([Point(x, y) for x, y in coordinates])
        self.assertEqual(occupied_cells(box(-200, -200, 9000, 200), tree, coordinates, 10), (30, 3, 2, 1))

    def test_adjacent_valid_cells_form_transitive_groups(self):
        step = math.sqrt(3) * HEX_RADIUS_M
        coordinates = np.array(
            [[0.0, 0.0]] * 10 + [[step, 0.0]] * 10 + [[2 * step, 0.0]] * 10
            + [[3 * step, 0.0]] * 9 + [[4 * step, 0.0]] * 10
        )
        tree = STRtree([Point(x, y) for x, y in coordinates])
        self.assertEqual(
            occupied_cells(box(-200, -200, 5 * step, 200), tree, coordinates, 10),
            (49, 5, 4, 2),
        )

    def test_filter_requires_three_disconnected_groups(self):
        x, y = Transformer.from_crs(4326, 5880, always_xy=True).transform(-60, -3)
        q, r = (int(value) for value in hex_coordinates(x, y))
        x = math.sqrt(3) * HEX_RADIUS_M * (q + r / 2)
        y = 1.5 * HEX_RADIUS_M * r
        step = math.sqrt(3) * HEX_RADIUS_M
        coordinates = np.array([[x, y], [x + 100, y + 100], [x + 5 * step, y],
                                [x + 5 * step + 100, y], [x + 6 * step, y],
                                [x + 6 * step + 100, y], [x + 8 * step, y],
                                [x + 8 * step + 100, y], [x + 10 * step, y]])
        unproject = Transformer.from_crs(5880, 4326, always_xy=True).transform
        geometries = [box(x - 500, y - 500, x + 500, y + 500),
                      box(x + 5 * step - 500, y - 500, x + 10 * step + 500, y + 500)]
        cores = [{"type": "Feature", "geometry": mapping(transform(unproject, g)),
                  "properties": {"nfocos": n}} for g, n in zip(geometries, (2, 7))]
        hulls = [{"type": "Feature", "geometry": f["geometry"], "properties": {"id_ensaio": i}}
                 for i, f in enumerate(cores, 1)]
        metadata = {"start_utc_exclusive": "2026-01-01T00:00:00Z",
                    "end_utc_inclusive": "2026-01-08T00:00:00Z"}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, features in (("cores.json", cores), ("hulls.json", hulls)):
                (root / name).write_text(json.dumps({"features": features}), encoding="utf-8")
            with patch("tools.filtrar_prioritarias_celulas.load_points", return_value=(coordinates, metadata)):
                result1 = run(root / "points.json", root / "cores.json", root / "hulls.json", root / "one", 1)
                result2 = run(root / "points.json", root / "cores.json", root / "hulls.json", root / "two", 2)
            self.assertEqual((result1["retained_areas"], result2["retained_areas"]), (1, 0))
            self.assertEqual(result1["minimum_valid_groups"], 3)
            audit = (root / "two" / "auditoria-celulas.csv").read_text(encoding="utf-8")
            self.assertIn("2;7;4;3;2;2;nao", audit)

    def test_kernel_detects_clusters_and_counts_points(self):
        coordinates = np.array([[0.0, 0.0], [0.0, 0.0], [10000.0, 0.0]])
        raster, transform = kernel_grid(coordinates, 2000, 500)
        polygons = delineate(raster, transform, coordinates, 1.5)
        self.assertEqual(len(polygons), 1)
        self.assertEqual(polygons[0][1], 2)
        self.assertGreater(polygons[0][0].area, 0)
        self.assertEqual(delineate(raster, transform, coordinates, 3), [])

    def test_input_rejects_sensor_and_time_outside_window(self):
        end = dt.datetime(2026, 1, 8, tzinfo=dt.timezone.utc)
        feature = {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-60, -3]},
                   "properties": {"satellite": "NOAA-20", "acq_datetime_utc": end.isoformat()}}
        data = {"type": "FeatureCollection", "features": [feature],
                "metadata": {"start_utc_exclusive": (end - dt.timedelta(days=7)).isoformat(),
                             "end_utc_inclusive": end.isoformat()}}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "focos.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            self.assertEqual(len(load_points(path)[0]), 1)
            feature["properties"]["satellite"] = "MODIS"
            path.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaises(ValueError):
                load_points(path)
            feature["properties"]["satellite"] = "NOAA-20"
            feature["properties"]["acq_datetime_utc"] = data["metadata"]["start_utc_exclusive"]
            path.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaises(ValueError):
                load_points(path)


if __name__ == "__main__":
    unittest.main()
