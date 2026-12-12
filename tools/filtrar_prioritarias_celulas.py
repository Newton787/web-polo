"""Filtra ensaios de areas prioritarias pela ocupacao da fishnet oficial."""

import argparse
import csv
import json
from pathlib import Path

import numpy as np
from pyproj import Transformer
from shapely import geometry, ops
from shapely.strtree import STRtree

from scripts.etl_fishnet_anomalia import HEX_RADIUS_M, hex_coordinates
from tools.ensaios_areas_prioritarias import load_points

MIN_VALID_GROUPS = 3
MIN_FOCOS_PER_CELL = 10


def connected_groups(cells):
    remaining = set(map(tuple, cells))
    groups = 0
    neighbors = ((1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1))
    while remaining:
        groups += 1
        pending = [remaining.pop()]
        while pending:
            q, r = pending.pop()
            for dq, dr in neighbors:
                neighbor = (q + dq, r + dr)
                if neighbor in remaining:
                    remaining.remove(neighbor)
                    pending.append(neighbor)
    return groups


def occupied_cells(core, tree, coordinates, minimum_per_cell=1):
    if minimum_per_cell < 1:
        raise ValueError("O minimo de focos por celula deve ser positivo.")
    indices = tree.query(core, predicate="covers")
    if not len(indices):
        return 0, 0, 0, 0
    points = coordinates[indices]
    q, r = hex_coordinates(points[:, 0], points[:, 1])
    cells, counts = np.unique(np.column_stack((q, r)), axis=0, return_counts=True)
    valid_cells = cells[counts >= minimum_per_cell]
    return len(indices), len(counts), len(valid_cells), connected_groups(valid_cells)


def run(points_path, cores_path, hulls_path, output_dir, minimum_per_cell=MIN_FOCOS_PER_CELL):
    if minimum_per_cell < 1:
        raise ValueError("O minimo de focos por celula deve ser positivo.")
    coordinates, metadata = load_points(points_path)
    cores = json.loads(cores_path.read_text(encoding="utf-8"))["features"]
    hulls = json.loads(hulls_path.read_text(encoding="utf-8"))["features"]
    if not cores or len(cores) != len(hulls):
        raise ValueError("As areas originais e os envoltorios nao correspondem.")
    project = Transformer.from_crs(4326, 5880, always_xy=True).transform
    tree = STRtree([geometry.Point(x, y) for x, y in coordinates])
    retained = []
    audit = []
    for number, (core_feature, hull_feature) in enumerate(zip(cores, hulls), 1):
        core = ops.transform(project, geometry.shape(core_feature["geometry"]))
        hull = ops.transform(project, geometry.shape(hull_feature["geometry"]))
        if (not core.is_valid or core.is_empty or not hull.is_valid or hull.is_empty or
                hull_feature["properties"].get("id_ensaio") != number or
                core.convex_hull.symmetric_difference(hull).area > 1):
            raise ValueError(f"Envoltorio invalido ou incompatibilidade na area {number}.")
        point_count, cell_count, valid_cell_count, group_count = occupied_cells(
            core, tree, coordinates, minimum_per_cell
        )
        if point_count < core_feature["properties"]["nfocos"]:
            raise ValueError(f"A area {number} contem menos focos que o registro original.")
        keep = group_count >= MIN_VALID_GROUPS
        audit.append({
            "id_ensaio": number, "focos_no_kernel": point_count,
            "hexagonos_com_focos": cell_count, "hexagonos_validos": valid_cell_count,
            "grupos_validos": group_count,
            "min_focos_celula": minimum_per_cell, "mantida": "sim" if keep else "nao",
        })
        if keep:
            retained.append({
                **hull_feature,
                "properties": {
                    **hull_feature["properties"],
                    "focos_no_kernel": point_count,
                    "hexagonos_com_focos": cell_count,
                    "hexagonos_validos": valid_cell_count,
                    "grupos_validos": group_count,
                    "min_focos_celula": minimum_per_cell,
                },
            })

    output_dir.mkdir(parents=True, exist_ok=True)
    with (output_dir / "areas-prioritarias-multicelulas.geojson").open("x", encoding="utf-8") as target:
        json.dump({"type": "FeatureCollection", "features": retained}, target, ensure_ascii=False)
    with (output_dir / "auditoria-celulas.csv").open("x", encoding="utf-8", newline="") as target:
        writer = csv.DictWriter(target, fieldnames=audit[0].keys(), delimiter=";")
        writer.writeheader()
        writer.writerows(audit)
    description = {
        "experimental": True,
        "start_utc_exclusive": metadata["start_utc_exclusive"],
        "end_utc_inclusive": metadata["end_utc_inclusive"],
        "core_input": str(cores_path),
        "convex_hull_input": str(hulls_path),
        "points_input": str(points_path),
        "grid_crs": "EPSG:5880",
        "hex_side_m": HEX_RADIUS_M,
        "minimum_focos_per_cell": minimum_per_cell,
        "minimum_valid_groups": MIN_VALID_GROUPS,
        "original_areas": len(cores),
        "retained_areas": len(retained),
        "excluded_areas": len(cores) - len(retained),
        "method": "Contar focos por hexagono dentro do kernel original; agrupar celulas validas conectadas por lados, contando cada grupo uma vez; manter areas com pelo menos tres grupos antes de usar o envoltorio convexo.",
        "limitations": [
            "Celulas validas conectadas em cadeia contam como um unico grupo; celulas invalidas nao conectam grupos.",
            "Celulas validas separadas por uma celula invalida podem conter focos proximos e contar como grupos distintos.",
            "Focos sao deteccoes e nao necessariamente incendios distintos; passagens repetidas contribuem para a contagem.",
            "O filtro nao demonstra incendios independentes nem que uma area excluida nao requer atencao.",
            "Os envoltorios nao sao perimetros de incendio e podem se sobrepor.",
            "Resultado exploratorio, nao validado para uso operacional.",
        ],
    }
    with (output_dir / "metadados.json").open("x", encoding="utf-8") as target:
        json.dump(description, target, ensure_ascii=False, indent=2)
    return description


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--points", type=Path, required=True)
    parser.add_argument("--cores", type=Path, required=True)
    parser.add_argument("--hulls", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--min-focos-celula", type=int, default=MIN_FOCOS_PER_CELL)
    args = parser.parse_args()
    report = run(args.points, args.cores, args.hulls, args.output, args.min_focos_celula)
    print(f"Areas mantidas: {report['retained_areas']}; excluidas: {report['excluded_areas']}.")


if __name__ == "__main__":
    main()
