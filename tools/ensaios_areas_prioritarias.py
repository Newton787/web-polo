"""Ensaios exploratorios de concentracao de focos; nao usar como despacho."""

import argparse
import csv
import datetime as dt
import json
import math
from pathlib import Path

import numpy as np
from pyproj import Transformer
from rasterio.features import shapes
from rasterio.transform import from_origin
from shapely import geometry, ops
from shapely.strtree import STRtree

RADII_M = (10_000, 22_000, 40_000)
THRESHOLDS = (5, 15, 30)
MINIMUM_COUNTS = (5, 26)
PIXEL_M = 850
SENSORS = {"NOAA-20", "NOAA-21"}


def parse_time(value):
    timestamp = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if timestamp.utcoffset() != dt.timedelta(0):
        raise ValueError("Os horarios dos focos devem estar em UTC.")
    return timestamp


def load_points(path):
    with path.open(encoding="utf-8") as source:
        data = json.load(source)
    if data["type"] != "FeatureCollection":
        raise ValueError("A entrada deve ser uma FeatureCollection.")
    metadata = data["metadata"]
    start = parse_time(metadata["start_utc_exclusive"])
    end = parse_time(metadata["end_utc_inclusive"])
    if end - start != dt.timedelta(days=7):
        raise ValueError("A entrada deve cobrir exatamente sete dias.")
    project = Transformer.from_crs(4326, 5880, always_xy=True)
    coordinates = []
    for feature in data["features"]:
        properties = feature["properties"]
        point = feature["geometry"]
        if (properties["satellite"] not in SENSORS or point["type"] != "Point" or
                not start < parse_time(properties["acq_datetime_utc"]) <= end):
            raise ValueError("Foco fora dos sensores ou da janela esperada.")
        lon, lat = point["coordinates"]
        if not (math.isfinite(lon) and math.isfinite(lat) and -180 <= lon <= 180 and -90 <= lat <= 90):
            raise ValueError("Coordenadas invalidas.")
        coordinates.append(project.transform(lon, lat))
    if not coordinates:
        raise ValueError("Nao ha focos na entrada para comparar parametros.")
    return np.asarray(coordinates), metadata


def kernel_grid(coordinates, radius, pixel_size):
    """Kernel quartico sem pesos adicionais, com focos aproximados ao centro do pixel."""
    reach = math.ceil(radius / pixel_size)
    offsets = np.arange(-reach, reach + 1, dtype=np.float64) * pixel_size
    squared_distance = offsets[:, None] ** 2 + offsets[None, :] ** 2
    weights = np.maximum(0, 1 - squared_distance / radius**2) ** 2
    weights = weights.astype(np.float32)
    west = math.floor(coordinates[:, 0].min() / pixel_size) * pixel_size - (reach + 1) * pixel_size
    north = math.ceil(coordinates[:, 1].max() / pixel_size) * pixel_size + (reach + 1) * pixel_size
    cols = np.floor((coordinates[:, 0] - west) / pixel_size).astype(np.int64)
    rows = np.floor((north - coordinates[:, 1]) / pixel_size).astype(np.int64)
    height = int(rows.max() + reach + 2)
    width = int(cols.max() + reach + 2)
    raster = np.zeros((height, width), dtype=np.float32)
    cells, counts = np.unique(np.column_stack((rows, cols)), axis=0, return_counts=True)
    for (row, col), count in zip(cells, counts):
        raster[row - reach:row + reach + 1, col - reach:col + reach + 1] += weights * count
    return raster, from_origin(west, north, pixel_size, pixel_size)


def delineate(raster, transform, coordinates, threshold):
    mask = raster >= threshold
    points = [geometry.Point(x, y) for x, y in coordinates]
    tree = STRtree(points)
    results = []
    assigned = set()
    for shape, value in shapes(mask.astype(np.uint8), mask=mask, transform=transform):
        if value != 1:
            continue
        polygon = geometry.shape(shape)
        matched = set(tree.query(polygon, predicate="covers")) - assigned
        assigned.update(matched)
        count = len(matched)
        results.append((polygon, count))
    return results


def run(input_path, output_dir):
    coordinates, metadata = load_points(input_path)
    output_dir.mkdir(parents=True, exist_ok=True)
    unproject = Transformer.from_crs(5880, 4326, always_xy=True)
    rows = []
    for radius in RADII_M:
        raster, transform = kernel_grid(coordinates, radius, PIXEL_M)
        for threshold in THRESHOLDS:
            polygons = delineate(raster, transform, coordinates, threshold)
            for minimum in MINIMUM_COUNTS:
                selected = [(polygon, count) for polygon, count in polygons if count >= minimum]
                filename = f"raio-{radius // 1000}km_limiar-{threshold}_min-{minimum}.geojson"
                features = []
                for polygon, count in selected:
                    features.append({
                        "type": "Feature",
                        "geometry": geometry.mapping(ops.transform(unproject.transform, polygon)),
                        "properties": {
                            "raio_m": radius, "limiar": threshold, "min_focos": minimum,
                            "nfocos": count, "area_ha_epsg5880": round(polygon.area / 10_000, 2),
                        },
                    })
                with (output_dir / filename).open("x", encoding="utf-8") as target:
                    json.dump({"type": "FeatureCollection", "features": features}, target, ensure_ascii=False)
                rows.append({
                    "raio_km": radius // 1000, "limiar": threshold, "min_focos": minimum,
                    "poligonos": len(selected), "focos_nas_areas": sum(count for _, count in selected),
                    "percentual_focos": round(100 * sum(count for _, count in selected) / len(coordinates), 2),
                    "area_total_ha_epsg5880": round(sum(polygon.area for polygon, _ in selected) / 10_000, 2),
                    "arquivo": filename,
                })
        del raster
    with (output_dir / "comparacao.csv").open("x", encoding="utf-8", newline="") as target:
        writer = csv.DictWriter(target, fieldnames=rows[0].keys(), delimiter=";")
        writer.writeheader()
        writer.writerows(rows)
    description = {
        "experimental": True,
        "input": str(input_path),
        "start_utc_exclusive": metadata["start_utc_exclusive"],
        "end_utc_inclusive": metadata["end_utc_inclusive"],
        "source": metadata.get("source"),
        "provisional": metadata.get("provisional"),
        "focos": len(coordinates),
        "sensors": sorted(SENSORS),
        "analysis_crs": "EPSG:5880",
        "output_crs": "EPSG:4326",
        "pixel_size_m": PIXEL_M,
        "method": "Kernel quartico bruto, peso igual por foco e foco aproximado ao centro do pixel; limiares fixos e poligonos das celulas acima do limiar.",
        "limitations": [
            "Exploratorio, nao validado e nao indicado para despacho ou como perimetro de incendio.",
            "Nao reproduz isolinhas, limiar dinamico nem os detalhes de rasterizacao do plugin QGIS.",
            "Limiar de 30 e minimo de 26 focos sao referencias exploratorias do plugin, nao calibracao validada.",
            "Os mesmos focos definem as areas e a cobertura; essa cobertura nao mede desempenho preditivo.",
            "Dados provisórios, sujeitos a atraso, revisao, lacunas e possiveis duplicacoes.",
            "Areas em EPSG:5880 nao sao equivalentes; validar contra referencia geodesica antes de uso preciso.",
            "Os poligonos nao foram recortados nos limites estaduais.",
        ],
    }
    with (output_dir / "metadados.json").open("x", encoding="utf-8") as target:
        json.dump(description, target, ensure_ascii=False, indent=2)
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="GeoJSON operacional de sete dias")
    parser.add_argument("--output", type=Path, required=True, help="Diretorio novo para resultados experimentais")
    args = parser.parse_args()
    rows = run(args.input, args.output)
    print(f"{len(rows)} configuracoes geradas em {args.output}")


if __name__ == "__main__":
    main()
