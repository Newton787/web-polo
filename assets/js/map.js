import { anomalyColor, hexAt, hexCenter, hexVertices } from "./grid.js";
import { prioritizeHexClicks } from "./anomaly-interaction.js";
import { AMAZONIA_BOUNDS, initOperationalFires } from "./operational-fires.js?v=36";

const $ = (id) => document.getElementById(id);
const expectedFields = ["focos_atual_noaa20", "media_10a_ref", "desvio_abs", "desvio_pct"];
const number = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const signed = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1, signDisplay: "exceptZero" });
const buttons = [...document.querySelectorAll("[data-days]")];
let activeRequest;

function configurePoloScrollAnimation() {
  const svg = document.querySelector(".polo-scroll-animation svg");
  if (!svg) return;

  const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
  const animatedChildren = Array.from(svg.childNodes, (node) => node.cloneNode(true));
  let motionReduced = false;

  function updateMotion() {
    if (preference.matches === motionReduced) return;
    if (preference.matches) {
      svg.querySelectorAll("animate, animateTransform").forEach((element) => element.remove());
      motionReduced = true;
    } else {
      svg.replaceChildren(...animatedChildren.map((node) => node.cloneNode(true)));
      motionReduced = false;
    }
  }

  updateMotion();
  if (preference.addEventListener) preference.addEventListener("change", updateMotion);
  else preference.addListener(updateMotion);
}

configurePoloScrollAnimation();

function formatDate(value) {
  const parts = value.split("-");
  if (parts.length !== 3 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("Data inválida nos dados publicados.");
  }
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function validateData(data) {
  if (!data || !Array.isArray(data.fields) ||
      data.fields.join("|") !== expectedFields.join("|") ||
      !data.values_by_hex_id || typeof data.values_by_hex_id !== "object" ||
      Array.isArray(data.values_by_hex_id) ||
      !data.target_period_local || !Array.isArray(data.baseline_years_used) ||
      !Number.isInteger(data.baseline_years_count) ||
      data.baseline_years_count !== data.baseline_years_used.length) {
    throw new Error("Formato dos dados de anomalia inválido.");
  }
  formatDate(data.target_period_local.start);
  formatDate(data.target_period_local.end);
}

function init() {
  if (!window.L || !window.proj4) {
    throw new Error("Não foi possível carregar as bibliotecas do mapa. Verifique a conexão.");
  }
  const L = window.L;
  const proj4 = window.proj4;
  proj4.defs("EPSG:5880", "+proj=poly +lat_0=0 +lon_0=-54 +x_0=5000000 +y_0=10000000 +ellps=GRS80 +units=m +no_defs");
  const projection = proj4("EPSG:5880", "EPSG:4326");
  const mobileLayout = window.matchMedia("(max-width: 800px)");
  const map = L.map("map", {
    zoomControl: true,
    minZoom: 3,
    maxZoom: 15,
    zoomSnap: mobileLayout.matches ? 0.1 : 1,
  });
  const basemapAttribution = 'Tiles &copy; Esri, HERE, Garmin, <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, and the GIS user community';
  for (const layer of ["World_Dark_Gray_Base", "World_Dark_Gray_Reference"]) {
    const tiles = L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${layer}/MapServer/tile/{z}/{y}/{x}`, {
      maxZoom: 15,
      attribution: basemapAttribution,
    });
    tiles.on("tileerror", () => { $("tile-status").hidden = false; });
    tiles.addTo(map);
  }
  map.fitBounds(AMAZONIA_BOUNDS, { padding: mobileLayout.matches ? [4, 4] : [20, 20] });
  const fires = initOperationalFires(map, L);
  const mapArea = document.querySelector(".map-area");
  let scrollFrame;
  const updateMapHeight = () => {
    scrollFrame = null;
    mapArea.style.setProperty("--map-scroll", `${Math.max(0, window.scrollY)}px`);
  };
  window.addEventListener("scroll", () => {
    if (scrollFrame == null) scrollFrame = requestAnimationFrame(updateMapHeight);
  }, { passive: true });
  updateMapHeight();
  new ResizeObserver(() => {
    const selectionBounds = fires.getSelectionBounds();
    const wasVisible = mobileLayout.matches && selectionBounds && map.getBounds().contains(selectionBounds);
    map.invalidateSize({ animate: false });
    if (wasVisible && !map.getBounds().contains(selectionBounds)) {
      map.fitBounds(selectionBounds, { padding: [20, 20], animate: false });
    }
  }).observe(map.getContainer());
  const anomalyPane = map.createPane("anomalyPane");
  anomalyPane.style.zIndex = "460";
  anomalyPane.style.pointerEvents = "none";
  let selectedHex = null;

  const HexLayer = L.Layer.extend({
    onAdd(currentMap) {
      this.map = currentMap;
      this.canvas = L.DomUtil.create("canvas", "hex-canvas");
      this.canvas.setAttribute("aria-hidden", "true");
      anomalyPane.appendChild(this.canvas);
      currentMap.on("moveend zoomend resize", this.schedule, this);
      this.schedule();
    },
    onRemove(currentMap) {
      currentMap.off("moveend zoomend resize", this.schedule, this);
      if (this.frame) cancelAnimationFrame(this.frame);
      this.canvas.remove();
      $("map-hint").hidden = true;
    },
    setEntries(entries, failed = false) {
      this.entries = entries;
      this.failed = failed;
      this.schedule();
    },
    schedule() {
      if (this.frame) cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => { this.frame = null; this.draw(); });
    },
    draw() {
      const size = this.map.getSize();
      const scale = window.devicePixelRatio || 1;
      this.canvas.width = Math.round(size.x * scale);
      this.canvas.height = Math.round(size.y * scale);
      this.canvas.style.width = `${size.x}px`;
      this.canvas.style.height = `${size.y}px`;
      L.DomUtil.setPosition(this.canvas, this.map.containerPointToLayerPoint([0, 0]));
      const context = this.canvas.getContext("2d");
      context.setTransform(scale, 0, 0, scale, 0, 0);
      const hint = $("map-hint");
      if (!this.entries) {
        hint.textContent = this.failed ? "Dados de anomalia indisponíveis." : "Aguardando dados de anomalia.";
        hint.hidden = false;
        return;
      }
      if (this.map.getZoom() < 6) {
        hint.textContent = "Aproxime o mapa para visualizar os hexágonos.";
        hint.hidden = false;
        return;
      }
      const bounds = this.map.getBounds();
      const south = bounds.getSouth() - 0.07;
      const north = bounds.getNorth() + 0.07;
      const west = bounds.getWest() - 0.07;
      const east = bounds.getEast() + 0.07;
      let drawn = 0;
      context.globalAlpha = 0.78;
      for (const entry of this.entries) {
        if (entry.lat < south || entry.lat > north || entry.lon < west || entry.lon > east) continue;
        const vertices = hexVertices(entry.q, entry.r);
        context.beginPath();
        vertices.forEach((vertex, index) => {
          const [lon, lat] = projection.forward(vertex);
          const point = this.map.latLngToContainerPoint([lat, lon]);
          if (index === 0) context.moveTo(point.x, point.y);
          else context.lineTo(point.x, point.y);
        });
        context.closePath();
        context.fillStyle = anomalyColor(entry.values);
        context.fill();
        if (selectedHex && entry.q === selectedHex.q && entry.r === selectedHex.r) {
          context.save();
          context.globalAlpha = 1;
          context.strokeStyle = "#ffffff";
          context.lineWidth = 2;
          context.stroke();
          context.restore();
        }
        drawn += 1;
      }
      if (drawn === 0) {
        hint.textContent = "Nenhum hexágono colorido nesta área e período.";
        hint.hidden = false;
      } else {
        hint.hidden = true;
      }
    },
  });
  const hexLayer = new HexLayer();
  let lookup = new Map();

  function clearSelection() {
    selectedHex = null;
    if (map.hasLayer(hexLayer)) hexLayer.schedule();
    $("selection").hidden = true;
    $("selection-empty").hidden = false;
    $("selection-empty").textContent = "Selecione um hexágono colorido no mapa.";
  }

  function hexAtLocation(latlng) {
    if (map.getZoom() < 6) return null;
    const [x, y] = projection.inverse([latlng.lng, latlng.lat]);
    const [q, r] = hexAt(x, y);
    const id = `${q}_${r}`;
    const values = lookup.get(id);
    return values ? { id, values, q, r } : null;
  }

  function selectHex({ id, values, q, r }) {
    selectedHex = { q, r };
    hexLayer.schedule();
    const [current, mean, difference, percent] = values;
    $("hex-id").textContent = id;
    $("metric-current").textContent = number.format(current);
    $("metric-mean").textContent = mean === null ? "Indisponível" : number.format(mean);
    $("metric-difference").textContent = difference === null ? "Indisponível" : signed.format(difference);
    $("metric-percent").textContent = percent === null ? "Não calculável" : `${signed.format(percent)}%`;
    $("selection-empty").hidden = true;
    $("selection").hidden = false;
  }

  prioritizeHexClicks(map, () => map.hasLayer(hexLayer), hexAtLocation, selectHex, () => {
    clearSelection();
    $("selection-empty").textContent = map.getZoom() < 6 ?
      "Aproxime mais o mapa para visualizar e selecionar um hexágono." :
      "Nenhum hexágono colorido neste ponto.";
  });

  async function loadPeriod(days) {
    if (activeRequest) activeRequest.abort();
    const request = new AbortController();
    activeRequest = request;
    for (const button of buttons) {
      const selected = Number(button.dataset.days) === days;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
    clearSelection();
    lookup = new Map();
    hexLayer.setEntries(null);
    $("period-label").textContent = "Carregando…";
    $("baseline-label").textContent = "Carregando referência histórica…";
    $("sensor-label").textContent = "";
    $("load-status").classList.remove("error");
    $("load-status").textContent = "Carregando dados do INPE…";
    try {
      const response = await fetch(`./data/live/anomalia_hex_5km_${days}d.json`, {
        cache: "no-store",
        signal: request.signal,
      });
      if (!response.ok) throw new Error(`Dados indisponíveis (HTTP ${response.status}).`);
      const data = await response.json();
      validateData(data);
      const entries = [];
      const nextLookup = new Map();
      for (const [id, values] of Object.entries(data.values_by_hex_id)) {
        if (!/^-?\d+_-?\d+$/.test(id) || !Array.isArray(values) || values.length !== 4 ||
            values.some((value, index) => value !== null && (!Number.isFinite(value) || (index === 0 && value < 0))) ||
            values[0] === null) {
          throw new Error("Registro de hexágono inválido nos dados publicados.");
        }
        const [q, r] = id.split("_").map(Number);
        if (!Number.isSafeInteger(q) || !Number.isSafeInteger(r)) throw new Error("Identificador de hexágono inválido.");
        const [lon, lat] = projection.forward(hexCenter(q, r));
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new Error("Erro na projeção da grade.");
        entries.push({ q, r, lon, lat, values });
        nextLookup.set(id, values);
      }
      if (request !== activeRequest) return;
      lookup = nextLookup;
      hexLayer.setEntries(entries);
      $("period-label").textContent = `${formatDate(data.target_period_local.start)} — ${formatDate(data.target_period_local.end)}`;
      $("load-status").textContent = `${number.format(entries.length)} hexágonos com valores exibíveis.`;
      $("baseline-label").textContent = `Referência: ${data.baseline_years_count}/10 anos com cobertura declarada`;
      $("sensor-label").textContent = data.sensor_ref_periodo || "Sem referência histórica disponível";
    } catch (error) {
      if (error.name === "AbortError" || request !== activeRequest) return;
      $("period-label").textContent = "Indisponível";
      $("load-status").classList.add("error");
      $("load-status").textContent = `Não foi possível carregar os dados: ${error.message}`;
      $("baseline-label").textContent = "Referência histórica indisponível";
      $("sensor-label").textContent = "Verifique a atualização dos dados.";
      hexLayer.setEntries(null, true);
    }
  }
  for (const button of buttons) button.addEventListener("click", () => loadPeriod(Number(button.dataset.days)));
  let anomalyLoaded = false;
  for (const mode of ["fires", "anomaly"]) {
    $(`mode-${mode}`).addEventListener("click", () => {
      const anomaly = mode === "anomaly";
      $("fire-panel").hidden = anomaly;
      $("anomaly-panel").hidden = !anomaly;
      $("fire-map-legend").hidden = anomaly;
      $("anomaly-map-legend").hidden = !anomaly;
      for (const name of ["fires", "anomaly"]) {
        const active = name === mode;
        $(`mode-${name}`).classList.toggle("active", active);
        $(`mode-${name}`).setAttribute("aria-pressed", String(active));
      }
      fires.setVisible(!anomaly);
      if (anomaly) {
        hexLayer.addTo(map);
        if (!anomalyLoaded) { anomalyLoaded = true; loadPeriod(7); }
      } else if (map.hasLayer(hexLayer)) {
        map.removeLayer(hexLayer);
      }
    });
  }
}

try {
  init();
} catch (error) {
  $("fires-status").classList.add("error");
  $("fires-status").textContent = error.message;
  $("territory-status").classList.add("error");
  $("territory-status").textContent = "Mapa indisponível. Verifique a conexão e recarregue.";
  $("period-label").textContent = "Indisponível";
  $("load-status").classList.add("error");
  $("load-status").textContent = error.message;
  $("map-hint").textContent = "Mapa indisponível. Verifique a conexão e recarregue.";
  $("map-hint").hidden = false;
}
