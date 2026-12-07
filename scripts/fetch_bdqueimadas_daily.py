"""Download closed UTC daily files required by the incremental fishnet."""

import argparse
from contextlib import closing
import csv
from datetime import date, datetime, timedelta, timezone
import logging
from pathlib import Path
import shutil
import sqlite3
from urllib.request import urlopen

try:
    from .etl_fishnet_anomalia import parse_date, resolve_csv_columns
except ImportError:
    from etl_fishnet_anomalia import parse_date, resolve_csv_columns


BASE_URL = "https://dataserver-coids.inpe.br/queimadas/queimadas/focos/csv/diario/Brasil/"
RECHECK_DAYS = 3


def dates_to_fetch(db, through, recheck_days=RECHECK_DAYS):
    row = db.execute("SELECT MAX(end) FROM sources").fetchone()
    if not row or not row[0]:
        raise ValueError("A base incremental não contém fontes importadas.")
    last = date.fromisoformat(row[0])
    if last > through:
        raise ValueError(
            f"A base inclui dados até {last}, depois do último dia UTC fechado {through}."
        )
    dates = set()
    cursor = last + timedelta(days=1)
    while cursor <= through:
        dates.add(cursor)
        cursor += timedelta(days=1)
    cutoff = (through - timedelta(days=recheck_days - 1)).isoformat()
    for (day,) in db.execute(
        "SELECT start FROM sources WHERE start = end AND start BETWEEN ? AND ?",
        (cutoff, through.isoformat()),
    ):
        dates.add(date.fromisoformat(day))
    return sorted(dates)


def download_daily(day, destination):
    name = f"focos_diario_br_{day:%Y%m%d}.csv"
    path = destination / name
    temp = destination / (name + ".partial")
    try:
        with urlopen(BASE_URL + name, timeout=120) as response:
            if response.headers.get_content_type() not in ("text/csv", "text/plain", "application/octet-stream"):
                raise ValueError(f"O INPE retornou conteúdo inesperado para {name}.")
            with temp.open("wb") as stream:
                shutil.copyfileobj(response, stream)
        with temp.open("r", encoding="utf-8-sig", newline="") as stream:
            header = next(csv.reader(stream), None)
            if not header:
                raise ValueError(f"O arquivo {name} está vazio.")
            resolve_csv_columns(header)
        temp.replace(path)
    finally:
        if temp.exists():
            temp.unlink()
    logging.info("Baixado %s", name)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--through-utc", type=parse_date)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    yesterday = datetime.now(timezone.utc).date() - timedelta(days=1)
    through = args.through_utc or yesterday
    if through > yesterday:
        raise ValueError("Só é permitido baixar dias UTC já encerrados.")
    if not args.database.is_file():
        raise FileNotFoundError(f"Base incremental não encontrada: {args.database}")
    args.output_dir.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(args.database)) as db:
        days = dates_to_fetch(db, through)
    if not days:
        logging.info("Nenhum dia novo ou diário recente para verificar.")
    for day in days:
        download_daily(day, args.output_dir)


if __name__ == "__main__":
    main()
