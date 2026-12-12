"""Gera areas prioritarias experimentais e series diarias de deteccoes."""

import argparse
import datetime as dt
import json
import math
import re
import statistics
from pathlib import Path

import numpy as np
from pyproj import Transformer
from shapely import geometry, ops
from shapely.strtree import STRtree

from scripts.etl_focos_operacionais import load_areas
from tools.ensaios_areas_prioritarias import PIXEL_M, SENSORS, delineate, kernel_grid
from tools.filtrar_prioritarias_celulas import MIN_FOCOS_PER_CELL, MIN_VALID_GROUPS, occupied_cells

UTC = dt.timezone.utc
DAY = dt.timedelta(days=1)
PROJECT = Transformer.from_crs(4326, 5880, always_xy=True).transform
UNPROJECT = Transformer.from_crs(5880, 4326, always_xy=True).transform
TERRITORY_KINDS = ("estados", "municipios", "ucs", "tis")


def territory_index(layers):
    return {
        kind: (list(frame["area_id"]), list(frame.geometry), STRtree(list(frame.geometry)))
        for kind, frame in layers.items()
    }


def territory_crossings(hull, indexes):
    def intersecting(shape, kind):
        ids, _, tree = indexes[kind]
        return sorted(ids[i] for i in tree.query(shape, predicate="intersects"))

    areas = {kind: intersecting(hull, kind) for kind in TERRITORY_KINDS}
    state_ids, state_shapes, _ = indexes["estados"]
    states = dict(zip(state_ids, state_shapes))
    by_state = {}
    for state_id in areas["estados"]:
        part = hull.intersection(states[state_id])
        by_state[state_id] = {
            kind: intersecting(part, kind) for kind in TERRITORY_KINDS if kind != "estados"
        }
    return areas, by_state


def parse_time(value):
    if not isinstance(value, str) or not re.fullmatch(
        r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)", value
    ):
        raise ValueError("Horario invalido ou nao UTC: %r" % value)
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))


def iso(value):
    return value.isoformat().replace("+00:00", "Z")


def number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def reconcile_historical(data, parent_path):
    """Confere a extracao historica e seu limite inclusivo contra a fonte original."""
    meta = data["metadata"]
    start = parse_time(meta["start_utc_exclusive"])
    old_end = parse_time(meta["end_utc_inclusive"])
    end = old_end + dt.timedelta(microseconds=1)
    if end.time() != dt.time(0, 0) or start != end - 7 * DAY - dt.timedelta(microseconds=1):
        raise ValueError("A extracao historica nao corresponde a sete dias completos.")
    parent = json.loads(parent_path.read_text(encoding="utf-8"))
    if parent.get("type") != "FeatureCollection" or not isinstance(parent.get("features"), list):
        raise ValueError("Fonte completa invalida.")
    parent_meta = parent["metadata"]
    if (parse_time(parent_meta["start_utc_exclusive"]) > start
            or parse_time(parent_meta["end_utc_inclusive"]) < end):
        raise ValueError("A fonte completa nao cobre os limites da extracao.")
    historical = data["features"]
    selected, boundary = [], []
    for feature in parent["features"]:
        when = parse_time(feature["properties"]["acq_datetime_utc"])
        if start < when < end:
            selected.append(feature)
        elif when == end:
            boundary.append(feature)
    def keyed(features):
        result = {f["properties"]["id"]: f for f in features}
        if len(result) != len(features):
            raise ValueError("IDs duplicados na fonte historica.")
        return result
    if keyed(historical) != keyed(selected):
        raise ValueError("A extracao historica difere da fonte completa.")
    keyed(historical + boundary)
    data["features"] = historical + boundary
    meta["end_utc_inclusive"] = iso(end)
    meta["count"] = len(data["features"])
    meta["extraction_note"] = (
        "Extracao historica conferida por ID e conteudo com a fonte completa; "
        f"limite inclusivo {iso(end)} confirmado na fonte completa, "
        f"com {len(boundary)} registros nesse instante."
    )
    return data


def load_points(path, fonte_completa=None):
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("type") != "FeatureCollection" or not isinstance(data.get("features"), list):
        raise ValueError("Focos devem ser uma FeatureCollection.")
    if fonte_completa is not None:
        data = reconcile_historical(data, fonte_completa)
    metadata = data["metadata"]
    source_start = parse_time(metadata["start_utc_exclusive"])
    source_end = parse_time(metadata["end_utc_inclusive"])
    if source_start >= source_end:
        raise ValueError("Intervalo da fonte invalido.")
    end = source_end.replace(hour=0, minute=0, second=0, microsecond=0)
    start = end - 7 * DAY
    if source_start >= start:
        raise ValueError("A fonte nao cobre integralmente os sete dias UTC solicitados.")
    coords, geographic, times, frps = [], [], [], []
    for feature in data["features"]:
        props = feature["properties"]
        geom = feature["geometry"]
        if feature.get("type") != "Feature" or geom.get("type") != "Point":
            raise ValueError("Geometria de foco invalida.")
        xy = geom["coordinates"]
        if (not isinstance(xy, list) or len(xy) != 2 or not all(number(v) for v in xy)
                or not -180 <= xy[0] <= 180 or not -90 <= xy[1] <= 90):
            raise ValueError("Coordenadas de foco invalidas.")
        when = parse_time(props["acq_datetime_utc"])
        if props["satellite"] not in SENSORS or not source_start < when <= source_end:
            raise ValueError("Foco fora dos sensores ou intervalo da fonte.")
        frp = props.get("frp")
        if frp is not None and (not number(frp) or frp < 0):
            raise ValueError("FRP invalido.")
        if start <= when < end:
            x, y = PROJECT(*xy)
            if not math.isfinite(x) or not math.isfinite(y):
                raise ValueError("Coordenadas nao projetaveis.")
            coords.append((x, y))
            geographic.append(xy)
            times.append(when)
            frps.append(frp)
    return np.asarray(coords, dtype=float).reshape((-1, 2)), geographic, times, frps, metadata, start, end


def activity(series):
    previous = sum(day["contagem"] for day in series[1:4])
    current = sum(day["contagem"] for day in series[4:7])
    if previous == 0:
        kind, pct = ("nova_atividade", None) if current else ("estavel", 0.0)
    else:
        delta = current - previous
        kind = "aumentando" if 5 * delta > previous else "reduzindo" if 5 * delta < -previous else "estavel"
        pct = 100.0 * delta / previous
    return {"classificacao": kind, "tres_dias_anteriores": previous,
            "ultimos_tres_dias": current, "variacao_percentual": pct}


def daily_series(indices, times, frps, start):
    days = [[] for _ in range(7)]
    for i in indices:
        days[(times[i] - start).days].append(i)
    result = []
    for day, indices in enumerate(days):
        values = [frps[i] for i in indices if frps[i] is not None]
        result.append({"data_utc": (start + day * DAY).date().isoformat(),
                       "contagem": len(indices), "frp_disponiveis": len(values),
                       "frp_soma": sum(values) if values else None,
                       "frp_mediana": statistics.median(values) if values else None})
    return result


def precalculated(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("type") != "FeatureCollection" or not isinstance(data.get("features"), list):
        raise ValueError("Areas precalculadas devem ser uma FeatureCollection.")
    for feature in data["features"]:
        shape = geometry.shape(feature["geometry"])
        if (feature.get("type") != "Feature" or not isinstance(feature.get("properties"), dict)
                or shape.geom_type not in ("Polygon", "MultiPolygon") or shape.is_empty or not shape.is_valid
                or not all(math.isfinite(x) for x in shape.bounds)
                or shape.bounds[0] < -180 or shape.bounds[2] > 180
                or shape.bounds[1] < -90 or shape.bounds[3] > 90):
            raise ValueError("Area precalculada invalida.")
        yield feature


def calculated(coordinates, tree):
    if not len(coordinates):
        return
    raster, transform = kernel_grid(coordinates, 22_000, PIXEL_M)
    for number_, (core, count) in enumerate(delineate(raster, transform, coordinates, 30), 1):
        if count < 26:
            continue
        point_count, cells, valid_cells, groups = occupied_cells(core, tree, coordinates, MIN_FOCOS_PER_CELL)
        if groups < MIN_VALID_GROUPS:
            continue
        hull = core.convex_hull
        yield {"type": "Feature", "geometry": geometry.mapping(ops.transform(UNPROJECT, hull)),
               "properties": {"id_ensaio": number_, "raio_m": 22000, "limiar": 30,
                              "min_focos": 26, "nfocos": count,
                              "area_ha_epsg5880": round(core.area / 10000, 2),
                              "area_envoltorio_ha_epsg5880": round(hull.area / 10000, 2),
                              "ampliacao_area": round(hull.area / core.area, 3),
                              "focos_no_kernel": point_count, "hexagonos_com_focos": cells,
                              "hexagonos_validos": valid_cells, "grupos_validos": groups,
                              "min_focos_celula": MIN_FOCOS_PER_CELL}}


def run(points, output, territory, areas_precalculadas=None, fonte_completa=None, points_output=None):
    coordinates, geographic, times, frps, source, start, end = load_points(points, fonte_completa)
    _, territory_layers, _ = load_areas(territory)
    indexes = territory_index(territory_layers)
    tree = STRtree([geometry.Point(x, y) for x, y in coordinates])
    features = list(precalculated(areas_precalculadas) if areas_precalculadas else calculated(coordinates, tree))
    area_points = {}
    for feature in features:
        area_id = str(feature["properties"]["id_ensaio"])
        if area_id in area_points:
            raise ValueError("ID de area duplicado.")
        hull = ops.transform(PROJECT, geometry.shape(feature["geometry"]))
        if hull.is_empty or not hull.is_valid or not all(math.isfinite(x) for x in hull.bounds):
            raise ValueError("Area nao projetavel.")
        areas, by_state = territory_crossings(hull, indexes)
        feature["properties"]["areas"] = areas
        feature["properties"]["areas_por_estado"] = by_state
        feature["properties"]["area_envoltorio_ha_epsg5880"] = round(hull.area / 10000, 2)
        representative = ops.transform(UNPROJECT, hull.representative_point())
        feature["properties"]["centro_aproximado"] = {
            "lon": representative.x, "lat": representative.y, "metodo": "ponto_interno"
        }
        indices = tree.query(hull, predicate="covers")
        latest = max((times[i] for i in indices), default=None)
        area_points[area_id] = {
            "mais_recente_utc": iso(latest) if latest is not None else None,
            "pontos": [[*geographic[i], 1 + (latest - times[i]) // DAY] for i in indices],
        }
        series = daily_series(indices, times, frps, start)
        feature["properties"]["serie_diaria"] = series
        feature["properties"]["atividade_observada"] = activity(series)
    result = {"type": "FeatureCollection", "metadata": {
        "gerado_em_utc": iso(dt.datetime.now(UTC)),
        "inicio_utc_inclusivo": iso(start), "fim_utc_exclusivo": iso(end),
        "fonte_inicio_utc_exclusivo": source["start_utc_exclusive"],
        "fonte_fim_utc_inclusivo": source["end_utc_inclusive"],
        "fonte": source.get("source"), "fonte_provisoria": source.get("provisional"),
        "fonte_nota_cobertura": source.get("coverage_note"),
        "fonte_nota_extracao": source.get("extraction_note"),
        "sensores": sorted(SENSORS), "total_focos_periodo": len(coordinates),
        "total_areas": len(features),
        "criterio_serie": "Focos cobertos pelo envoltorio convexo, inclusive na borda; areas podem se sobrepor e contar o mesmo foco.",
        "criterio_atividade": "Contagens dos ultimos tres dias versus os tres anteriores; primeiro dia nao entra na comparacao.",
        "criterio_territorial": "Intersecao do envoltorio com limites operacionais, inclusive bordas; a mesma area pode ocorrer em varios territorios.",
        "metodo_areas": "Kernel quartico 850 m, raio 22000 m, limiar 30, minimo 26; >=3 grupos de hexagonos por lados com >=10 focos por celula no kernel original; geometria exibida e o envoltorio convexo.",
        "areas_precalculadas": areas_precalculadas is not None,
        "avisos": [
            "Cobertura das deteccoes nao garantida; dados provisorios sujeitos a atrasos, revisoes e lacunas.",
            "Dados podem estar antigos: verifique o fim da fonte e o periodo analisado.",
            "Zero deteccoes nao demonstra ausencia de fogo. Deteccoes nao sao incendios independentes.",
            "Atividade observada classifica contagens, nao o fogo em si.",
            "Envoltorios podem se sobrepor, incluir areas sem deteccoes e nao sao perimetros de incendio.",
            "Metodo experimental nao validado para despacho; areas em EPSG:5880 sao aproximadas.",
        ]}, "features": features}
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    if points_output is not None:
        points_output.parent.mkdir(parents=True, exist_ok=True)
        metadata = {key: result["metadata"][key] for key in
                    ("gerado_em_utc", "inicio_utc_inclusivo", "fim_utc_exclusivo")}
        points_output.write_text(json.dumps({"metadata": metadata, "areas": area_points},
                                            ensure_ascii=False, allow_nan=False, separators=(",", ":")),
                                 encoding="utf-8")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--points", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--territory", required=True, type=Path)
    parser.add_argument("--areas-precalculadas", type=Path)
    parser.add_argument("--fonte-completa", type=Path, help="Fonte original para conferir extracao historica")
    parser.add_argument("--points-output", type=Path, help="Focos por area para exibicao no mapa")
    args = parser.parse_args()
    result = run(args.points, args.output, args.territory, args.areas_precalculadas, args.fonte_completa, args.points_output)
    print(f"{len(result['features'])} areas geradas em {args.output}")


if __name__ == "__main__":
    main()
