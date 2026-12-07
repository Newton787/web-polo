"""Prepare analytical and web territorial layers for the nine-state study area."""

import argparse
import json
import logging
from pathlib import Path
import tempfile

import geopandas as gpd
import numpy as np
import shapely

if __package__:
    from .etl_fishnet_anomalia import LEGAL_AMAZON_STATES, OUTPUT_CRS, TARGET_CRS, state_abbreviation
else:
    from etl_fishnet_anomalia import LEGAL_AMAZON_STATES, OUTPUT_CRS, TARGET_CRS, state_abbreviation


LAYERS = {
    "estados": ("estados.geojson", ("code_state", "name_state", "abbrev_state")),
    "municipios": ("municipios.geojson", ("code_muni", "name_muni", "code_state", "abbrev_state")),
    "unidades_conservacao": ("ucs.geojson", ("uc_id", "cd_cnuc", "nome_uc", "esfera", "categoria")),
    "terras_indigenas": ("tis.geojson", ("code_indigenous_land", "name_indigenous_land", "fase_ti")),
}
WEB_LIMIT_BYTES = 4_000_000
MAX_AREA_CHANGE = 0.01
MAX_SYMMETRIC_DIFFERENCE = 0.05


def read_source(path, layer, fields):
    if not path.is_file():
        raise FileNotFoundError(f"Fonte não encontrada: {path}")
    available = gpd.list_layers(path)["name"].tolist()
    if layer not in available:
        raise ValueError(f"Camada {layer!r} não encontrada em {path}; disponíveis: {available}.")
    frame = gpd.read_file(path, layer=layer)
    if frame.empty or frame.crs is None:
        raise ValueError(f"Camada {layer} vazia ou sem CRS.")
    missing = set(fields) - set(frame.columns)
    if missing:
        raise ValueError(f"Camada {layer} sem campos obrigatórios: {sorted(missing)}.")
    bad = frame.geometry.isna() | frame.geometry.is_empty | ~frame.geometry.is_valid
    bad |= ~frame.geometry.geom_type.isin(["Polygon", "MultiPolygon"])
    if bad.any():
        raise ValueError(f"Camada {layer} contém {int(bad.sum())} geometrias ausentes, inválidas ou não poligonais.")
    return frame.to_crs(TARGET_CRS)


def polygonal(geometry):
    if geometry.is_empty:
        return None
    if geometry.geom_type in ("Polygon", "MultiPolygon"):
        return geometry
    if geometry.geom_type == "GeometryCollection":
        parts = [polygonal(part) for part in geometry.geoms]
        parts = [part for part in parts if part is not None]
        return shapely.union_all(parts) if parts else None
    return None


def clip_layer(frame, boundary):
    clipped = frame.copy()
    clipped.geometry = clipped.geometry.intersection(boundary).map(polygonal)
    clipped = clipped.loc[clipped.geometry.notna() & ~clipped.geometry.is_empty].copy()
    if clipped.empty:
        raise ValueError("O recorte territorial não contém feições poligonais.")
    if not clipped.geometry.is_valid.all():
        raise ValueError("O recorte produziu geometrias inválidas.")
    return clipped


def prepare_layers(input_dir, input_gpkg=None):
    source_paths = {
        layer: Path(input_gpkg) if input_gpkg else Path(input_dir) / f"{layer}.gpkg"
        for layer in LAYERS
    }
    layers = {
        name: read_source(source_paths[name], name, fields)
        for name, (_, fields) in LAYERS.items()
    }
    states = layers["estados"]
    abbreviations = states["abbrev_state"].map(state_abbreviation)
    found = set(abbreviations.dropna()) & LEGAL_AMAZON_STATES
    if found != LEGAL_AMAZON_STATES:
        raise ValueError(f"Faltam UFs da Amazônia Legal: {sorted(LEGAL_AMAZON_STATES - found)}.")
    states = states.loc[abbreviations.isin(LEGAL_AMAZON_STATES)].copy()
    if abbreviations.loc[states.index].duplicated().any():
        raise ValueError("A camada de estados contém UFs duplicadas.")
    layers["estados"] = states
    invalid_spheres = set(layers["unidades_conservacao"]["esfera"].dropna()) - {
        "Federal", "Estadual", "Municipal"
    }
    if invalid_spheres or layers["unidades_conservacao"]["esfera"].isna().any():
        raise ValueError(f"Esferas de UC ausentes ou desconhecidas: {sorted(invalid_spheres)}.")
    boundary = shapely.union_all(states.geometry.to_numpy())
    if boundary.is_empty or not boundary.is_valid:
        raise ValueError("Não foi possível dissolver um limite territorial válido.")
    for name in ("municipios", "unidades_conservacao", "terras_indigenas"):
        layers[name] = clip_layer(layers[name], boundary)
    return layers, boundary


def web_layer(frame, fields, tolerance):
    web = frame.loc[:, list(fields) + [frame.geometry.name]].copy()
    original_area = web.geometry.area.to_numpy()
    if (original_area <= 0).any():
        raise ValueError("Há feições com área nula na camada territorial.")
    simplified = web.geometry.simplify(tolerance, preserve_topology=True)
    if simplified.is_empty.any() or not simplified.is_valid.all():
        raise ValueError("A simplificação produziu geometria vazia ou inválida.")
    simplified_area = simplified.area.to_numpy()
    area_change = np.abs(simplified_area - original_area) / original_area
    difference = shapely.area(shapely.symmetric_difference(web.geometry.array, simplified.array)) / original_area
    keep_original = (area_change > MAX_AREA_CHANGE) | (difference > MAX_SYMMETRIC_DIFFERENCE)
    simplified.loc[keep_original] = web.geometry.loc[keep_original]
    simplified_area = simplified.area.to_numpy()
    relative_error = np.abs(simplified_area - original_area) / original_area
    difference = shapely.area(shapely.symmetric_difference(web.geometry.array, simplified.array)) / original_area
    web.geometry = simplified
    return web.to_crs(OUTPUT_CRS), {
        "features": len(web),
        "area_relative_error_p95": float(np.percentile(relative_error, 95)),
        "area_relative_error_max": float(np.max(relative_error)),
        "area_relative_error_sum": float(abs(simplified_area.sum() - original_area.sum()) / original_area.sum()),
        "symmetric_difference_p95": float(np.percentile(difference, 95)),
        "symmetric_difference_max": float(np.max(difference)),
        "features_kept_original": int(keep_original.sum()),
    }


def prepare(input_dir, input_gpkg, analysis_path, web_dir, tolerance):
    if not np.isfinite(tolerance) or tolerance < 0:
        raise ValueError("A tolerância de simplificação precisa ser finita e não negativa.")
    sources = [Path(input_gpkg)] if input_gpkg else [Path(input_dir) / f"{name}.gpkg" for name in LAYERS]
    outputs = [analysis_path, *(web_dir / filename for filename, _ in LAYERS.values()), web_dir / "metadata.json"]
    if any(output.resolve() == source.resolve() for output in outputs for source in sources):
        raise ValueError("Uma saída não pode sobrescrever uma fonte territorial.")
    layers, boundary = prepare_layers(input_dir, input_gpkg)
    analysis_path.parent.mkdir(parents=True, exist_ok=True)
    web_dir.mkdir(parents=True, exist_ok=True)
    metadata = {
        "working_crs": TARGET_CRS,
        "web_crs": OUTPUT_CRS,
        "web_simplification_tolerance_m": tolerance,
        "max_relative_area_change_before_fallback": MAX_AREA_CHANGE,
        "max_relative_symmetric_difference_before_fallback": MAX_SYMMETRIC_DIFFERENCE,
        "web_use": "visualização; análises devem usar o GeoPackage recortado sem simplificação",
        "area_warning": "EPSG:5880 não é equivalente; áreas comparadas indicam apenas efeito aproximado da simplificação.",
        "layers": {},
    }
    with tempfile.TemporaryDirectory(dir=analysis_path.parent) as temp:
        temporary = Path(temp)
        gpkg = temporary / "territorios.gpkg"
        boundary_frame = gpd.GeoDataFrame({"nome": ["Amazônia Legal: nove estados integrais"]}, geometry=[boundary], crs=TARGET_CRS)
        boundary_frame.to_file(gpkg, layer="limite", driver="GPKG")
        for name, frame in layers.items():
            frame.to_file(gpkg, layer=name, driver="GPKG")
            filename, fields = LAYERS[name]
            web, stats = web_layer(frame, fields, tolerance)
            path = temporary / filename
            web.to_file(path, driver="GeoJSON", COORDINATE_PRECISION=6)
            check = gpd.read_file(path)
            if len(check) != len(web) or check.geometry.isna().any() or check.geometry.is_empty.any() or not check.geometry.is_valid.all():
                raise ValueError(f"A serialização de {name} produziu geometrias ausentes ou inválidas.")
            stats["bytes"] = path.stat().st_size
            metadata["layers"][name] = stats
        metadata["web_geojson_bytes"] = sum(x["bytes"] for x in metadata["layers"].values())
        metadata["target_4mb_met"] = metadata["web_geojson_bytes"] < WEB_LIMIT_BYTES
        (temporary / "metadata.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        gpkg.replace(analysis_path)
        for filename, _ in LAYERS.values():
            (temporary / filename).replace(web_dir / filename)
        (temporary / "metadata.json").replace(web_dir / "metadata.json")
    if not metadata["target_4mb_met"]:
        logging.warning("Camadas web somam %s bytes, acima da meta de 4 MB.", metadata["web_geojson_bytes"])
    return metadata


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--input-dir", type=Path, default=Path("data/raw"))
    source.add_argument("--input-gpkg", type=Path)
    parser.add_argument("--analysis-output", type=Path, default=Path("data/cache/territorios_recortados.gpkg"))
    parser.add_argument("--web-dir", type=Path, default=Path("data/base"))
    parser.add_argument("--simplify-m", type=float, default=100.0)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    metadata = prepare(args.input_dir, args.input_gpkg, args.analysis_output, args.web_dir, args.simplify_m)
    logging.info("Camadas web: %s bytes; meta de 4 MB: %s", metadata["web_geojson_bytes"], metadata["target_4mb_met"])
    logging.info("Camadas analíticas: %s", args.analysis_output)


if __name__ == "__main__":
    main()
