import json
import tempfile
import unittest
from pathlib import Path

import geopandas as gpd
from shapely.geometry import Polygon, box

from scripts.prepare_base_layers import prepare, web_layer


X = 5_000_000
Y = 10_000_000


class PrepareBaseLayersTests(unittest.TestCase):
    def create_sources(self, root, missing_state=False, sphere="Federal"):
        states = ["AC", "AM", "AP", "MA", "MT", "PA", "RO", "RR", "TO"]
        if missing_state:
            states.pop()
        frames = {
            "estados": gpd.GeoDataFrame(
                {"code_state": list(range(len(states))), "name_state": states, "abbrev_state": states},
                geometry=[box(X + i * 1000, Y, X + (i + 1) * 1000, Y + 1000) for i in range(len(states))],
                crs="EPSG:5880",
            ),
            "municipios": gpd.GeoDataFrame(
                {"code_muni": [1], "name_muni": ["M"], "code_state": [1], "abbrev_state": ["AC"]},
                geometry=[box(X, Y, X + 1000, Y + 1000)], crs="EPSG:5880",
            ),
            "unidades_conservacao": gpd.GeoDataFrame(
                {"uc_id": [1], "cd_cnuc": ["x"], "nome_uc": ["UC"], "esfera": [sphere], "categoria": ["X"]},
                geometry=[box(X + 8500, Y + 250, X + 9500, Y + 750)], crs="EPSG:5880",
            ),
            "terras_indigenas": gpd.GeoDataFrame(
                {"code_indigenous_land": [1], "name_indigenous_land": ["TI"], "fase_ti": ["X"]},
                geometry=[box(X - 500, Y + 250, X + 500, Y + 750)], crs="EPSG:5880",
            ),
        }
        for name, frame in frames.items():
            frame.to_file(root / f"{name}.gpkg", layer=name, driver="GPKG")

    def test_clips_copies_preserves_sources_and_exports_web(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            self.create_sources(root)
            original = gpd.read_file(root / "unidades_conservacao.gpkg").geometry.iloc[0]
            output = root / "derived" / "territories.gpkg"
            web_dir = root / "web"
            metadata = prepare(root, None, output, web_dir, 0)
            uc = gpd.read_file(output, layer="unidades_conservacao")
            ti = gpd.read_file(output, layer="terras_indigenas")
            self.assertAlmostEqual(uc.geometry.iloc[0].area, original.area / 2)
            self.assertAlmostEqual(ti.geometry.iloc[0].area, 250_000)
            self.assertEqual(uc.esfera.iloc[0], "Federal")
            self.assertTrue(gpd.read_file(root / "unidades_conservacao.gpkg").geometry.iloc[0].equals(original))
            self.assertEqual(gpd.read_file(web_dir / "ucs.geojson").crs.to_epsg(), 4326)
            self.assertEqual(json.loads((web_dir / "metadata.json").read_text(encoding="utf-8")), metadata)

    def test_rejects_missing_state_and_unknown_sphere(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            self.create_sources(root, missing_state=True)
            with self.assertRaisesRegex(ValueError, "Faltam UFs"):
                prepare(root, None, root / "out.gpkg", root / "web", 100)
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            self.create_sources(root, sphere="Desconhecida")
            with self.assertRaisesRegex(ValueError, "Esferas"):
                prepare(root, None, root / "out.gpkg", root / "web", 100)

    def test_accepts_combined_geopackage(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            self.create_sources(root)
            combined = root / "combined.gpkg"
            for name in ("estados", "municipios", "unidades_conservacao", "terras_indigenas"):
                gpd.read_file(root / f"{name}.gpkg").to_file(combined, layer=name, driver="GPKG")
            metadata = prepare(None, combined, root / "out.gpkg", root / "web", 0)
            self.assertEqual(metadata["layers"]["terras_indigenas"]["features"], 1)

    def test_retains_small_feature_when_simplification_changes_shape(self):
        geometry = Polygon([(X, Y), (X + 100, Y), (X + 100, Y + 10), (X + 50, Y + 5), (X, Y + 10), (X, Y)])
        frame = gpd.GeoDataFrame({"name": ["x"]}, geometry=[geometry], crs="EPSG:5880")
        web, stats = web_layer(frame, ("name",), 100)
        restored = web.to_crs("EPSG:5880").geometry.iloc[0]
        self.assertEqual(stats["features_kept_original"], 1)
        self.assertLess(restored.symmetric_difference(geometry).area, 0.001)

    def test_rejects_overwriting_a_source(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            with self.assertRaisesRegex(ValueError, "sobrescrever"):
                prepare(root, None, root / "estados.gpkg", root / "web", 100)


if __name__ == "__main__":
    unittest.main()
