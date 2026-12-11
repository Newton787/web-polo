import json
import sqlite3
from datetime import date

import geopandas as gpd
import numpy as np
from pyproj import Transformer
import pytest
import shapely
from shapely.geometry import box

from scripts.etl_fishnet_anomalia import hex_coordinates
from scripts.distribuicao_focos import (
    aggregate_cells,
    analyze_distribution,
    centers,
    coarse_cell,
    connected_components,
    geographic_results,
    main,
    territorial_groups,
    zero_days,
)

X, Y = Transformer.from_crs("EPSG:4326", "EPSG:5880", always_xy=True).transform(-60, -5)
FINE_Q, FINE_R = (int(value[0]) for value in hex_coordinates([X], [Y]))
COARSE_Q, COARSE_R = coarse_cell(FINE_Q, FINE_R, 25000)


def analyze(matrix, labels=None, cells=None, **kwargs):
    matrix = np.asarray(matrix, dtype=np.int64)
    if labels is None:
        labels = list(range(2026, 2026 - len(matrix), -1))
    if cells is None:
        cells = [(COARSE_Q + i, COARSE_R) for i in range(matrix.shape[1])]
    return analyze_distribution(matrix, labels, cells, {}, **kwargs)


def test_manual_calculation_and_no_volume_anomaly():
    history = np.array([50, 100, 170, 170, 170, 170, 170])
    current = np.array([4000, 3000, 1600, 1600, 1600, 1600, 1600])
    matrix = np.vstack([current, *([history] * 10)])
    result, cells, _, expected, excess, highlighted = analyze(matrix)
    assert result["d_bruto"] == pytest.approx(4750 / 15000)
    assert expected[:2] == pytest.approx([750, 1500])
    assert excess[:2] == pytest.approx([3250, 1500])
    assert highlighted[:2].tolist() == [True, True]
    assert result["veredito"] == "atipica"
    spots, geojson = geographic_results(cells, current, expected, excess, highlighted, 25000)
    assert len(spots) == 1
    assert spots[0]["excesso"] == pytest.approx(4750)
    assert spots[0]["numero_celulas"] == 2
    assert geojson["features"][0]["properties"]["id_mancha"] == spots[0]["id"]

    equal_shares = np.vstack([2 * history, *([history] * 10)])
    result, _, _, _, _, _ = analyze(equal_shares)
    assert result["d_bruto"] == pytest.approx(0)


def test_calibration_under_common_distribution():
    rng = np.random.default_rng(20261211)
    probabilities = np.array([0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08,
                              0.09, 0.10, 0.11, 0.12, 0.22])
    atypical = 0
    for iteration in range(200):
        totals = rng.integers(800, 4000, size=11)
        matrix = np.array([rng.multinomial(total, probabilities) for total in totals])
        result, *_ = analyze(matrix, seed=iteration)
        atypical += result["veredito"] == "atipica"
    print(f"Calibração: {atypical}/200 ({atypical / 200:.1%}) atípicas")
    assert atypical / 200 <= 0.20, f"{atypical}/200 classificadas atípicas"


def test_injected_concentration_and_component_location():
    history = np.array([10, 330, 330, 330])
    current = np.array([2000, 1000, 1000, 1000])
    cells = [(COARSE_Q + i, COARSE_R) for i in (0, 3, 6, 9)]
    result, active_cells, counts, expected, excess, highlighted = analyze(
        [current, *([history] * 10)], cells=cells
    )
    assert result["veredito"] == "atipica"
    spots, geojson = geographic_results(active_cells, counts, expected, excess, highlighted, 25000)
    assert len(spots) == 1
    assert spots[0]["focos_atuais"] == 2000
    assert geojson["features"][0]["properties"]["destacada"] is True
    assert not any(f["properties"]["destacada"] for f in geojson["features"][1:])


def test_unavailable_verdicts_and_suspect_reference():
    history = [500, 500]
    small, *_ = analyze([[10, 10], *([history] * 10)])
    assert small["veredito"] == "sem_veredito"
    assert "total_atual_abaixo_do_minimo" in small["motivos_sem_veredito"]
    few, *_ = analyze([history, *([history] * 4)])
    assert few["veredito"] == "sem_veredito"
    assert "menos_de_cinco_anos_validos" in few["motivos_sem_veredito"]
    labels = [2026, 2025, 2024, 2023, 2022, 2021, 2020]
    result, *_ = analyze_distribution(
        np.array([history] * len(labels)), labels, [(0, 0), (1, 0)],
        {2026: ["2026-01-02"], 2025: ["2025-01-02"]},
    )
    assert result["veredito"] == "sem_veredito"
    assert "dias_sem_focos_no_periodo_atual" in result["motivos_sem_veredito"]
    assert result["anos_excluidos"]["2025"] == ["dias_sem_focos_no_territorio"]
    assert result["n"] == 5


def test_no_foci_and_no_reference_are_explicit():
    result, cells, current, expected, excess, highlighted = analyze(
        np.zeros((2, 2), dtype=np.int64)
    )
    assert result["veredito"] == "sem_veredito"
    assert result["d"] is result["d_bruto"] is None
    assert cells == []
    assert expected is excess is None
    spots, geojson = geographic_results(cells, current, expected, excess, highlighted, 25000)
    assert spots == [] and geojson["features"] == []


def test_highlight_requires_strictly_greater_historical_shares():
    history = [100, 900]
    result, _, _, _, _, highlighted = analyze(
        [history, *([history] * 10)], min_excess=0
    )
    assert result["veredito"] == "tipica"
    assert not highlighted.any()


def test_grid_assignment_and_six_neighbors():
    assert coarse_cell(10, 0, 25000) == (1, 0)
    assert coarse_cell(0, 10, 25000) == (0, 1)
    assert coarse_cell(-10, 0, 25000) == (-1, 0)
    assert coarse_cell(20, 0, 50000) == (1, 0)
    assert connected_components([(0, 0), (1, -1), (2, -2), (4, 0)]) == [
        [(0, 0), (1, -1), (2, -2)], [(4, 0)]
    ]
    x, y = centers([(0, 0)], 2500)
    scope = box(x[0] - 1, y[0] - 1, x[0] + 1, y[0] + 1)
    cells, matrix = aggregate_cells(
        {(2026, 0, 0): 20, (2026, 10, 0): 30, (2025, 10, 0): 50},
        [2026, 2025], 25000, scope
    )
    assert cells == [(0, 0)]
    assert matrix.tolist() == [[20], [0]]


def test_territorial_reference_and_overlaps_use_fine_centers(tmp_path):
    a = (FINE_Q, FINE_R)
    b = (FINE_Q + 1, FINE_R)
    assert coarse_cell(*a, 25000) == coarse_cell(*b, 25000)
    x, y = centers([a, b], 2500)
    around_a = box(x[0] - 1, y[0] - 1, x[0] + 1, y[0] + 1)
    around_both = box(min(x) - 1, min(y) - 1, max(x) + 1, max(y) + 1)
    path = tmp_path / "territories.gpkg"
    for layer, field in [
        ("estados", "abbrev_state"), ("municipios", "code_muni"),
        ("unidades_conservacao", "uc_id"), ("terras_indigenas", "code_indigenous_land"),
    ]:
        gpd.GeoDataFrame(
            {field: ["A", "B"]}, geometry=[around_a, around_both], crs="EPSG:5880"
        ).to_file(path, layer=layer, driver="GPKG")
    counts = {(2026, *a): 200, (2026, *b): 300,
              (2025, *a): 100, (2025, *b): 900}
    daily = {(29, *a): 200, (29, *b): 300, (0, *a): 3}
    summary = {"anos_validos": [2025], "totais_por_ano": {"2026": 500, "2025": 1000},
               "periodo": {"fim": "2026-06-03"}}
    groups = territorial_groups(counts, daily, summary, [coarse_cell(*a, 25000)],
                                [True], path, 25000)
    assert len(groups) == 2
    overlap = next(group for group in groups if group["areas"]["ucs"] == ("A", "B"))
    assert overlap["atual"] == 200
    assert overlap["esperado"] == pytest.approx(50)
    assert overlap["diarios"][0] == 3 and overlap["diarios"][29] == 200
    assert all(group["destacada"] for group in groups)
    assert sum(group["atual"] for group in groups) == 500
    assert sum(group["esperado"] for group in groups) == pytest.approx(500)
    summary["anos_validos"] = []
    assert all(group["esperado"] is None for group in territorial_groups(
        counts, daily, summary, [coarse_cell(*a, 25000)], [False], path, 25000
    ))


def make_database(path, missing_current_day=False):
    db = sqlite3.connect(path)
    db.executescript(
        "CREATE TABLE sources (start TEXT PRIMARY KEY, end TEXT, name TEXT);"
        "CREATE TABLE daily_counts (source_start TEXT, local_date TEXT, q INTEGER, r INTEGER, count INTEGER);"
    )
    for year in range(2016, 2027):
        source = f"{year}-01-01"
        db.execute("INSERT INTO sources VALUES (?, ?, ?)", (source, f"{year}-12-31", f"{year}.csv"))
        for day in range(1, 4):
            if missing_current_day and year == 2026 and day == 2:
                continue
            db.execute("INSERT INTO daily_counts VALUES (?, ?, ?, ?, ?)",
                       (source, f"{year}-06-{day:02}", FINE_Q, FINE_R, 200))
            db.execute("INSERT INTO daily_counts VALUES (?, ?, ?, ?, ?)",
                       (source, f"{year}-06-{day:02}", FINE_Q + 10, FINE_R, 100))
    db.commit()
    db.close()


def test_cli_readonly_scope_output_and_global_quality(tmp_path):
    database = tmp_path / "source.sqlite"
    make_database(database)
    with sqlite3.connect(database) as db:
        db.execute("DELETE FROM daily_counts WHERE local_date='2025-06-02' AND q=?", (FINE_Q,))
    before = database.read_bytes()
    scope = tmp_path / "scope.gpkg"
    x, y = centers([(FINE_Q, FINE_R)], 2500)
    gpd.GeoDataFrame({"name": ["scope"]}, geometry=[box(x[0]-1, y[0]-1, x[0]+1, y[0]+1)],
                     crs="EPSG:5880").to_file(scope, layer="area", driver="GPKG")
    output = tmp_path / "result"
    published = tmp_path / "live" / "distribution.json"
    main(["--database", str(database), "--end", "2026-06-03", "--days", "3",
          "--output-dir", str(output), "--scope-file", str(scope), "--scope-layer", "area",
          "--public-output", str(published)])
    result = json.loads((output / "resumo.json").read_text(encoding="utf-8"))
    geojson = json.loads((output / "celulas.geojson").read_text(encoding="utf-8"))
    public = json.loads(published.read_text(encoding="utf-8"))
    assert public["resumo"] == result
    assert public["celulas"] == [feature["properties"] for feature in geojson["features"]]
    assert database.read_bytes() == before
    assert result["dias_sem_focos_no_territorio"]["2025"] == []
    assert result["anos_excluidos"]["2025"] == ["total_abaixo_do_minimo"]
    assert result["totais_por_ano"]["2026"] == 600
    assert result["n"] == 9
    assert len(geojson["features"]) == 1
    assert geojson["features"][0]["properties"]["atual"] == 600
    assert shapely.geometry.shape(geojson["features"][0]["geometry"]).is_valid


def test_global_zero_day_in_current_period(tmp_path):
    database = tmp_path / "source.sqlite"
    make_database(database, missing_current_day=True)
    with sqlite3.connect(database) as db:
        assert zero_days(db, [(2026, date(2026, 6, 1), date(2026, 6, 3))]) == {
            2026: ["2026-06-02"]
        }
    output = tmp_path / "result"
    main(["--database", str(database), "--end", "2026-06-03", "--days", "3",
          "--output-dir", str(output)])
    result = json.loads((output / "resumo.json").read_text(encoding="utf-8"))
    assert result["veredito"] == "sem_veredito"
    assert "dias_sem_focos_no_periodo_atual" in result["motivos_sem_veredito"]


def test_public_output_cannot_overwrite_database(tmp_path):
    database = tmp_path / "source.sqlite"
    make_database(database)
    before = database.read_bytes()
    with pytest.raises(SystemExit):
        main(["--database", str(database), "--end", "2026-06-03", "--days", "3",
              "--output-dir", str(tmp_path / "result"), "--public-output", str(database)])
    assert database.read_bytes() == before


def test_history_with_global_zero_day_is_excluded(tmp_path):
    database = tmp_path / "source.sqlite"
    make_database(database)
    with sqlite3.connect(database) as db:
        db.execute("DELETE FROM daily_counts WHERE local_date='2025-06-02'")
    output = tmp_path / "result"
    main(["--database", str(database), "--end", "2026-06-03", "--days", "3",
          "--output-dir", str(output)])
    result = json.loads((output / "resumo.json").read_text(encoding="utf-8"))
    assert result["totais_por_ano"]["2025"] == 600
    assert result["dias_sem_focos_no_territorio"]["2025"] == ["2025-06-02"]
    assert result["anos_excluidos"]["2025"] == ["dias_sem_focos_no_territorio"]
    assert result["n"] == 9
