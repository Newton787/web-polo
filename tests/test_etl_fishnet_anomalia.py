import json
import tempfile
import unittest
from datetime import date
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
from pyproj import Transformer
from shapely.geometry import box

from scripts.etl_fishnet_anomalia import (
    CsvInput,
    aggregate_csv_files,
    build_anomaly_layer,
    choose_complete_baseline_years,
    coverage_contains,
    generate_hex_grid,
    hex_coordinates,
    inputs_for_periods,
    load_territory,
    reference_mask,
    reference_sensor,
    run_pipeline,
)


class FishnetAnomalyTests(unittest.TestCase):
    def test_sensor_policy_switches_at_2020(self):
        self.assertEqual(reference_sensor(2017), "NPP-375")
        self.assertEqual(reference_sensor(2018), "NPP-375")
        self.assertEqual(reference_sensor(2019), "NPP-375")
        self.assertEqual(reference_sensor(2020), "NOAA-20")

    def test_reference_mask_enforces_sensor_and_local_hour_boundaries(self):
        timestamps = pd.Series(
            pd.to_datetime(
                [
                    "2017-12-01T14:00:00Z",
                    "2017-12-02T01:59:00Z",
                    "2017-12-02T02:00:00Z",
                    "2017-12-01T14:00:00Z",
                    "2017-12-01T14:00:00Z",
                    "2018-01-01T14:00:00Z",
                    "2018-01-01T14:00:00Z",
                    "2019-01-01T14:00:00Z",
                    "2019-01-01T14:00:00Z",
                    "2019-01-01T14:00:00Z",
                    "2020-01-01T14:00:00Z",
                    "2020-01-01T14:00:00Z",
                ],
                utc=True,
            )
        )
        satellites = pd.Series(
            [
                "NPP-375",
                "NPP-375",
                "NPP-375",
                "NOAA-20",
                "NPP-375D",
                "NOAA-20",
                "NPP-375",
                "NOAA-20",
                "NPP-375",
                "NOAA-21",
                "NOAA-20",
                "NPP-375",
            ]
        )
        periods = {
            2017: (date(2017, 12, 1), date(2017, 12, 31)),
            2018: (date(2018, 1, 1), date(2018, 1, 31)),
            2019: (date(2019, 1, 1), date(2019, 1, 31)),
            2020: (date(2020, 1, 1), date(2020, 1, 31)),
        }

        mask, _ = reference_mask(timestamps, satellites, periods)

        self.assertEqual(
            mask.tolist(), [True, True, False, False, False, False, True, False, True, False, True, False]
        )

    def test_local_day_coverage_includes_following_utc_date(self):
        final_day_only = [
            CsvInput(Path("one.csv"), date(2025, 12, 31), date(2025, 12, 31))
        ]
        full_window = [
            CsvInput(Path("one.csv"), date(2025, 12, 31), date(2025, 12, 31)),
            CsvInput(Path("two.csv"), date(2026, 1, 1), date(2026, 1, 1)),
        ]

        self.assertFalse(
            coverage_contains(final_day_only, date(2025, 12, 31), date(2025, 12, 31))
        )
        self.assertTrue(
            coverage_contains(full_window, date(2025, 12, 31), date(2025, 12, 31))
        )

    def test_only_fully_covered_years_enter_baseline(self):
        inputs = [
            CsvInput(Path("2016.csv"), date(2016, 1, 1), date(2016, 1, 2)),
            CsvInput(Path("2025.csv"), date(2025, 1, 1), date(2025, 1, 2)),
            CsvInput(Path("2026.csv"), date(2026, 1, 1), date(2026, 1, 2)),
        ]

        complete, missing, _ = choose_complete_baseline_years(
            date(2026, 1, 1), date(2026, 1, 1), inputs
        )

        self.assertEqual(complete, [2016, 2025])
        self.assertEqual(missing, [year for year in range(2016, 2026) if year not in complete])

    def test_only_files_relevant_to_complete_periods_are_processed(self):
        inputs = [
            CsvInput(Path("2010.csv"), date(2010, 1, 1), date(2010, 12, 31)),
            CsvInput(Path("2025.csv"), date(2025, 1, 1), date(2025, 1, 2)),
            CsvInput(Path("2026.csv"), date(2026, 1, 1), date(2026, 1, 2)),
        ]

        selected = inputs_for_periods(
            inputs,
            {
                2025: (date(2025, 1, 1), date(2025, 1, 1)),
                2026: (date(2026, 1, 1), date(2026, 1, 1)),
            },
        )

        self.assertEqual([item.path.name for item in selected], ["2025.csv", "2026.csv"])

    def test_chunk_aggregation_and_anomaly_use_bdqueimadas_schema(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "bdqueimadas_2025-01-01_2025-01-02.csv"
            pd.DataFrame(
                {
                    "DataHora": [
                        "2025-01-01T14:00:00Z",
                        "2025-01-01T15:00:00Z",
                        "2025-01-01T16:00:00Z",
                    ],
                    "Satelite": ["NOAA-20", "NOAA-21", "NOAA-20"],
                    "Latitude": [0.0, 0.0, 0.0],
                    "Longitude": [-54.0, -54.0, -54.0],
                }
            ).to_csv(path, index=False)
            transformer = Transformer.from_crs("EPSG:4326", "EPSG:5880", always_xy=True)
            x, y = transformer.transform(-54.0, 0.0)
            boundary = box(x - 10_000, y - 10_000, x + 10_000, y + 10_000)
            inputs = [CsvInput(path, date(2025, 1, 1), date(2025, 1, 2))]
            periods = {2025: (date(2025, 1, 1), date(2025, 1, 1))}

            counts, summary = aggregate_csv_files(
                inputs, periods, boundary, chunk_size=2
            )
            q, r = hex_coordinates([x], [y])
            axial_q, axial_r = int(q[0]), int(r[0])
            grid = gpd.GeoDataFrame(
                {
                    "q": [axial_q],
                    "r": [axial_r],
                    "hex_id": [f"{axial_q}_{axial_r}"],
                },
                geometry=[box(x - 2_500, y - 2_500, x + 2_500, y + 2_500)],
                crs="EPSG:5880",
            )
            result = build_anomaly_layer(grid, counts, 2025, [2016], [])

        self.assertEqual(summary["selected_reference_records"], 2)
        self.assertEqual(summary["records_inside_territory"], 2)
        self.assertEqual(result.loc[0, "focos_atual_noaa20"], 2)
        self.assertEqual(result.loc[0, "media_10a_ref"], 0)
        self.assertEqual(result.loc[0, "desvio_abs"], 2)

    def test_hex_origin_maps_to_axial_origin(self):
        q, r = hex_coordinates([0.0], [0.0])
        self.assertEqual((int(q[0]), int(r[0])), (0, 0))

    def test_generated_hexagons_keep_2500_m_sides_and_5000_m_vertex_span(self):
        grid = generate_hex_grid(box(-100, -100, 100, 100))
        origin = grid.loc[grid["hex_id"] == "0_0", "geometry"].iloc[0]
        vertices = np.asarray(origin.exterior.coords)
        side_lengths = np.linalg.norm(np.diff(vertices, axis=0), axis=1)

        self.assertTrue(np.allclose(side_lengths, 2500.0))
        self.assertAlmostEqual(origin.bounds[3] - origin.bounds[1], 5000.0)

    def test_pipeline_writes_geojson_and_auditable_baseline_metadata(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            input_dir = root / "raw"
            input_dir.mkdir()
            territory_path = root / "territory.gpkg"
            output_path = root / "live" / "anomalia_hex_5km.geojson"

            for year, count in ((2025, 1), (2026, 2)):
                rows = [
                    {
                        "DataHora": f"{year}-01-01T14:00:00Z",
                        "Satelite": "NOAA-20",
                        "Latitude": 0.0,
                        "Longitude": -54.0,
                    }
                    for _ in range(count)
                ]
                if year == 2026:
                    rows.append(
                        {
                            "DataHora": f"{year}-01-01T15:00:00Z",
                            "Satelite": "NOAA-21",
                            "Latitude": 0.0,
                            "Longitude": -54.0,
                        }
                    )
                pd.DataFrame(rows).to_csv(
                    input_dir
                    / f"bdqueimadas_{year}-01-01_{year}-01-02.csv",
                    index=False,
                )

            territory = gpd.GeoDataFrame(
                {"name": ["test territory"]},
                geometry=[box(-54.05, -0.05, -53.95, 0.05)],
                crs="EPSG:4326",
            )
            territory.to_file(
                territory_path, layer="amazonia_legal", driver="GPKG"
            )

            layer, metadata = run_pipeline(
                input_dir,
                territory_path,
                output_path,
                date(2026, 1, 1),
                date(2026, 1, 1),
                chunk_size=2,
            )

            saved = gpd.read_file(output_path)
            metadata_path = output_path.with_name(
                output_path.stem + ".metadata.json"
            )
            saved_metadata = json.loads(metadata_path.read_text(encoding="utf-8"))

        self.assertEqual(saved.crs.to_epsg(), 4326)
        self.assertIn("pm25_dias_acima_15", saved.columns)
        self.assertTrue(saved["pm25_dias_acima_15"].isna().all())
        self.assertEqual(metadata["baseline_years_used"], [2025])
        self.assertEqual(saved_metadata["baseline_years_count"], 1)
        self.assertEqual(metadata["records_inside_territory"], 3)
        self.assertEqual(int(layer["focos_atual_noaa20"].max()), 2)
        self.assertEqual(float(layer["media_10a_ref"].max()), 1.0)
        self.assertEqual(float(layer["desvio_abs"].max()), 1.0)
        self.assertEqual(metadata["pm25_status"], "not_sampled_by_this_pipeline")

    def test_load_territory_filters_the_nine_legal_amazon_states(self):
        abbreviations = ["RO", "AC", "AM", "RR", "PA", "AP", "TO", "MA", "MT"]
        geometries = [
            box(-70 + index, -2, -69.9 + index, -1.9)
            for index in range(len(abbreviations))
        ]
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "states.gpkg"
            states = gpd.GeoDataFrame(
                {"abbrev_state": abbreviations},
                geometry=geometries,
                crs="EPSG:4326",
            )
            states.to_file(path, layer="estados", driver="GPKG")

            boundary = load_territory(path)

        self.assertFalse(boundary.is_empty)
        self.assertTrue(boundary.is_valid)


if __name__ == "__main__":
    unittest.main()
