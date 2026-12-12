import json
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import geopandas as gpd
from shapely.geometry import box

from tools import areas_prioritarias as ap


def focus(when, lon=-60, lat=-3, frp=None, satellite="NOAA-20"):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {"satellite": satellite, "acq_datetime_utc": when, "frp": frp}}


def collection(features, start="2026-10-03T23:59:59Z", end="2026-10-11T12:00:00Z"):
    return {"type": "FeatureCollection", "metadata": {
        "start_utc_exclusive": start, "end_utc_inclusive": end}, "features": features}


class PriorityAreasTests(unittest.TestCase):
    def setUp(self):
        layers = {kind: gpd.GeoDataFrame({"area_id": [], "geometry": []}, crs="EPSG:5880")
                  for kind in ap.TERRITORY_KINDS}
        patcher = patch.object(ap, "load_areas", return_value=(None, layers, {}))
        patcher.start()
        self.addCleanup(patcher.stop)

    def load(self, data):
        with patch.object(Path, "read_text", return_value=json.dumps(data)):
            return ap.load_points(Path("points.json"))

    def test_complete_days_boundaries_and_validate_all_source_points(self):
        points = [focus("2026-10-04T00:00:00Z"), focus("2026-10-10T23:59:59Z"),
                  focus("2026-10-11T00:00:00Z")]
        coords, geographic, times, _, _, start, end = self.load(collection(points))
        self.assertEqual(len(coords), 2)
        self.assertEqual(geographic, [[-60, -3], [-60, -3]])
        self.assertEqual((ap.iso(start), ap.iso(end)), ("2026-10-04T00:00:00Z", "2026-10-11T00:00:00Z"))
        self.assertEqual(len(times), 2)
        with self.assertRaises(ValueError):
            self.load(collection(points, start="2026-10-04T00:00:00Z"))
        with self.assertRaises(ValueError):
            self.load(collection([focus("2026-10-11T00:00:00Z", satellite="MODIS")]))
        with self.assertRaises(ValueError):
            self.load(collection([], end="2026-10-10T23:59:59.999999Z"))

    def test_reject_invalid_values(self):
        for item in [focus("2026-10-04T12:00:00", frp=1),
                     focus("2026-10-04T12:00:00Z", frp=-1),
                     focus("2026-10-04T12:00:00Z", frp=float("nan")),
                     focus("2026-10-04T12:00:00Z", lon=181),
                     focus("2026-10-11T12:00:01Z")]:
            with self.subTest(item=item), self.assertRaises(ValueError):
                self.load(collection([item]))

    def test_activity_strict_thresholds_and_zero(self):
        def result(previous, current):
            return ap.activity([{"contagem": v} for v in [999, previous, 0, 0, current, 0, 0]])
        self.assertEqual(result(5, 6)["classificacao"], "estavel")
        self.assertEqual(result(5, 4)["classificacao"], "estavel")
        self.assertEqual(result(5, 7)["classificacao"], "aumentando")
        self.assertEqual(result(5, 3)["classificacao"], "reduzindo")
        self.assertEqual(result(0, 1)["classificacao"], "nova_atividade")
        self.assertIsNone(result(0, 1)["variacao_percentual"])
        self.assertEqual(result(0, 0)["variacao_percentual"], 0)

    def test_historical_limit_requires_matching_complete_source(self):
        item = focus("2026-10-04T00:00:00Z", frp=3)
        item["properties"]["id"] = "a"
        original = collection([item], "2026-10-03T23:59:59.999999Z",
                              "2026-10-10T23:59:59.999999Z")
        parent = collection([item], "2026-09-01T00:00:00Z", "2026-11-01T00:00:00Z")
        with patch.object(Path, "read_text", return_value=json.dumps(parent)):
            result = ap.reconcile_historical(original, Path("parent"))
        self.assertEqual(result["metadata"]["end_utc_inclusive"], "2026-10-11T00:00:00Z")
        original["metadata"]["end_utc_inclusive"] = "2026-10-10T23:59:59.999999Z"
        parent["features"] = []
        with patch.object(Path, "read_text", return_value=json.dumps(parent)):
            with self.assertRaises(ValueError):
                ap.reconcile_historical(original, Path("parent"))

    def test_hull_overlap_daily_values_and_empty_areas(self):
        data = collection([focus("2026-10-04T00:00:00Z", frp=0),
                           focus("2026-10-04T12:00:00Z", frp=10),
                           focus("2026-10-05T12:00:00Z"),
                           focus("2026-10-06T12:00:00Z", lon=-70),
                           focus("2026-10-11T00:00:00Z")])
        square = {"type": "Polygon", "coordinates": [[[-61, -4], [-59, -4], [-59, -2],
                                                      [-61, -2], [-61, -4]]]}
        features = [{"type": "Feature", "geometry": square, "properties": {"id_ensaio": i}}
                    for i in [3, 5]]
        areas = {"type": "FeatureCollection", "features": features}
        def read(path, **kwargs):
            return json.dumps(data if path.name == "points" else areas)
        with patch.object(Path, "read_text", read), patch.object(Path, "write_text") as write, patch.object(Path, "mkdir"):
            output = ap.run(Path("points"), Path("out"), Path("territory"), Path("areas"), points_output=Path("points-out"))
        exported = json.loads(write.call_args_list[1].args[0])
        self.assertEqual(exported["metadata"]["gerado_em_utc"], output["metadata"]["gerado_em_utc"])
        for area in exported["areas"].values():
            self.assertEqual(area["mais_recente_utc"], "2026-10-05T12:00:00Z")
            self.assertCountEqual(area["pontos"], [[-60, -3, 2], [-60, -3, 2], [-60, -3, 1]])
        self.assertEqual([x["properties"]["id_ensaio"] for x in output["features"]], [3, 5])
        for f in output["features"]:
            projected = ap.ops.transform(ap.PROJECT, ap.geometry.shape(square))
            self.assertEqual(f["properties"]["area_envoltorio_ha_epsg5880"],
                             round(projected.area / 10000, 2))
            self.assertEqual(f["properties"]["centro_aproximado"]["metodo"], "ponto_interno")
            self.assertAlmostEqual(f["properties"]["centro_aproximado"]["lon"], -60, delta=0.1)
            daily = f["properties"]["serie_diaria"]
            self.assertEqual(len(daily), 7)
            self.assertEqual((daily[0]["contagem"], daily[0]["frp_soma"],
                              daily[0]["frp_mediana"], daily[0]["frp_disponiveis"]), (2, 10, 5, 2))
            self.assertEqual((daily[1]["contagem"], daily[1]["frp_disponiveis"],
                              daily[1]["frp_soma"]), (1, 0, None))
            self.assertEqual((daily[2]["contagem"], daily[2]["frp_mediana"]), (0, None))
        areas["features"] = []
        with patch.object(Path, "read_text", read), patch.object(Path, "write_text"), patch.object(Path, "mkdir"):
            output = ap.run(Path("points"), Path("out"), Path("territory"), Path("areas"))
        self.assertEqual(output["features"], [])
        self.assertEqual(output["metadata"]["total_areas"], 0)

    def test_relative_days_use_most_recent_detection_and_exact_24h_boundaries(self):
        data = collection([focus("2026-10-10T12:00:00Z"),
                           focus("2026-10-09T12:00:00.000001Z"),
                           focus("2026-10-09T12:00:00Z"),
                           focus("2026-10-04T12:00:00Z")])
        square = {"type": "Polygon", "coordinates": [[[-61, -4], [-59, -4], [-59, -2],
                                                      [-61, -2], [-61, -4]]]}
        areas = {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": square, "properties": {"id_ensaio": 1}}]}
        def read(path, **kwargs):
            return json.dumps(data if path.name == "points" else areas)
        with patch.object(Path, "read_text", read), patch.object(Path, "write_text") as write, patch.object(Path, "mkdir"):
            ap.run(Path("points"), Path("out"), Path("territory"), Path("areas"), points_output=Path("points-out"))
        area = json.loads(write.call_args_list[1].args[0])["areas"]["1"]
        self.assertEqual(area["mais_recente_utc"], "2026-10-10T12:00:00Z")
        self.assertCountEqual([point[2] for point in area["pontos"]], [1, 1, 2, 7])

    def test_kernel_groups_on_core_and_no_points(self):
        self.assertEqual(list(ap.calculated(np.empty((0, 2)), None)), [])
        core = box(0, 0, 1000, 1000)
        with patch.object(ap, "kernel_grid", return_value=(None, None)), \
             patch.object(ap, "delineate", return_value=[(core, 26), (core, 26)]), \
             patch.object(ap, "occupied_cells", side_effect=[(30, 5, 3, 2), (30, 5, 3, 3)]) as occupied, \
             patch.object(ap, "UNPROJECT", lambda x, y: (x, y)):
            areas = list(ap.calculated(np.array([[0, 0]]), object()))
        self.assertEqual(len(areas), 1)
        self.assertEqual(areas[0]["properties"]["grupos_validos"], 3)
        self.assertIs(occupied.call_args.args[0], core)
        self.assertEqual(occupied.call_args.args[3], 10)

    def test_territorial_intersections_are_scoped_to_the_actual_state_portion(self):
        def layer(ids, shapes):
            return gpd.GeoDataFrame({"area_id": ids, "geometry": shapes}, crs="EPSG:5880")
        indexes = ap.territory_index({
            "estados": layer(["A", "B"], [box(0, 0, 10, 10), box(10, 0, 20, 10)]),
            "municipios": layer(["1", "2"], [box(0, 0, 10, 10), box(10, 0, 20, 10)]),
            "ucs": layer(["u"], [box(12, 1, 15, 5)]),
            "tis": layer(["t"], [box(1, 1, 3, 5)]),
        })
        areas, by_state = ap.territory_crossings(box(2, 2, 14, 4), indexes)
        self.assertEqual(areas, {"estados": ["A", "B"], "municipios": ["1", "2"],
                                 "ucs": ["u"], "tis": ["t"]})
        self.assertEqual(by_state["A"]["ucs"], [])
        self.assertEqual(by_state["A"]["tis"], ["t"])
        self.assertEqual(by_state["B"]["ucs"], ["u"])
        self.assertEqual(by_state["B"]["tis"], [])


if __name__ == "__main__":
    unittest.main()
