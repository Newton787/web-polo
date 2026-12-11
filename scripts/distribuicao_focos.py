"""Protótipo de distribuição espacial de focos; não mede volume ou área queimada."""

import argparse
from collections import Counter
from contextlib import closing
from datetime import timedelta
import json
import math
from pathlib import Path
import sqlite3

import geopandas as gpd
import numpy as np
from pyproj import Transformer
import shapely
from shapely.geometry import Polygon, mapping
from shapely.ops import transform

try:
    from .etl_fishnet_anomalia import (
        HEX_RADIUS_M, OUTPUT_CRS, SQRT3, TARGET_CRS, coverage_contains,
        hex_coordinates, parse_date,
    )
    from .incremental_fishnet import query_counts, read_sources
    from .etl_focos_operacionais import AREAS, TERRITORY_LAYERS, area_id
except ImportError:
    from etl_fishnet_anomalia import (
        HEX_RADIUS_M, OUTPUT_CRS, SQRT3, TARGET_CRS, coverage_contains,
        hex_coordinates, parse_date,
    )
    from incremental_fishnet import query_counts, read_sources
    from etl_focos_operacionais import AREAS, TERRITORY_LAYERS, area_id


NEIGHBORS = ((1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1))
REPETITIONS = 200


def centers(cells, side):
    cells = np.asarray(cells, dtype=np.int64).reshape(-1, 2)
    return (
        SQRT3 * side * (cells[:, 0] + cells[:, 1] / 2),
        1.5 * side * cells[:, 1],
    )


def coarse_cell(q, r, side):
    x, y = centers([(q, r)], HEX_RADIUS_M)
    cq, cr = hex_coordinates(x * HEX_RADIUS_M / side, y * HEX_RADIUS_M / side)
    return int(cq[0]), int(cr[0])


def zero_days(db, periods):
    result = {}
    for label, start, end in periods:
        present = {
            day for (day,) in db.execute(
                "SELECT local_date FROM daily_counts WHERE local_date BETWEEN ? AND ? "
                "GROUP BY local_date HAVING SUM(count) > 0",
                (start.isoformat(), end.isoformat()),
            )
        }
        result[label] = [
            (start + timedelta(days=offset)).isoformat()
            for offset in range((end - start).days + 1)
            if (start + timedelta(days=offset)).isoformat() not in present
        ]
    return result


def load_scope(path, layer):
    frame = gpd.read_file(path, layer=layer)
    if frame.empty or frame.crs is None:
        raise ValueError("O recorte está vazio ou não possui CRS definido.")
    geometries = frame.to_crs(TARGET_CRS).geometry.dropna()
    geometries = geometries.loc[~geometries.is_empty].make_valid()
    if geometries.empty:
        raise ValueError("O recorte não contém geometria válida.")
    scope = shapely.union_all(geometries.to_numpy())
    if scope.is_empty or not scope.is_valid or scope.geom_type not in ("Polygon", "MultiPolygon"):
        raise ValueError("O recorte precisa ser uma geometria poligonal válida.")
    shapely.prepare(scope)
    return scope


def aggregate_cells(counts, labels, cell_side, scope=None):
    """Agrega as contagens já disponíveis; o recorte usa centros da grade fina."""
    filtered = Counter()
    assignments = {}
    for (year, q, r), count in counts.items():
        if (q, r) not in assignments:
            x, y = centers([(q, r)], HEX_RADIUS_M)
            if scope is not None and not shapely.covers(scope, shapely.Point(x[0], y[0])):
                assignments[(q, r)] = None
            else:
                assignments[(q, r)] = coarse_cell(q, r, cell_side)
        cell = assignments[(q, r)]
        if cell is not None:
            filtered[(year, cell)] += count
    cells = sorted({cell for _, cell in filtered})
    matrix = np.zeros((len(labels), len(cells)), dtype=np.int64)
    positions = {cell: i for i, cell in enumerate(cells)}
    for row, year in enumerate(labels):
        for (label, cell), count in filtered.items():
            if label == year:
                matrix[row, positions[cell]] = count
    return cells, matrix


def connected_components(cells):
    remaining = set(cells)
    groups = []
    while remaining:
        first = min(remaining)
        remaining.remove(first)
        stack = [first]
        group = []
        while stack:
            q, r = stack.pop()
            group.append((q, r))
            for dq, dr in NEIGHBORS:
                neighbor = (q + dq, r + dr)
                if neighbor in remaining:
                    remaining.remove(neighbor)
                    stack.append(neighbor)
        groups.append(sorted(group))
    return groups


def analyze_distribution(matrix, labels, cells, suspect_days, min_total=500,
                         min_excess=50, seed=42):
    """Calcula resultados a partir de contagens por ano e célula, sem acesso a arquivos."""
    matrix = np.asarray(matrix)
    if (matrix.ndim != 2 or matrix.shape != (len(labels), len(cells))
            or not np.issubdtype(matrix.dtype, np.integer) or (matrix < 0).any()):
        raise ValueError("As contagens devem ser uma matriz de inteiros não negativos.")
    if len(labels) < 1 or len(set(labels)) != len(labels) or len(set(cells)) != len(cells):
        raise ValueError("Informe anos e células distintos, incluindo o ano atual.")
    if min_total < 1 or min_excess < 0:
        raise ValueError("min_total deve ser positivo e min_excess não negativo.")

    totals = matrix.sum(axis=1)
    excluded = {}
    valid_rows = []
    for row, year in enumerate(labels[1:], 1):
        reasons = []
        if suspect_days.get(year):
            reasons.append("dias_sem_focos_no_territorio")
        if totals[row] < min_total:
            reasons.append("total_abaixo_do_minimo")
        if reasons:
            excluded[str(year)] = reasons
        else:
            valid_rows.append(row)

    selected = matrix[[0, *valid_rows]]
    used = selected.any(axis=0)
    selected = selected[:, used]
    cells = [cell for cell, keep in zip(cells, used) if keep]
    years = [labels[row] for row in valid_rows]
    n = len(years)
    current_total = int(totals[0])
    total_by_year = {str(year): int(total) for year, total in zip(labels, totals)}
    result = {
        "veredito": "sem_veredito", "d": None, "d_bruto": None, "k": None,
        "n": n, "d_por_ano": {}, "totais_por_ano": total_by_year,
        "anos_validos": years, "anos_excluidos": excluded,
        "motivos_sem_veredito": [], "tamanho_amostra": None,
    }
    if current_total < min_total:
        result["motivos_sem_veredito"].append("total_atual_abaixo_do_minimo")
    if suspect_days.get(labels[0]):
        result["motivos_sem_veredito"].append("dias_sem_focos_no_periodo_atual")
    if n < 5:
        result["motivos_sem_veredito"].append("menos_de_cinco_anos_validos")

    reference = selected[1:] / totals[valid_rows, None] if n else None
    expected = reference.mean(axis=0) * current_total if n else None
    current_p = selected[0] / current_total if current_total else None
    if n and current_p is not None:
        current_reference = reference.mean(axis=0)
        result["d_bruto"] = float(np.abs(current_p - current_reference).sum() / 2)

    if n >= 2 and current_total > 0:
        sample_size = min(current_total, *(int(totals[row]) for row in valid_rows))
        rng = np.random.default_rng(seed)
        medians = []
        raw = []
        for row in range(n + 1):
            # Cada ano histórico usa apenas os outros n-1 anos históricos; isso
            # tende a tornar a comparação com o atual um pouco conservadora.
            ref = current_reference if row == 0 else np.delete(reference, row - 1, axis=0).mean(axis=0)
            full = selected[row] / selected[row].sum()
            raw.append(float(np.abs(full - ref).sum() / 2))
            draws = rng.multivariate_hypergeometric(
                selected[row], sample_size, size=REPETITIONS
            )
            distances = np.abs(draws / sample_size - ref).sum(axis=1) / 2
            medians.append(float(np.median(distances)))
        result["tamanho_amostra"] = sample_size
        result["d"] = medians[0]
        result["d_por_ano"] = {
            str(year): {"d": medians[i + 1], "d_bruto": raw[i + 1]}
            for i, year in enumerate(years)
        }
        result["k"] = sum(distance < medians[0] for distance in medians[1:])
        if not result["motivos_sem_veredito"]:
            k = result["k"]
            result["veredito"] = (
                "atipica" if k == n else "pouco_comum" if k >= 0.8 * n else "tipica"
            )

    if n and current_p is not None:
        excess = selected[0] - expected
        highlighted = (excess >= min_excess) & (
            (current_p > reference).sum(axis=0) >= math.ceil(0.9 * n)
        )
    else:
        excess = None
        highlighted = np.zeros(len(cells), dtype=bool)
    return result, cells, selected[0], expected, excess, highlighted


def cell_polygon(cell, side):
    x, y = centers([cell], side)
    angles = np.radians(np.arange(30, 390, 60))
    return Polygon(zip(x[0] + side * np.cos(angles), y[0] + side * np.sin(angles)))


def geographic_results(cells, current, expected, excess, highlighted, side):
    polygons = {cell: cell_polygon(cell, side) for cell in cells}
    positions = {cell: i for i, cell in enumerate(cells)}
    transformer = Transformer.from_crs(TARGET_CRS, OUTPUT_CRS, always_xy=True)
    groups = connected_components(cell for cell, flag in zip(cells, highlighted) if flag)
    spots = []
    for group in groups:
        indices = [positions[cell] for cell in group]
        centroid = shapely.union_all([polygons[cell] for cell in group]).centroid
        longitude, latitude = transformer.transform(centroid.x, centroid.y, errcheck=True)
        spots.append({
            "celulas": group, "focos_atuais": int(current[indices].sum()),
            "esperados": float(expected[indices].sum()),
            "excesso": float(excess[indices].sum()), "numero_celulas": len(group),
            "latitude": latitude, "longitude": longitude,
        })
    spots.sort(key=lambda spot: (-spot["excesso"], spot["celulas"][0]))
    ids = {}
    for number, spot in enumerate(spots, 1):
        spot["id"] = number
        for cell in spot.pop("celulas"):
            ids[cell] = number
    features = []
    for i, cell in enumerate(cells):
        features.append({
            "type": "Feature",
            "geometry": mapping(transform(
                lambda x, y: transformer.transform(x, y, errcheck=True), polygons[cell]
            )),
            "properties": {
                "q": cell[0], "r": cell[1], "atual": int(current[i]),
                "esperado": float(expected[i]) if expected is not None else None,
                "excesso": float(excess[i]) if excess is not None else None,
                "destacada": bool(highlighted[i]), "id_mancha": ids.get(cell),
            },
        })
    return spots, {"type": "FeatureCollection", "features": features}


def territorial_groups(counts, daily, result, cells, highlighted, territory, side):
    """Desagrega a referência regional pela grade fina, sem recalcular o veredito."""
    valid_years = result["anos_validos"]
    total = result["totais_por_ano"][str(result["periodo"]["fim"][:4])]
    totals = result["totais_por_ano"]
    fine_cells = sorted({(q, r) for _, q, r in counts} | {(q, r) for _, q, r in daily})
    x, y = centers(fine_cells, HEX_RADIUS_M)
    points = gpd.GeoDataFrame(
        geometry=gpd.points_from_xy(x, y), crs=TARGET_CRS
    )
    memberships = {kind: {} for kind in AREAS}
    for kind, (id_field, _) in AREAS.items():
        frame = gpd.read_file(territory, layer=TERRITORY_LAYERS[kind])
        if (frame.empty or frame.crs is None or id_field not in frame or
                frame.geometry.isna().any() or not frame.geometry.is_valid.all()):
            raise ValueError(f"Camada territorial inválida: {kind}.")
        frame = frame.to_crs(TARGET_CRS)
        frame["area_id"] = frame[id_field].map(area_id)
        if frame["area_id"].duplicated().any():
            raise ValueError(f"Identificador territorial duplicado: {kind}.")
        joined = gpd.sjoin(points, frame[["area_id", "geometry"]], predicate="intersects")
        memberships[kind] = joined.groupby(level=0)["area_id"].agg(
            lambda values: tuple(sorted(set(values)))
        ).to_dict()

    flags = {cell for cell, flag in zip(cells, highlighted) if flag}
    positions = {cell: i for i, cell in enumerate(fine_cells)}
    grouped = {}
    fine_to_group = {}
    for fine, index in positions.items():
        coarse = coarse_cell(*fine, side)
        areas = tuple(memberships[kind].get(index, ()) for kind in AREAS)
        key = (areas, coarse)
        fine_to_group[fine] = key
        if key not in grouped:
            grouped[key] = {
                "areas": dict(zip(AREAS, areas)), "q": coarse[0], "r": coarse[1],
                "destacada": coarse in flags, "atual": 0,
                "esperado": 0.0 if valid_years else None,
                "diarios": [0] * 30,
            }
    current_year = int(result["periodo"]["fim"][:4])
    for (year, q, r), count in counts.items():
        group = grouped[fine_to_group[(q, r)]]
        if year == current_year:
            group["atual"] += count
        elif year in valid_years:
            group["esperado"] += total * count / totals[str(year)] / len(valid_years)
    for (day_index, q, r), count in daily.items():
        grouped[fine_to_group[(q, r)]]["diarios"][day_index] += count
    return list(grouped.values())


def positive_int(value):
    parsed = int(value)
    if parsed < 1:
        raise argparse.ArgumentTypeError("O valor deve ser positivo.")
    return parsed


def positive_float(value):
    parsed = float(value)
    if not math.isfinite(parsed) or parsed <= 0:
        raise argparse.ArgumentTypeError("O valor deve ser finito e positivo.")
    return parsed


def nonnegative_float(value):
    parsed = float(value)
    if not math.isfinite(parsed) or parsed < 0:
        raise argparse.ArgumentTypeError("O valor deve ser finito e não negativo.")
    return parsed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", required=True, type=Path)
    parser.add_argument("--end", required=True, type=parse_date)
    parser.add_argument("--days", required=True, type=positive_int)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--scope-file", type=Path)
    parser.add_argument("--scope-layer")
    parser.add_argument("--public-output", type=Path)
    parser.add_argument("--territories", type=Path)
    parser.add_argument("--cell-side", type=positive_float, default=25000.0)
    parser.add_argument("--min-total", type=positive_int, default=500)
    parser.add_argument("--min-excess", type=nonnegative_float, default=50.0)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args(argv)
    if args.scope_layer and not args.scope_file:
        parser.error("--scope-layer exige --scope-file.")
    if args.territories and (not args.public_output or args.scope_file):
        parser.error("--territories exige --public-output e recorte regional inteiro.")
    if args.seed < 0:
        parser.error("--seed deve ser não negativa.")
    if args.public_output:
        protected = [args.database, args.output_dir / "resumo.json", args.output_dir / "celulas.geojson"]
        if args.scope_file:
            protected.append(args.scope_file)
        if args.territories:
            protected.append(args.territories)
        if args.public_output.resolve() in {path.resolve() for path in protected}:
            parser.error("--public-output não pode sobrescrever a base, o recorte ou as saídas originais.")

    start = args.end - timedelta(days=args.days - 1)
    with closing(sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        sources = read_sources(db)
        counts, years, missing, periods = query_counts(db, start, args.end, sources)
        suspect = zero_days(db, periods)
        daily = {}
        daily_start = args.end - timedelta(days=29)
        if args.territories:
            if not coverage_contains(sources, daily_start, args.end):
                raise ValueError("Cobertura UTC incompleta para a série diária de 30 dias.")
            for day, q, r, count in db.execute(
                "SELECT local_date, q, r, SUM(count) FROM daily_counts "
                "WHERE local_date BETWEEN ? AND ? GROUP BY local_date, q, r",
                (daily_start.isoformat(), args.end.isoformat()),
            ):
                daily[((parse_date(day) - daily_start).days, q, r)] = count
            daily_suspect = zero_days(db, [(args.end.year, daily_start, args.end)])[args.end.year]
    scope = load_scope(args.scope_file, args.scope_layer) if args.scope_file else None
    labels = [args.end.year, *years]
    cells, matrix = aggregate_cells(counts, labels, args.cell_side, scope)
    result, cells, current, expected, excess, highlighted = analyze_distribution(
        matrix, labels, cells, suspect, args.min_total, args.min_excess, args.seed
    )
    for year in missing:
        result["anos_excluidos"][str(year)] = ["cobertura_utc_incompleta"]
    spots, geojson = geographic_results(
        cells, current, expected, excess, highlighted, args.cell_side
    )
    result.update({
        "periodo": {"inicio": start.isoformat(), "fim": args.end.isoformat(),
                    "timezone": "America/Manaus", "janela": "10:00-22:00"},
        "periodos_analisados": {
            str(label): {"inicio": first.isoformat(), "fim": last.isoformat()}
            for label, first, last in periods
        },
        "recorte": {"arquivo": str(args.scope_file), "camada": args.scope_layer}
        if args.scope_file else None,
        "parametros": {"cell_side_m": args.cell_side, "min_total": args.min_total,
                       "min_excess": args.min_excess, "seed": args.seed,
                       "repeticoes": REPETITIONS},
        "dias_sem_focos_no_territorio": {str(year): days for year, days in suspect.items()},
        "nota_qualidade": "Dia sem focos é suspeito, mas não comprova falha de dados.",
        "manchas": spots,
    })
    summary_json = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False)
    cells_json = json.dumps(geojson, ensure_ascii=False, allow_nan=False)
    public = {
        "resumo": result,
        "celulas": [feature["properties"] for feature in geojson["features"]],
    }
    if args.territories:
        public["territorial"] = {
            "inicio_diario": daily_start.isoformat(),
            "dias_sem_registros": daily_suspect,
            "grupos": territorial_groups(
                counts, daily, result, cells, highlighted, args.territories, args.cell_side
            ),
        }
    public_json = json.dumps(public, ensure_ascii=False, allow_nan=False, separators=(",", ":")) if args.public_output else None
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / "resumo.json").write_text(summary_json, encoding="utf-8")
    (args.output_dir / "celulas.geojson").write_text(cells_json, encoding="utf-8")
    if args.public_output:
        args.public_output.parent.mkdir(parents=True, exist_ok=True)
        temporary = args.public_output.with_name(args.public_output.name + ".tmp")
        try:
            temporary.write_text(public_json, encoding="utf-8")
            temporary.replace(args.public_output)
        finally:
            if temporary.exists():
                temporary.unlink()
    if result["veredito"] == "sem_veredito":
        print("Sem veredito: " + ", ".join(result["motivos_sem_veredito"]) + ".")
    else:
        historical = [item["d"] for item in result["d_por_ano"].values()]
        print(
            f"Distribuição {result['veredito'].replace('_', ' ')}: "
            f"{result['d']:.0%} fora do padrão "
            f"(anos anteriores: {min(historical):.0%} a {max(historical):.0%})."
        )


if __name__ == "__main__":
    main()
