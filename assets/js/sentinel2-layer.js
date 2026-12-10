const SEARCH = "https://earth-search.aws.element84.com/v1/search";
const COLLECTION = "sentinel-2-l2a";
const MAX_SCALE = 1500000;
const METERS_PER_CSS_PIXEL = 0.0254 / 96;
const LOOKBACK_DAYS = 90;
const MAX_CLOUD_COVER = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PAGES = 20;
const MAX_SCENES = 80;
const SCRIPTS = [
  ["https://unpkg.com/georaster@1.6.0/dist/georaster.browser.bundle.min.js", "sha384-k/E847ELHPuDVPWoArQHQe5LUD8YSFwxlUaH63fF618o/Y0Gnu4FQ1xjuL280spp"],
  ["https://unpkg.com/georaster-layer-for-leaflet@4.1.2/dist/georaster-layer-for-leaflet.min.js", "sha384-sXMU6o9L7Id0sHhKXTqvWUlKNHnQYz4oa4eCeNk61Cf7UY8NyK1G7A3g/mF4nBPO"],
];
let libraries;

function loadLibraries() {
  if (typeof window.parseGeoraster === "function" && typeof window.GeoRasterLayer === "function") return Promise.resolve();
  if (!libraries) {
    libraries = SCRIPTS.reduce((previous, [src, integrity]) => previous.then(() => new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.integrity = integrity;
      script.crossOrigin = "anonymous";
      script.onload = resolve;
      script.onerror = () => { script.remove(); reject(new Error("Não foi possível carregar o leitor de imagens Sentinel-2.")); };
      document.head.append(script);
    })), Promise.resolve()).catch((error) => { libraries = null; throw error; });
  }
  return libraries;
}

export function sentinelScale(map) {
  const size = map.getSize();
  const center = [size.x / 2, size.y / 2];
  return map.distance(map.containerPointToLatLng(center),
    map.containerPointToLatLng([center[0] + 1, center[1]])) / METERS_PER_CSS_PIXEL;
}

export function latestSentinelScenes(features) {
  const scenes = new Map();
  for (const feature of features) {
    // Earth Search's filtered response omits grid:code; its scene ID includes the MGRS tile.
    const grid = feature.properties?.["grid:code"] || /^S2[A-Z]_(\d{2}[A-Z]{3})_\d{8}_\d+_L2A$/.exec(feature.id)?.[1];
    const date = Date.parse(feature.properties?.datetime);
    const cloud = feature.properties?.["eo:cloud_cover"];
    if (typeof grid !== "string" || !Number.isFinite(date) || typeof feature.id !== "string" ||
        typeof cloud !== "number" || !Number.isFinite(cloud) || cloud < 0 || cloud > 100) {
      throw new Error("O catálogo retornou uma cena Sentinel-2 inválida.");
    }
    if (cloud > MAX_CLOUD_COVER) continue;
    const previous = scenes.get(grid);
    if (!previous || date > previous.date) scenes.set(grid, { id: feature.id, date });
  }
  return [...scenes.values()].sort((a, b) => a.date - b.date);
}

async function fetchJSON(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function searchScenes(map, signal) {
  const bounds = map.getBounds();
  const south = Math.max(-90, bounds.getSouth());
  const north = Math.min(90, bounds.getNorth());
  const west = Math.max(-180, bounds.getWest());
  const east = Math.min(180, bounds.getEast());
  if (west >= east || south >= north) throw new Error("Área do mapa inválida para consulta Sentinel-2.");
  const end = new Date();
  const start = new Date(end.getTime() - LOOKBACK_DAYS * DAY_MS);
  const params = new URLSearchParams({
    collections: COLLECTION, bbox: [west, south, east, north].join(","),
    datetime: `${start.toISOString()}/${end.toISOString()}`,
    limit: "100", fields: "properties.eo:cloud_cover,-assets", sortby: "-properties.datetime",
    query: JSON.stringify({ "eo:cloud_cover": { lte: MAX_CLOUD_COVER } }),
  });
  let url = `${SEARCH}?${params}`;
  const features = [];
  let pages = 0;
  while (url && pages < MAX_PAGES) {
    const page = await fetchJSON(url, signal);
    if (!Array.isArray(page.features) || !Array.isArray(page.links)) throw new Error("Resposta inválida do catálogo Sentinel-2.");
    features.push(...page.features);
    const next = page.links.find((link) => link.rel === "next");
    const nextUrl = next ? new URL(next.href) : null;
    if (next && (next.method && next.method !== "GET" || nextUrl.origin !== new URL(SEARCH).origin)) {
      throw new Error("Paginação inválida do catálogo Sentinel-2.");
    }
    if (nextUrl) {
      // Earth Search serializes the fields parameter differently in next links.
      nextUrl.searchParams.set("fields", params.get("fields"));
      nextUrl.searchParams.set("query", params.get("query"));
    }
    url = nextUrl?.href || null;
    pages += 1;
  }
  const scenes = latestSentinelScenes(features);
  return { scenes: scenes.slice(-MAX_SCENES), incomplete: Boolean(url) || scenes.length > MAX_SCENES };
}

export function createSentinelLayer(L, map, pane, status, onCenterChange = () => {}) {
  const group = L.layerGroup();
  let request = null;
  let timer = null;
  let refresh = null;
  let generation = 0;
  let attached = false;
  let opacity = 1;
  let attribution = "";
  let rendered = [];
  let loading = false;
  let failed = false;
  let centerFrame = null;

  function updateAttribution() {
    const now = new Date();
    const firstYear = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS).getUTCFullYear();
    const lastYear = now.getUTCFullYear();
    const years = firstYear === lastYear ? String(lastYear) : `${firstYear}–${lastYear}`;
    const next = `Sentinel-2: <a href="https://dataspace.copernicus.eu/">Copernicus</a> · <a href="https://element84.com/earth-search">Earth Search</a> (contém dados Copernicus Sentinel modificados ${years})`;
    if (next === attribution) return;
    if (attribution) map.attributionControl.removeAttribution(attribution);
    attribution = next;
    map.attributionControl.addAttribution(attribution);
  }

  function report(message = "", error = false) {
    status.textContent = message;
    status.classList.toggle("error", error);
    status.hidden = !message;
  }

  function cancel() {
    generation += 1;
    if (request) request.abort();
    request = null;
    clearTimeout(timer);
    timer = null;
    if (centerFrame !== null) cancelAnimationFrame(centerFrame);
    centerFrame = null;
  }

  function clearImages() {
    group.clearLayers();
    rendered = [];
  }

  function updateCenter() {
    centerFrame = null;
    if (!attached || outsideScale()) return;
    const mapRect = map.getContainer().getBoundingClientRect();
    const x = mapRect.left + mapRect.width / 2;
    const y = mapRect.top + mapRect.height / 2;
    try {
      for (const { layer, scene } of [...rendered].reverse()) {
        const container = layer.getContainer();
        if (!container) continue;
        const canvases = [...container.querySelectorAll("canvas.leaflet-tile-loaded")].reverse();
        for (const canvas of canvases) {
          const rect = canvas.getBoundingClientRect();
          if (!rect.width || !rect.height || x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) continue;
          const col = Math.floor((x - rect.left) * canvas.width / rect.width);
          const row = Math.floor((y - rect.top) * canvas.height / rect.height);
          if (canvas.getContext("2d").getImageData(col, row, 1, 1).data[3] > 0) {
            onCenterChange({ date: scene.date });
            return;
          }
        }
      }
      const pending = loading || rendered.some(({ layer }) => layer.isLoading());
      onCenterChange({ message: pending ? "Carregando imagem no centro do mapa…" :
        failed ? "Imagem no centro indisponível ou não carregou." :
          `Sem imagem no centro do mapa com até ${MAX_CLOUD_COVER}% de nuvens por cena.` });
    } catch (error) {
      console.error("Erro ao identificar a imagem Sentinel-2 no centro:", error);
      onCenterChange({ message: "Não foi possível identificar a imagem no centro do mapa." });
    }
  }

  function scheduleCenter() {
    if (centerFrame === null) centerFrame = requestAnimationFrame(updateCenter);
  }

  function outsideScale() {
    return sentinelScale(map) > MAX_SCALE * (1 + 2 * Number.EPSILON);
  }

  async function update() {
    cancel();
    const current = generation;
    clearImages();
    if (!attached) return;
    updateAttribution();
    if (outsideScale()) {
      report("Sentinel-2 fora da escala: aproxime o mapa até 1:1.500.000 ou mais.");
      onCenterChange({ message: "Fora da escala de exibição." });
      return;
    }
    const controller = new AbortController();
    request = controller;
    loading = true;
    failed = false;
    onCenterChange({ message: "Buscando imagem no centro do mapa…" });
    report(`Buscando imagens Sentinel-2 dos últimos 90 dias com até ${MAX_CLOUD_COVER}% de nuvens por cena…`);
    try {
      const result = await searchScenes(map, controller.signal);
      if (!attached || current !== generation) return;
      if (!result.scenes.length) {
        report(`Sentinel-2: nenhuma imagem com até ${MAX_CLOUD_COVER}% de nuvens por cena encontrada nesta área nos últimos 90 dias.`);
        onCenterChange({ message: `Sem imagem com até ${MAX_CLOUD_COVER}% de nuvens por cena nos últimos 90 dias.` });
        return;
      }
      await loadLibraries();
      if (!attached || current !== generation) return;
      for (let index = 0; index < result.scenes.length; index += 3) {
        if (!attached || current !== generation) return;
        const batch = await Promise.all(result.scenes.slice(index, index + 3).map(async (scene) => {
          try {
            const item = await fetchJSON(`https://earth-search.aws.element84.com/v1/collections/${COLLECTION}/items/${encodeURIComponent(scene.id)}`, controller.signal);
            const url = new URL(item.assets?.visual?.href);
            if (url.protocol !== "https:" || url.hostname !== "sentinel-cogs.s3.us-west-2.amazonaws.com") {
              throw new Error("Endereço de imagem Sentinel-2 inválido.");
            }
            return await window.parseGeoraster(url.href);
          } catch (error) {
            if (!controller.signal.aborted && current === generation) {
              console.error(`Erro ao carregar cena Sentinel-2 ${scene.id}:`, error);
              failed = true;
            }
            return null;
          }
        }));
        if (!attached || current !== generation) return;
        for (const [offset, raster] of batch.entries()) {
          if (!raster) continue;
          try {
            const layer = new window.GeoRasterLayer({
              georaster: raster, pane, resolution: 256, keepBuffer: 0, updateWhenZooming: false,
              pixelValuesToColorFn: (values) => values.every((value) => value === 0 || value == null)
                ? "rgba(0,0,0,0)" : `rgb(${values[0]},${values[1]},${values[2]})`,
            });
            layer.on("tileerror", () => {
              failed = true;
              if (attached && current === generation) report("Sentinel-2: alguns blocos não carregaram. Mova o mapa para tentar novamente.", true);
              if (attached && current === generation) scheduleCenter();
            });
            layer.on("tileload load", () => { if (attached && current === generation) scheduleCenter(); });
            rendered.push({ layer, scene: result.scenes[index + offset] });
            group.addLayer(layer);
          } catch (error) {
            console.error("Erro ao desenhar cena Sentinel-2:", error);
            failed = true;
          }
        }
      }
      if (!attached || current !== generation) return;
      if (failed || result.incomplete) {
        report("Sentinel-2: cobertura parcial. Aproxime ou mova o mapa para tentar novamente.", true);
      } else {
        report();
      }
    } catch (error) {
      if (controller.signal.aborted || current !== generation) return;
      console.error("Erro ao consultar imagens Sentinel-2:", error);
      report(`Sentinel-2 indisponível: ${error.message}`, true);
      onCenterChange({ message: "Não foi possível consultar a imagem no centro do mapa." });
    } finally {
      if (request === controller) {
        request = null;
        loading = false;
        if (rendered.length || failed) scheduleCenter();
      }
    }
  }

  function schedule() {
    cancel();
    onCenterChange({ message: "Atualizando imagem no centro do mapa…" });
    if (outsideScale()) {
      clearImages();
      report("Sentinel-2 fora da escala: aproxime o mapa até 1:1.500.000 ou mais.");
      onCenterChange({ message: "Fora da escala de exibição." });
      return;
    }
    timer = setTimeout(update, 500);
  }

  function movementStarted() {
    cancel();
    onCenterChange({ message: "Atualizando posição do centro do mapa…" });
  }

  const SentinelLayer = L.Layer.extend({
    onAdd() {
      attached = true;
      map.getPane(pane).style.opacity = String(opacity);
      group.addTo(map);
      map.on("movestart zoomstart", movementStarted);
      map.on("moveend zoomend resize", schedule);
      refresh = setInterval(update, 30 * 60 * 1000);
      update();
    },
    onRemove() {
      attached = false;
      cancel();
      clearInterval(refresh);
      map.off("movestart zoomstart", movementStarted);
      map.off("moveend zoomend resize", schedule);
      clearImages();
      map.removeLayer(group);
      if (attribution) map.attributionControl.removeAttribution(attribution);
      attribution = "";
      report();
      onCenterChange({ message: "Camada oculta." });
    },
    setOpacity(value) {
      opacity = value;
      map.getPane(pane).style.opacity = String(value);
    },
  });
  return new SentinelLayer();
}
