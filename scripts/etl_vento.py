"""Prepare GFS wind forecasts at 10 m and 850 hPa for the POLO map."""

import argparse
import concurrent.futures
import datetime as dt
import json
import math
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
from rasterio.io import MemoryFile

SOURCE = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
STEP = dt.timedelta(hours=3)
WEST, EAST, SOUTH, NORTH = -95, -25, -60, 20
WIDTH, HEIGHT, FRAME_COUNT = EAST - WEST + 1, NORTH - SOUTH + 1, 9
LEVELS = {"10m": ("10 m above ground", "10-HTGL"), "850hpa": ("850 mb", "85000-ISBL")}
GRID = {"west": WEST, "east": EAST, "south": SOUTH, "north": NORTH, "step": 1}


def parse_time(value):
    parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.utcoffset() is None:
        raise ValueError("Horário GFS sem fuso.")
    return parsed.astimezone(dt.timezone.utc)


def utc_text(value):
    return value.isoformat(timespec="seconds").replace("+00:00", "Z")


def write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    os.replace(temporary, path)


def forecast_url(run, hour):
    return (f"{SOURCE}/gfs.{run:%Y%m%d}/{run:%H}/atmos/"
            f"gfs.t{run:%H}z.pgrb2.0p25.f{hour:03d}")


def request(url, headers=None):
    request_headers = {"User-Agent": "POLO-Amazonia/1.0"}
    request_headers.update(headers or {})
    with urllib.request.urlopen(urllib.request.Request(url, headers=request_headers), timeout=90) as response:
        return response.status, response.read()


def index_ranges(content):
    rows = [line.split(":") for line in content.decode("ascii").splitlines()]
    if len(rows) < 2 or any(len(row) < 5 for row in rows):
        raise ValueError("Índice GFS inválido.")
    offsets = [int(row[1]) for row in rows]
    if any(current <= previous for previous, current in zip(offsets, offsets[1:])):
        raise ValueError("Offsets do índice GFS inválidos.")
    wanted = {(component, level) for level, _ in LEVELS.values() for component in ("UGRD", "VGRD")}
    found = {}
    for index, row in enumerate(rows[:-1]):
        if len(row) < 5 or (row[3], row[4]) not in wanted:
            continue
        key = (row[3], row[4])
        if key in found:
            raise ValueError(f"Campo GFS duplicado: {key}.")
        start, end = int(row[1]), int(rows[index + 1][1]) - 1
        if start < 0 or end < start:
            raise ValueError("Índice de bytes GFS inválido.")
        found[key] = (start, end)
    if set(found) != wanted:
        raise ValueError("Campos de vento GFS incompletos.")
    return found


def available_run(now, start):
    run = now.replace(hour=(now.hour // 6) * 6, minute=0, second=0, microsecond=0)
    for _ in range(8):
        first = int((start - run) / dt.timedelta(hours=1))
        last = first + (FRAME_COUNT - 1) * 3
        if first >= 0:
            try:
                status, content = request(forecast_url(run, last) + ".idx")
                if status != 200:
                    raise ValueError(f"Índice GFS retornou HTTP {status}.")
                index_ranges(content)
                return run
            except urllib.error.HTTPError as error:
                if error.code != 404:
                    raise
        run -= dt.timedelta(hours=6)
    raise ValueError("Nenhum ciclo GFS completo disponível nas últimas 48 horas.")


def decode_field(data, component, short_name, run, valid):
    with MemoryFile(data) as memory, memory.open() as dataset:
        tags = dataset.tags(1)
        if (dataset.driver != "GRIB" or dataset.shape != (721, 1440) or
                not np.allclose(tuple(dataset.transform)[:6], (0.25, 0, -180.125, 0, -0.25, 90.125)) or
                tags.get("GRIB_ELEMENT") != component or tags.get("GRIB_SHORT_NAME") != short_name or
                tags.get("GRIB_UNIT") != "[m/s]" or
                int(tags["GRIB_REF_TIME"]) != int(run.timestamp()) or
                int(tags["GRIB_VALID_TIME"]) != int(valid.timestamp())):
            raise ValueError("Metadados ou grade do campo GFS inválidos.")
        values = dataset.read(1, masked=True)[280:601:4, 340:621:4]
        if values.shape != (HEIGHT, WIDTH) or np.ma.getmaskarray(values).any() or not np.isfinite(values).all():
            raise ValueError("Campo GFS incompleto ou inválido.")
        return np.round(values, 2).ravel().tolist()


def fetch_frame(run, valid):
    hour = int((valid - run) / dt.timedelta(hours=1))
    url = forecast_url(run, hour)
    status, content = request(url + ".idx")
    if status != 200:
        raise ValueError(f"Índice GFS retornou HTTP {status}.")
    ranges = index_ranges(content)
    fields = {}
    for level, (description, short_name) in LEVELS.items():
        fields[level] = {"time": utc_text(valid)}
        for component, key in (("UGRD", "u"), ("VGRD", "v")):
            start, end = ranges[(component, description)]
            status, data = request(url, {"Range": f"bytes={start}-{end}"})
            if status != 206 or len(data) != end - start + 1:
                raise ValueError("Download parcial GFS incompleto.")
            fields[level][key] = decode_field(data, component, short_name, run, valid)
    return fields


def valid_cache(payload, level, now):
    try:
        frames = payload["frames"]
        run = parse_time(payload["run_utc"])
        first = parse_time(frames[0]["time"])
        return (payload["version"] == 3 and payload["level"] == level and payload["grid"] == GRID and
                len(frames) == FRAME_COUNT and run <= first and run.hour % 6 == 0 and
                run.minute == run.second == run.microsecond == 0 and
                (first - run) % STEP == dt.timedelta(0) and
                parse_time(payload["generated_utc"]) <= now and
                first <= now < parse_time(frames[-1]["time"]) and
                all(parse_time(frame["time"]) == first + index * STEP and
                    all(isinstance(frame[key], list) and len(frame[key]) == WIDTH * HEIGHT and
                        all(isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
                            for value in frame[key]) for key in ("u", "v"))
                    for index, frame in enumerate(frames)))
    except (IndexError, KeyError, TypeError, ValueError, OverflowError):
        return False


def read_cache(path, level, now):
    if not path or not path.exists():
        return None
    try:
        with path.open(encoding="utf-8") as file:
            payload = json.load(file)
        if valid_cache(payload, level, now):
            return payload
        print(f"Cache de vento {level} expirado ou inválido: {path}", file=sys.stderr)
    except (OSError, ValueError, TypeError) as error:
        print(f"Não foi possível ler cache de vento {level}: {error}", file=sys.stderr)
    return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--output-850", type=Path)
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--cache-850", type=Path)
    args = parser.parse_args()
    outputs = {"10m": args.output, "850hpa": args.output_850 or args.output.with_name("vento_850.json")}
    caches = {"10m": args.cache, "850hpa": args.cache_850}
    now = dt.datetime.now(dt.timezone.utc)
    start = now.replace(hour=(now.hour // 3) * 3, minute=0, second=0, microsecond=0)
    cached = {}
    try:
        for level in LEVELS:
            paths = [path for path in (caches[level], outputs[level]) if path]
            candidates = [payload for payload in (read_cache(path, level, now) for path in dict.fromkeys(paths)) if payload]
            cached[level] = max(candidates, key=lambda payload: (
                parse_time(payload["run_utc"]), parse_time(payload["frames"][0]["time"]),
                parse_time(payload["generated_utc"])), default=None)
        run = available_run(now, start)
        cache_run = (parse_time(cached["10m"]["run_utc"])
                     if all(cached.values()) and cached["10m"]["run_utc"] == cached["850hpa"]["run_utc"] else None)
        if cache_run and (cache_run > run or
                          (cache_run == run and all(parse_time(cached[level]["frames"][0]["time"]) == start
                                                    for level in LEVELS))):
            payloads = cached
        else:
            with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
                frames = list(executor.map(lambda index: fetch_frame(run, start + index * STEP), range(FRAME_COUNT)))
            payloads = {
                level: {"version": 3, "level": level, "run_utc": utc_text(run), "generated_utc": utc_text(now),
                        "grid": GRID, "frames": [frame[level] for frame in frames]}
                for level in LEVELS
            }
        for level in LEVELS:
            if cache_run and cache_run > run:
                payloads[level]["warning"] = "A fonte retornou um ciclo mais antigo; exibindo o último ciclo válido em cache."
            else:
                payloads[level].pop("warning", None)
            if caches[level]:
                write_json(caches[level], payloads[level])
            write_json(outputs[level], payloads[level])
        print(f"Previsão GFS {payloads['10m']['run_utc']}; {FRAME_COUNT} quadros para cada nível.")
        return 0
    except (OSError, ValueError, TypeError, KeyError, urllib.error.URLError, json.JSONDecodeError) as error:
        message = f"Previsão de vento indisponível: {error}"
        print(message, file=sys.stderr)
        for level in LEVELS:
            payload = cached.get(level)
            if payload:
                payload["warning"] = f"Falha ao consultar o GFS; exibindo o último ciclo disponível. {error}"
                write_json(outputs[level], payload)
            else:
                write_json(outputs[level], {"version": 3, "generated_utc": utc_text(now), "error": message})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
