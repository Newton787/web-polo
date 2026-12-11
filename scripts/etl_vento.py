"""Prepare a compact GFS 10 m wind forecast for the POLO map."""

import argparse
import datetime as dt
import json
import math
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

SOURCE = "https://upwell.pfeg.noaa.gov/erddap/griddap/ncep_global.json"
STEP = dt.timedelta(hours=3)
WEST, EAST, SOUTH, NORTH = 265, 335, -60, 20
WIDTH, HEIGHT, FRAME_COUNT = EAST - WEST + 1, NORTH - SOUTH + 1, 9


def parse_time(value):
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(dt.timezone.utc)


def utc_text(value):
    return value.isoformat(timespec="seconds").replace("+00:00", "Z")


def request_url(now):
    start = now.replace(hour=(now.hour // 3) * 3, minute=0, second=0, microsecond=0)
    last = start + (FRAME_COUNT - 1) * STEP
    dimensions = f"[({utc_text(start)}):1:({utc_text(last)})][({SOUTH}):2:({NORTH})][({WEST}):2:({EAST})]"
    query = f"ugrd10m{dimensions},vgrd10m{dimensions}"
    return f"{SOURCE}?{urllib.parse.quote(query, safe='')}", start


def convert(table, start, generated_at):
    names = ["time", "latitude", "longitude", "ugrd10m", "vgrd10m"]
    units = ["UTC", "degrees_north", "degrees_east", "m s-1", "m s-1"]
    rows = table.get("rows")
    if table.get("columnNames") != names or table.get("columnUnits") != units or not isinstance(rows, list) or len(rows) != FRAME_COUNT * WIDTH * HEIGHT:
        raise ValueError("Grade ou unidades da previsão de vento inválidas.")
    frames = [
        {"time": utc_text(start + index * STEP), "u": [None] * (WIDTH * HEIGHT), "v": [None] * (WIDTH * HEIGHT)}
        for index in range(FRAME_COUNT)
    ]
    for row in rows:
        if not isinstance(row, list) or len(row) != 5:
            raise ValueError("Registro de vento inválido.")
        timestamp, lat, lon, u, v = row
        frame_delta = (parse_time(timestamp) - start).total_seconds() / STEP.total_seconds()
        x, y = lon - WEST, NORTH - lat
        if not all(isinstance(value, (int, float)) and math.isfinite(value) and value == int(value)
                   for value in (frame_delta, x, y)):
            raise ValueError("Coordenadas ou horário de vento inválidos.")
        frame_index, x, y = int(frame_delta), int(x), int(y)
        if not (0 <= frame_index < FRAME_COUNT and 0 <= x < WIDTH and 0 <= y < HEIGHT):
            raise ValueError("Coordenadas ou horário de vento fora da grade.")
        index = y * WIDTH + x
        frame = frames[frame_index]
        if frame["u"][index] is not None:
            raise ValueError("Ponto duplicado na grade de vento.")
        if not all(isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) for value in (u, v)):
            raise ValueError("Componentes de vento ausentes ou inválidos.")
        frame["u"][index], frame["v"][index] = round(u, 2), round(v, 2)
    return {
        "version": 2,
        "generated_utc": utc_text(generated_at),
        "grid": {"west": WEST - 360, "east": EAST - 360, "south": SOUTH, "north": NORTH, "step": 1},
        "frames": frames,
    }


def write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    os.replace(temporary, path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--cache", type=Path)
    args = parser.parse_args()
    now = dt.datetime.now(dt.timezone.utc)
    try:
        payload = None
        if args.cache and args.cache.exists():
            with args.cache.open(encoding="utf-8") as file:
                cached = json.load(file)
            age = now - parse_time(cached["generated_utc"])
            if cached.get("version") == 2 and dt.timedelta(0) <= age < dt.timedelta(hours=2):
                payload = cached
        if payload is None:
            url, start = request_url(now)
            request = urllib.request.Request(url, headers={"User-Agent": "POLO-Amazonia/1.0"})
            with urllib.request.urlopen(request, timeout=90) as response:
                table = json.load(response)["table"]
            payload = convert(table, start, now)
            if args.cache:
                write_json(args.cache, payload)
        write_json(args.output, payload)
        print(f"Previsão GFS gerada em {payload['generated_utc']}; {len(payload['frames'])} quadros.")
        return 0
    except (OSError, ValueError, TypeError, KeyError, urllib.error.URLError, json.JSONDecodeError) as error:
        message = f"Previsão de vento indisponível: {error}"
        print(message, file=sys.stderr)
        write_json(args.output, {"version": 2, "generated_utc": utc_text(now), "error": message})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
