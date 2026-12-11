"""Read GOES-19 fire detections and keep a rolling, incremental scan cache."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import hashlib
import logging
import socket
import sqlite3
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import urlopen
import xml.etree.ElementTree as ET

import numpy as np
import pandas as pd
from netCDF4 import Dataset
from pyproj import CRS, Transformer
import shapely

BUCKET = "https://noaa-goes19.s3.amazonaws.com"
MASK_CODES = (10, 11, 30, 31)
HISTORY_HOURS = 144
NS = {"s3": "http://s3.amazonaws.com/doc/2006-03-01/"}


def request(url):
    for attempt in range(3):
        try:
            with urlopen(url, timeout=90) as response:
                return response.read()
        except (HTTPError, URLError, socket.timeout) as error:
            if attempt == 2 or isinstance(error, HTTPError) and error.code not in (429, 500, 502, 503, 504):
                raise
            logging.warning("Falha temporária ao consultar NOAA (%s); nova tentativa.", error)
            time.sleep(2 ** attempt)


def scan_time(key):
    name = key.rsplit("/", 1)[-1]
    stamp = name.split("_s", 1)[1].split("_", 1)[0]
    return datetime.strptime(stamp[:11], "%Y%j%H%M").replace(tzinfo=timezone.utc)


def list_hour(hour, fetch=request):
    prefix = f"ABI-L2-FDCF/{hour:%Y}/{hour:%j}/{hour:%H}/"
    continuation = None
    files = []
    while True:
        params = {"list-type": "2", "prefix": prefix}
        if continuation:
            params["continuation-token"] = continuation
        root = ET.fromstring(fetch(f"{BUCKET}/?{urlencode(params)}"))
        files.extend(node.text for node in root.findall("s3:Contents/s3:Key", NS))
        continuation = root.findtext("s3:NextContinuationToken", namespaces=NS)
        if root.findtext("s3:IsTruncated", namespaces=NS) == "true" and not continuation:
            raise ValueError(f"Paginação incompleta da NOAA: {prefix}")
        if not continuation:
            return files


def legal_boundary(layers):
    states = layers["estados"].to_crs("EPSG:4326")
    return shapely.union_all(states.geometry)


def decode_scan(content, key, boundary):
    with Dataset("scan.nc", memory=content) as dataset:
        projection = dataset.variables["goes_imager_projection"]
        height = float(projection.perspective_point_height)
        crs = CRS.from_proj4(
            f"+proj=geos +h={height} +lon_0={projection.longitude_of_projection_origin} "
            f"+a={projection.semi_major_axis} +b={projection.semi_minor_axis} "
            f"+sweep={projection.sweep_angle_axis} +units=m +no_defs"
        )
        forward = Transformer.from_crs("EPSG:4326", crs, always_xy=True)
        inverse = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
        west, south, east, north = forward.transform_bounds(*boundary.bounds, densify_pts=101)
        x = np.asarray(dataset.variables["x"][:], dtype=float) * height
        y = np.asarray(dataset.variables["y"][:], dtype=float) * height
        margin = max(abs(x[1] - x[0]), abs(y[1] - y[0])) * 2
        columns = np.flatnonzero((x >= west - margin) & (x <= east + margin))
        rows = np.flatnonzero((y >= south - margin) & (y <= north + margin))
        if not len(columns) or not len(rows):
            raise ValueError("A região não intersecta a grade GOES-19.")
        row_slice = slice(rows[0], rows[-1] + 1)
        col_slice = slice(columns[0], columns[-1] + 1)
        mask = np.ma.filled(dataset.variables["Mask"][row_slice, col_slice], -99)
        power = np.ma.filled(dataset.variables["Power"][row_slice, col_slice], np.nan)
        selected = np.isin(mask, MASK_CODES) & np.isfinite(power) & (power >= 0)
        yy, xx = np.nonzero(selected)
        lon, lat = inverse.transform(x[columns[0] + xx], y[rows[0] + yy])
        points = shapely.points(lon, lat)
        within = shapely.intersects(boundary, points)
        time = dataset.getncattr("time_coverage_start")
        return [
            (f"{key}:{int(rows[0] + row)}:{int(columns[0] + col)}", float(lon[i]), float(lat[i]),
             time, float(power[row, col]))
            for i, (row, col) in enumerate(zip(yy, xx)) if within[i]
        ]


def connect_cache(path, boundary):
    connection = sqlite3.connect(path)
    connection.executescript("""
        CREATE TABLE IF NOT EXISTS scans (slot TEXT PRIMARY KEY, source TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS detections (
            id TEXT PRIMARY KEY, lon REAL NOT NULL, lat REAL NOT NULL,
            timestamp TEXT NOT NULL, frp REAL NOT NULL, slot TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS detections_slot ON detections(slot);
        CREATE TABLE IF NOT EXISTS cache_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    """)
    fingerprint = hashlib.sha256(shapely.normalize(boundary).wkb).hexdigest()
    existing = connection.execute("SELECT value FROM cache_metadata WHERE key = 'boundary'").fetchone()
    if existing is None:
        if connection.execute("SELECT EXISTS(SELECT 1 FROM scans)").fetchone()[0]:
            connection.close()
            raise ValueError("Cache NOAA sem identificação do limite; informe um novo arquivo de cache.")
        with connection:
            connection.execute("INSERT INTO cache_metadata VALUES ('boundary', ?)", (fingerprint,))
    elif existing[0] != fingerprint:
        connection.close()
        raise ValueError("Cache NOAA incompatível com o limite territorial; informe um novo arquivo de cache.")
    return connection


def latest_records(cache_path, boundary, now, fetch=request):
    if now.tzinfo is None:
        raise ValueError("O horário de processamento deve incluir fuso UTC.")
    end = now.astimezone(timezone.utc).replace(second=0, microsecond=0)
    end -= timedelta(minutes=end.minute % 10 + 10)
    start = end - timedelta(hours=HISTORY_HOURS)
    first_hour = start.replace(minute=0)
    hours = [first_hour + timedelta(hours=i) for i in range(int((end - first_hour).total_seconds() // 3600) + 1)]
    with ThreadPoolExecutor(max_workers=8) as pool:
        listed = list(pool.map(lambda hour: list_hour(hour, fetch), hours))
    scans = {}
    for key in (key for group in listed for key in group):
        if not key.endswith(".nc"):
            continue
        stamp = scan_time(key)
        slot = stamp.replace(minute=stamp.minute // 10 * 10, second=0, microsecond=0)
        if start <= slot <= end and (slot not in scans or key > scans[slot]):
            scans[slot] = key
    if not scans:
        raise ValueError("Nenhuma varredura GOES-19 disponível no período.")
    connection = connect_cache(cache_path, boundary)
    try:
        existing = dict(connection.execute("SELECT slot, source FROM scans"))
        available = {slot.isoformat() for slot in scans}
        removed = [slot for slot in existing if start.isoformat() <= slot <= end.isoformat() and slot not in available]
        with connection:
            connection.executemany("DELETE FROM detections WHERE slot = ?", [(slot,) for slot in removed])
            connection.executemany("DELETE FROM scans WHERE slot = ?", [(slot,) for slot in removed])
        pending = [(slot, key) for slot, key in sorted(scans.items())
                   if existing.get(slot.isoformat()) != key]
        logging.info("NOAA GOES-19: %d varreduras novas ou revisadas", len(pending))
        with ThreadPoolExecutor(max_workers=8) as pool:
            for index in range(0, len(pending), 8):
                batch = pending[index:index + 8]
                futures = [pool.submit(fetch, f"{BUCKET}/{quote(key)}") for _, key in batch]
                for (slot, key), future in zip(batch, futures):
                    records = decode_scan(future.result(), key, boundary)
                    slot_text = slot.isoformat()
                    with connection:
                        connection.execute("DELETE FROM detections WHERE slot = ?", (slot_text,))
                        connection.execute("INSERT OR REPLACE INTO scans VALUES (?, ?)", (slot_text, key))
                        connection.executemany("INSERT INTO detections VALUES (?, ?, ?, ?, ?, ?)",
                                               [(*record, slot_text) for record in records])
        with connection:
            connection.execute("DELETE FROM detections WHERE slot < ?", (start.isoformat(),))
            connection.execute("DELETE FROM scans WHERE slot < ?", (start.isoformat(),))
        records = pd.read_sql_query(
            "SELECT id, lon, lat, timestamp, frp FROM detections WHERE slot >= ? AND slot <= ?",
            connection, params=(start.isoformat(), end.isoformat()),
        )
    finally:
        connection.close()
    records["timestamp"] = pd.to_datetime(records["timestamp"], utc=True)
    records["municipality"] = None
    records["state"] = None
    missing = [start + timedelta(minutes=10 * i)
               for i in range(int((end - start).total_seconds() // 600) + 1)
               if start + timedelta(minutes=10 * i) not in scans]
    return records, missing, max(scans)
