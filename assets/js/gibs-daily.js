const CAPABILITIES = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/1.0.0/WMTSCapabilities.xml";
const BASE = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best";
const WMTS = "http://www.opengis.net/wmts/1.0";
const OWS = "http://www.opengis.net/ows/1.1";
const CACHE_MS = 30 * 60 * 1000;
const PROBE_ZOOM = 9;
const PREVIOUS_DAYS = 7;
let cached;
let cachedAt = 0;
let pending;

export function parseDailyDates(text, ids) {
  const xml = new DOMParser().parseFromString(text, "application/xml");
  if (xml.querySelector("parsererror")) throw new Error("Catálogo NASA GIBS inválido.");
  const dates = new Map();
  for (const layer of xml.getElementsByTagNameNS(WMTS, "Layer")) {
    const id = layer.getElementsByTagNameNS(OWS, "Identifier")[0]?.textContent;
    if (!ids.includes(id)) continue;
    const matrix = [...layer.getElementsByTagNameNS(WMTS, "TileMatrixSetLink")]
      .some((link) => link.getElementsByTagNameNS(WMTS, "TileMatrixSet")[0]?.textContent === "GoogleMapsCompatible_Level9");
    const dimension = [...layer.getElementsByTagNameNS(WMTS, "Dimension")]
      .find((item) => item.getElementsByTagNameNS(OWS, "Identifier")[0]?.textContent === "Time");
    const values = [...(dimension?.getElementsByTagNameNS(WMTS, "Value") || [])];
    if (!matrix || !values.length) continue;
    const ends = values.map((value) => {
      const parts = value.textContent.trim().split("/");
      const date = parts.length === 1 ? parts[0] : parts[1];
      if ((parts.length !== 1 && (parts.length !== 3 || parts[2] !== "P1D")) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
          new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
        throw new Error(`Período diário inválido para ${id}.`);
      }
      return date;
    });
    dates.set(id, ends.sort().at(-1));
  }
  return dates;
}

export async function latestDailyDate(id, ids) {
  if (!cached || Date.now() - cachedAt >= CACHE_MS) {
    if (!pending) {
      pending = (async () => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        try {
          const response = await fetch(CAPABILITIES, { cache: "no-store", signal: controller.signal });
          if (!response.ok) throw new Error(`Catálogo NASA GIBS: HTTP ${response.status}.`);
          const result = parseDailyDates(await response.text(), ids);
          cached = result;
          cachedAt = Date.now();
          return result;
        } finally {
          clearTimeout(timeout);
        }
      })().finally(() => { pending = null; });
    }
    await pending;
  }
  const date = cached.get(id);
  if (!date) throw new Error(`Data indisponível no catálogo NASA para ${id}.`);
  return date;
}

export function dailyTileUrl(id, date) {
  return `${BASE}/${id}/default/${date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`;
}

export function dailyCenterTile(map) {
  const point = map.project(map.getCenter(), PROBE_ZOOM);
  const size = 256 * 2 ** PROBE_ZOOM;
  const x = ((Math.floor(point.x) % size) + size) % size;
  const y = Math.max(0, Math.min(size - 1, Math.floor(point.y)));
  return { z: PROBE_ZOOM, x: Math.floor(x / 256), y: Math.floor(y / 256), px: x % 256, py: y % 256 };
}

async function centerHasImage(id, date, center, signal) {
  const url = dailyTileUrl(id, date).replace("{z}", center.z).replace("{y}", center.y).replace("{x}", center.x);
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Consulta de imagem NASA: HTTP ${response.status}.`);
  const bitmap = await createImageBitmap(await response.blob());
  try {
    if (bitmap.width !== 256 || bitmap.height !== 256) throw new Error("Bloco NASA com dimensões inválidas.");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Não foi possível verificar a imagem NASA.");
    context.drawImage(bitmap, 0, 0);
    const x = Math.max(0, Math.min(253, center.px - 1));
    const y = Math.max(0, Math.min(253, center.py - 1));
    const pixels = context.getImageData(x, y, 3, 3).data;
    let nonblack = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] && Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 8) nonblack++;
    }
    return nonblack >= 3;
  } finally {
    bitmap.close();
  }
}

export async function latestDailyAtCenter(id, globalDate, center, signal, probe = centerHasImage) {
  const start = Date.parse(`${globalDate}T00:00:00Z`);
  for (let days = 0; days <= PREVIOUS_DAYS; days++) {
    if (signal?.aborted) throw new DOMException("Consulta cancelada.", "AbortError");
    const date = new Date(start - days * 86400000).toISOString().slice(0, 10);
    const hasImage = await probe(id, date, center, signal);
    if (signal?.aborted) throw new DOMException("Consulta cancelada.", "AbortError");
    if (hasImage) return date;
  }
  return null;
}
