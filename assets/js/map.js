import { ANOMALY_LEGEND, anomalyColor, hexAt, hexCenter, hexVertices } from "./grid.js?v=2";
import { prioritizeHexClicks } from "./anomaly-interaction.js";
import { AMAZONIA_BOUNDS, initOperationalFires } from "./operational-fires.js?v=43";
import { initThermalAnomaly } from "./thermal-anomaly.js?v=27";
import { formatDateTime, getTimeZone, initTimeZone, onTimeZoneChange, wallTimeToInstant } from "./time-zone.js";
import { initLayersManager } from "./layers-manager.js?v=25";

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
initTimeZone($("time-zone"), $("reference-clock"));

const layersDrawer = $("layers-drawer");
const layersPanel = $("layers-panel");
const layersToggle = $("layers-toggle");
const layersMapArea = layersDrawer.parentElement;
const layersMobile = window.matchMedia("(max-width: 800px)");
const sidebar = document.querySelector(".sidebar");
const scrollTrigger = document.querySelector(".polo-scroll-trigger");
const panelViewport = $("sidebar-panel-viewport");
const panelTrack = $("sidebar-panel-track");
const labelTrack = $("polo-label-track");
const territorialPanel = $("territorial-panel");
let mobileLayersOpen = false;
let panelHeightTimer;
let swipeStart = null;
let layersDrag = null;
let suppressLayersClick = false;

function setLayersOpen(open) {
  layersDrawer.classList.toggle("is-open", open);
  layersMapArea.classList.toggle("layers-open", open);
  layersPanel.toggleAttribute("inert", !open);
  layersPanel.setAttribute("aria-hidden", String(!open));
  layersToggle.setAttribute("aria-expanded", String(open));
  layersToggle.setAttribute("aria-label", `${open ? "Fechar" : "Abrir"} gerenciador de camadas`);
}

function layersWidthLimits() {
  const max = Math.max(0, layersMapArea.clientWidth - 120);
  return { min: Math.min(240, max), max };
}

function setLayersWidth(width) {
  layersMapArea.style.setProperty("--layers-user-width", `${width}px`);
}

function restoreLayersWidth(width) {
  if (width) layersMapArea.style.setProperty("--layers-user-width", width);
  else layersMapArea.style.removeProperty("--layers-user-width");
}

function finishLayersDrag(event, cancelled = false) {
  if (!layersDrag || event.pointerId !== layersDrag.pointerId) return;
  const drag = layersDrag;
  layersDrag = null;
  if (drag.moved) {
    if (cancelled) {
      restoreLayersWidth(drag.originalWidth);
      setLayersOpen(drag.wasOpen);
    } else {
      const { min, max } = layersWidthLimits();
      if (drag.width < min / 2) {
        setLayersOpen(false);
        restoreLayersWidth(drag.originalWidth);
      } else {
        setLayersWidth(Math.min(max, Math.max(min, drag.width)));
      }
      suppressLayersClick = true;
      setTimeout(() => { suppressLayersClick = false; }, 0);
    }
    layersMapArea.classList.remove("layers-resizing");
  }
}

layersToggle.addEventListener("pointerdown", (event) => {
  if (layersMobile.matches || !event.isPrimary || event.button !== 0) return;
  const wasOpen = layersToggle.getAttribute("aria-expanded") === "true";
  layersDrag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startWidth: Math.max(0, layersToggle.getBoundingClientRect().left - layersMapArea.getBoundingClientRect().left - 12),
    originalWidth: layersMapArea.style.getPropertyValue("--layers-user-width"),
    wasOpen,
    moved: false,
    width: 0,
  };
  layersToggle.setPointerCapture(event.pointerId);
});
layersToggle.addEventListener("pointermove", (event) => {
  if (!layersDrag || event.pointerId !== layersDrag.pointerId) return;
  const delta = event.clientX - layersDrag.startX;
  if (!layersDrag.moved && Math.abs(delta) < 5) return;
  if (!layersDrag.moved) {
    layersDrag.moved = true;
    layersMapArea.classList.add("layers-resizing");
  }
  layersDrag.width = Math.min(layersWidthLimits().max, Math.max(0, layersDrag.startWidth + delta));
  setLayersWidth(layersDrag.width);
  setLayersOpen(true);
});
layersToggle.addEventListener("pointerup", (event) => finishLayersDrag(event));
layersToggle.addEventListener("pointercancel", (event) => finishLayersDrag(event, true));
layersToggle.addEventListener("lostpointercapture", (event) => finishLayersDrag(event, true));
layersToggle.addEventListener("click", () => {
  if (suppressLayersClick) return;
  setLayersOpen(layersToggle.getAttribute("aria-expanded") !== "true");
});
layersToggle.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  const open = layersToggle.getAttribute("aria-expanded") === "true";
  if (!open) {
    if (event.key === "ArrowRight") setLayersOpen(true);
    return;
  }
  const { min, max } = layersWidthLimits();
  const savedWidth = parseFloat(layersMapArea.style.getPropertyValue("--layers-user-width"));
  const width = Math.min(max, Number.isFinite(savedWidth) ? savedWidth : layersDrawer.getBoundingClientRect().width);
  if (event.key === "ArrowLeft" && width <= min) {
    setLayersOpen(false);
  } else {
    setLayersWidth(Math.min(max, Math.max(min, width + (event.key === "ArrowRight" ? 40 : -40))));
  }
});
layersDrawer.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && layersDrag?.moved) {
    event.preventDefault();
    event.stopPropagation();
    const pointerId = layersDrag.pointerId;
    finishLayersDrag({ pointerId }, true);
    if (layersToggle.hasPointerCapture(pointerId)) layersToggle.releasePointerCapture(pointerId);
    layersToggle.focus();
    return;
  }
  if (event.key === "Escape" && layersToggle.getAttribute("aria-expanded") === "true") {
    event.stopPropagation();
    setLayersOpen(false);
    layersToggle.focus();
  }
});
function setMobilePanel(showLayers) {
  mobileLayersOpen = showLayers;
  territorialPanel.toggleAttribute("inert", showLayers);
  territorialPanel.setAttribute("aria-hidden", String(showLayers));
  layersPanel.toggleAttribute("inert", !showLayers);
  layersPanel.setAttribute("aria-hidden", String(!showLayers));
  panelViewport.setAttribute("aria-label", `${showLayers ? "Gerenciador de camadas" : "Inteligência territorial"}. Deslize ou use as setas para trocar de painel.`);
  panelTrack.classList.toggle("is-layers", showLayers);
  labelTrack.classList.toggle("is-layers", showLayers);
}

function updateMobilePanelHeight() {
  if (layersMobile.matches && !swipeStart?.dragging && !panelHeightTimer) {
    panelViewport.style.height = `${(mobileLayersOpen ? layersPanel : territorialPanel).offsetHeight}px`;
  }
}

function prepareMobileSlide(direction) {
  // Mantém o painel ativo no lado de onde o gesto começa.
  const reversed = (direction > 0) === mobileLayersOpen;
  for (const track of [panelTrack, labelTrack]) {
    track.classList.add("is-dragging");
    track.classList.toggle("is-reversed", reversed);
  }
  const start = mobileLayersOpen !== reversed ? 0 : -panelViewport.clientWidth;
  panelTrack.style.transform = `translateX(${start}px)`;
  labelTrack.style.transform = `translateX(${start === 0 ? 0 : -100}%)`;
  return start;
}

function finishMobileTransition(showLayers) {
  clearTimeout(panelHeightTimer);
  panelViewport.style.height = `${Math.max(layersPanel.offsetHeight, territorialPanel.offsetHeight)}px`;
  panelTrack.classList.remove("is-dragging");
  labelTrack.classList.remove("is-dragging");
  setMobilePanel(showLayers);
  panelTrack.style.transform = "";
  labelTrack.style.transform = "";
  panelHeightTimer = setTimeout(() => {
    panelHeightTimer = null;
    updateMobilePanelHeight();
  }, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 300);
}

function updateLayersLayout() {
  if (layersDrag) {
    const pointerId = layersDrag.pointerId;
    finishLayersDrag({ pointerId }, true);
    if (layersToggle.hasPointerCapture(pointerId)) layersToggle.releasePointerCapture(pointerId);
  }
  clearTimeout(panelHeightTimer);
  panelHeightTimer = null;
  swipeStart = null;
  panelTrack.classList.remove("is-dragging", "is-reversed");
  labelTrack.classList.remove("is-dragging", "is-reversed");
  panelTrack.style.transform = "";
  labelTrack.style.transform = "";
  setLayersOpen(false);
  if (layersMobile.matches) {
    layersPanel.hidden = false;
    panelTrack.insertBefore(layersPanel, territorialPanel);
    panelViewport.classList.add("is-mobile-ready");
    panelViewport.setAttribute("tabindex", "0");
    panelViewport.setAttribute("role", "region");
    setMobilePanel(false);
    updateMobilePanelHeight();
  } else {
    panelViewport.classList.remove("is-mobile-ready");
    panelViewport.removeAttribute("tabindex");
    panelViewport.removeAttribute("role");
    panelViewport.removeAttribute("aria-label");
    panelViewport.style.height = "";
    territorialPanel.removeAttribute("inert");
    territorialPanel.removeAttribute("aria-hidden");
    layersPanel.hidden = false;
    layersDrawer.insertBefore(layersPanel, layersToggle);
    labelTrack.classList.remove("is-layers");
  }
}

panelViewport.addEventListener("keydown", (event) => {
  if (!layersMobile.matches || event.target !== panelViewport) return;
  if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
    event.preventDefault();
    prepareMobileSlide(event.key === "ArrowRight" ? 1 : -1);
    // Aplica a posição inicial antes de iniciar a transição por teclado.
    panelTrack.getBoundingClientRect();
    labelTrack.getBoundingClientRect();
    finishMobileTransition(!mobileLayersOpen);
  }
});
scrollTrigger.addEventListener("click", () => {
  if (layersMobile.matches && mobileLayersOpen) finishMobileTransition(false);
});
layersMobile.addEventListener("change", updateLayersLayout);
const panelResizeObserver = new ResizeObserver(updateMobilePanelHeight);
panelResizeObserver.observe(territorialPanel);
panelResizeObserver.observe(layersPanel);
updateLayersLayout();

sidebar.addEventListener("touchstart", (event) => {
  if (swipeStart?.dragging) finishMobileTransition(mobileLayersOpen);
  swipeStart = null;
  if (!layersMobile.matches || event.touches.length !== 1 ||
      !event.target.closest("#sidebar-panel-viewport, .polo-scroll-invite") ||
      event.target.closest("input, select, textarea, canvas, #layers-catalog, .layer-track, .layer-temporal, [contenteditable='true']")) return;
  for (let element = event.target; element && element !== sidebar; element = element.parentElement) {
    if (element.scrollWidth > element.clientWidth + 1 && /^(auto|scroll)$/.test(getComputedStyle(element).overflowX)) return;
  }
  const touch = event.touches[0];
  swipeStart = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
}, { passive: true });
sidebar.addEventListener("touchmove", (event) => {
  if (!swipeStart || event.touches.length !== 1) return;
  const touch = Array.from(event.touches).find((item) => item.identifier === swipeStart.id);
  if (!touch) return;
  const dx = touch.clientX - swipeStart.x;
  const dy = touch.clientY - swipeStart.y;
  if (!swipeStart.dragging) {
    if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) {
      swipeStart = null;
      return;
    }
    if (Math.abs(dx) < 12 || Math.abs(dx) <= Math.abs(dy) * 1.5) return;
    clearTimeout(panelHeightTimer);
    panelHeightTimer = null;
    swipeStart.dragging = true;
    swipeStart.direction = Math.sign(dx);
    panelViewport.style.height = `${Math.max(layersPanel.offsetHeight, territorialPanel.offsetHeight)}px`;
    swipeStart.startPosition = prepareMobileSlide(swipeStart.direction);
  }
  if (event.cancelable) event.preventDefault();
  const width = panelViewport.clientWidth;
  const x = Math.max(-width, Math.min(0, swipeStart.startPosition + dx));
  panelTrack.style.transform = `translateX(${x}px)`;
  labelTrack.style.transform = `translateX(${x / width * 100}%)`;
}, { passive: false });
sidebar.addEventListener("touchend", (event) => {
  if (!swipeStart || !swipeStart.dragging) {
    swipeStart = null;
    return;
  }
  if (event.touches.length) {
    swipeStart = null;
    finishMobileTransition(mobileLayersOpen);
    return;
  }
  const touch = Array.from(event.changedTouches).find((item) => item.identifier === swipeStart.id);
  const dx = touch ? touch.clientX - swipeStart.x : 0;
  const showLayers = dx * swipeStart.direction >= 70 ? !mobileLayersOpen : mobileLayersOpen;
  if (event.cancelable) event.preventDefault();
  swipeStart = null;
  finishMobileTransition(showLayers);
}, { passive: false });
sidebar.addEventListener("touchcancel", () => {
  const dragging = swipeStart?.dragging;
  swipeStart = null;
  if (dragging) finishMobileTransition(mobileLayersOpen);
});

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
  if (data.target_period_local.timezone !== "America/Manaus" ||
      data.target_period_local.window !== "10:00 inclusive to 22:00 exclusive") {
    throw new Error("Janela de origem da anomalia inválida.");
  }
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
    maxZoom: 18,
    zoomSnap: mobileLayout.matches ? 0.1 : 1,
  });
  let currentPeriod = null;
  function renderPeriod() {
    if (!currentPeriod) return;
    const { start, end, timezone } = currentPeriod;
    const first = wallTimeToInstant(start, 10, timezone);
    const last = wallTimeToInstant(end, 22, timezone);
    $("period-label").textContent = `${formatDateTime(first)} — ${formatDateTime(last)} (${getTimeZone()}; fim exclusivo)`;
  }
  onTimeZoneChange(renderPeriod);
  const basemapAttribution = 'Tiles &copy; Esri, HERE, Garmin, <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, and the GIS user community';
  const basemapLayers = [];
  for (const layer of ["World_Dark_Gray_Base", "World_Dark_Gray_Reference"]) {
    const tiles = L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${layer}/MapServer/tile/{z}/{y}/{x}`, {
      maxNativeZoom: 15,
      maxZoom: 18,
      attribution: basemapAttribution,
    });
    tiles.on("tileerror", () => { $("tile-status").hidden = false; });
    tiles.addTo(map);
    basemapLayers.push(tiles);
  }
  map.fitBounds(AMAZONIA_BOUNDS, { padding: mobileLayout.matches ? [4, 4] : [20, 20] });
  const fires = initOperationalFires(map, L);
  const thermal = initThermalAnomaly(map, L, fires);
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
    mapArea.classList.toggle("layers-narrow", mapArea.classList.contains("layers-open") && map.getContainer().clientWidth < 320);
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
  let analysisVisible = true;
  let analysisOpacity = 1;
  let visibleAnomalyColors = new Set(ANOMALY_LEGEND.map((item) => item.color));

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
      if (!analysisVisible || analysisOpacity === 0) {
        hint.hidden = true;
        return;
      }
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
        const color = anomalyColor(entry.values);
        if (!visibleAnomalyColors.has(color)) continue;
        const vertices = hexVertices(entry.q, entry.r);
        context.beginPath();
        vertices.forEach((vertex, index) => {
          const [lon, lat] = projection.forward(vertex);
          const point = this.map.latLngToContainerPoint([lat, lon]);
          if (index === 0) context.moveTo(point.x, point.y);
          else context.lineTo(point.x, point.y);
        });
        context.closePath();
        context.fillStyle = color;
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
        hint.textContent = "Nenhum hexágono visível nesta área e período.";
        hint.hidden = false;
      } else {
        hint.hidden = true;
      }
    },
  });
  const hexLayer = new HexLayer();
  function applyAnalysisAppearance() {
    const shown = analysisVisible && analysisOpacity > 0;
    for (const pane of [map.getPane("firePane"), anomalyPane, map.getPane("thermalPane")]) {
      pane.style.opacity = String(analysisOpacity);
      pane.style.visibility = shown ? "" : "hidden";
    }
    fires.setAnalysisVisible(shown);
    if (!shown) $("map-hint").hidden = true;
    else if (map.hasLayer(hexLayer)) hexLayer.schedule();
  }
  const layersManager = initLayersManager(map, L, basemapLayers, {
    setOpacity(value) { analysisOpacity = value; applyAnalysisAppearance(); },
    setVisible(value) { analysisVisible = value; applyAnalysisAppearance(); },
    setVisibleCategories(mode, categories) {
      if (mode === "fires") fires.setVisibleBands(categories);
      else if (mode === "thermal") thermal.setVisibleCategories(categories);
      else if (mode === "anomaly") {
        visibleAnomalyColors = new Set(categories);
        if (selectedHex) {
          const values = lookup.get(`${selectedHex.q}_${selectedHex.r}`);
          if (values && !visibleAnomalyColors.has(anomalyColor(values))) clearSelection();
        }
        if (map.hasLayer(hexLayer)) hexLayer.schedule();
      }
    },
  });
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
    return values && visibleAnomalyColors.has(anomalyColor(values)) ? { id, values, q, r } : null;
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

  prioritizeHexClicks(map, () => analysisVisible && analysisOpacity > 0 && map.hasLayer(hexLayer), hexAtLocation, selectHex, () => {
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
    currentPeriod = null;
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
      currentPeriod = data.target_period_local;
      renderPeriod();
      $("load-status").textContent = `${number.format(entries.length)} hexágonos com valores exibíveis.`;
      $("baseline-label").textContent = `Referência: ${data.baseline_years_count}/10 anos com cobertura declarada`;
      $("sensor-label").textContent = data.sensor_ref_periodo || "Sem referência histórica disponível";
    } catch (error) {
      $("layers-add").disabled = true;
      $("layers-status").classList.add("error");
      $("layers-status").textContent = `Gerenciador de camadas indisponível: ${error.message}`;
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
  for (const mode of ["fires", "anomaly", "thermal"]) {
    $(`mode-${mode}`).addEventListener("click", () => {
      const anomaly = mode === "anomaly";
      const thermalMode = mode === "thermal";
      $("fire-panel").hidden = mode !== "fires";
      $("anomaly-panel").hidden = !anomaly;
      $("thermal-panel").hidden = !thermalMode;
      const statistics = $("territory-statistics");
      if (thermalMode) $("thermal-panel").insertBefore(statistics, $("thermal-count-section"));
      else $("fire-panel").insertBefore(statistics, $("trend-heading").closest("section"));
      $("thermal-territory-legend").hidden = !thermalMode;
      $("thermal-territory-info").hidden = !thermalMode;
      $("fire-territory-info").hidden = thermalMode;
      $("fire-map-legend").hidden = mode !== "fires";
      $("anomaly-map-legend").hidden = !anomaly;
      $("thermal-map-legend").hidden = !thermalMode;
      for (const name of ["fires", "anomaly", "thermal"]) {
        const active = name === mode;
        $(`mode-${name}`).classList.toggle("active", active);
        $(`mode-${name}`).setAttribute("aria-pressed", String(active));
      }
      fires.setMode(mode);
      thermal.setVisible(thermalMode);
      layersManager.setTerritorialMode(mode);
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
