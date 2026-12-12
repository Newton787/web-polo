import { DISTRIBUTION_LEGEND, hexAt, hexCenter, hexVertices } from "./grid.js?v=3";
import { prioritizeHexClicks } from "./anomaly-interaction.js";
import { AMAZONIA_BOUNDS, initOperationalFires } from "./operational-fires.js?v=54";
import { initThermalAnomaly } from "./thermal-anomaly.js?v=27";
import { formatDateTime, getTimeZone, initTimeZone, onTimeZoneChange, wallTimeToInstant } from "./time-zone.js";
import { initLayersManager } from "./layers-manager.js?v=55";
import { SOUTH_AMERICA_BOUNDS } from "./wind-layer.js?v=4";
import { initLocationControl } from "./location-control.js?v=1";
import { initGeoPdfExport } from "./geopdf.js?v=4";
import { initPriorityAreas } from "./priority-areas.js?v=15";

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const signed = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1, signDisplay: "exceptZero" });
const buttons = [...document.querySelectorAll("[data-days]")];
let activeRequest;
let dismissedMapHint = null;
let tileWarningDismissed = false;

document.querySelectorAll(".map-alert-close").forEach((button) => {
  button.addEventListener("click", () => {
    const status = button.previousElementSibling;
    if (status.id === "map-hint") dismissedMapHint = status.textContent;
    if (status.id === "tile-status") tileWarningDismissed = true;
    status.hidden = true;
  });
});

function showMapHint(message) {
  const hint = $("map-hint");
  if (message !== dismissedMapHint) dismissedMapHint = null;
  hint.textContent = message;
  hint.hidden = message === dismissedMapHint;
}

const creatorDialog = $("creator-dialog");
$("creator-open").addEventListener("click", () => creatorDialog.showModal());
creatorDialog.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    creatorDialog.close();
  }
});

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
  $("map-legend-panel").hidden = open;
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
  $("map-legend-panel").hidden = showLayers;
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

function validateData(data, days) {
  const summary = data?.resumo;
  const period = summary?.periodo;
  if (!summary || !period || !Array.isArray(data.celulas) ||
      !["tipica", "pouco_comum", "atipica", "sem_veredito"].includes(summary.veredito) ||
      !Array.isArray(summary.anos_validos) || !summary.anos_validos.every(Number.isInteger) ||
      !Number.isInteger(summary.n) || summary.n !== summary.anos_validos.length ||
      !summary.anos_excluidos || typeof summary.anos_excluidos !== "object" ||
      !Array.isArray(summary.motivos_sem_veredito) ||
      !summary.dias_sem_focos_no_territorio || !summary.totais_por_ano ||
      summary.recorte !== null || summary.parametros?.cell_side_m !== 25000 ||
      summary.parametros?.min_total !== 500 || summary.parametros?.min_excess !== 50 ||
      period.timezone !== "America/Manaus" || period.janela !== "10:00-22:00") {
    throw new Error("Formato dos dados de distribuição inválido.");
  }
  formatDate(period.inicio);
  formatDate(period.fim);
  const start = Date.parse(`${period.inicio}T00:00:00Z`);
  const end = Date.parse(`${period.fim}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || (end - start) / 86400000 !== days - 1 ||
      ![summary.d, summary.d_bruto].every((value) => value === null || (Number.isFinite(value) && value >= 0 && value <= 1 + 1e-9)) ||
      !(summary.k === null || (Number.isInteger(summary.k) && summary.k >= 0 && summary.k <= summary.n))) {
    throw new Error("Período ou métricas de distribuição inválidos.");
  }
  if (summary.veredito !== "sem_veredito" &&
      (summary.d === null || summary.k === null || summary.n < 5 || summary.motivos_sem_veredito.length)) {
    throw new Error("Veredito incompatível com a qualidade dos dados.");
  }
  if (summary.veredito === "sem_veredito" && !summary.motivos_sem_veredito.length) {
    throw new Error("Motivo de ausência de veredito não informado.");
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
    maxBounds: SOUTH_AMERICA_BOUNDS,
    maxBoundsViscosity: 1,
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
      crossOrigin: "anonymous",
      attribution: basemapAttribution,
    });
    tiles.on("tileerror", () => { if (!tileWarningDismissed) $("tile-status").hidden = false; });
    tiles.addTo(map);
    basemapLayers.push(tiles);
  }
  map.fitBounds(AMAZONIA_BOUNDS, { padding: mobileLayout.matches ? [4, 4] : [20, 20] });
  function updateNavigationLimits() {
    const size = map.getSize();
    if (!size.x || !size.y) return;
    const minimum = map.getBoundsZoom(SOUTH_AMERICA_BOUNDS, true);
    if (Number.isFinite(minimum)) map.setMinZoom(Math.max(3, Math.min(18, minimum)));
    map.panInsideBounds(SOUTH_AMERICA_BOUNDS, { animate: false });
  }
  updateNavigationLimits();
  initLocationControl(map, L, $("locate-user"), $("location-status"), SOUTH_AMERICA_BOUNDS);
  initGeoPdfExport(map, $("export-geopdf"), $("geopdf-status"));
  const fires = initOperationalFires(map, L);
  const thermal = initThermalAnomaly(map, L, fires);
  const priority = initPriorityAreas(map, L, fires, () => {
    if (layersMobile.matches && mobileLayersOpen) finishMobileTransition(false);
  });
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
    mapArea.classList.toggle("layers-catalog-narrow", mapArea.classList.contains("layers-open") && map.getContainer().clientWidth < 470);
    const selectionBounds = fires.getSelectionBounds();
    const wasVisible = mobileLayout.matches && selectionBounds && map.getBounds().contains(selectionBounds);
    map.invalidateSize({ animate: false });
    updateNavigationLimits();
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
  let visibleAnomalyColors = new Set(DISTRIBUTION_LEGEND.map((item) => item.color));
  const cellSide = 25000;
  const cellColor = (values) => DISTRIBUTION_LEGEND[values.destacada ? 0 : 1].color;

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
      dismissedMapHint = null;
    },
    setEntries(entries, failed = false, blocked = false) {
      this.entries = entries;
      this.failed = failed;
      this.blocked = blocked;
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
      if (this.blocked) {
        showMapHint("Sem veredito: células não exibidas por qualidade ou base insuficiente.");
        return;
      }
      if (!this.entries) {
        showMapHint(this.failed ? "Dados de anomalia indisponíveis." : "Aguardando dados de anomalia.");
        return;
      }
      if (this.map.getZoom() < 6) {
        showMapHint("Aproxime o mapa para visualizar as células.");
        return;
      }
      const bounds = this.map.getBounds();
      const south = bounds.getSouth() - 0.5;
      const north = bounds.getNorth() + 0.5;
      const west = bounds.getWest() - 0.5;
      const east = bounds.getEast() + 0.5;
      let drawn = 0;
      context.globalAlpha = 0.78;
      for (const entry of this.entries) {
        if (entry.lat < south || entry.lat > north || entry.lon < west || entry.lon > east) continue;
        const color = cellColor(entry.values);
        if (!visibleAnomalyColors.has(color)) continue;
        const vertices = hexVertices(entry.q, entry.r, cellSide);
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
        showMapHint("Nenhuma célula visível nesta área e período.");
      } else {
        hint.hidden = true;
      }
    },
  });
  const hexLayer = new HexLayer();
  function applyAnalysisAppearance() {
    const shown = analysisVisible && analysisOpacity > 0;
    for (const pane of [map.getPane("firePane"), anomalyPane, map.getPane("thermalPane"), map.getPane("priorityPane")]) {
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
      else if (mode === "priority") priority.setCategoryVisible(categories.has("priority"));
      else if (mode === "anomaly") {
        visibleAnomalyColors = new Set(categories);
        if (selectedHex) {
          const values = lookup.get(`${selectedHex.q}_${selectedHex.r}`);
          if (values && !visibleAnomalyColors.has(cellColor(values))) clearSelection();
        }
        if (map.hasLayer(hexLayer)) hexLayer.schedule();
      }
    },
  });
  let lookup = new Map();
  let territorialData = null;

  function renderTerritorialDistribution() {
    const metricIds = ["current", "expected", "difference", "highlighted", "cells", "spots"];
    for (const id of metricIds) $(`distribution-territory-${id}`).textContent = "—";
    $("distribution-daily-values").replaceChildren();
    if (!territorialData) {
      $("distribution-territory-status").textContent = "Dados territoriais indisponíveis ou carregando.";
      $("distribution-daily-status").textContent = "Série diária indisponível ou carregando.";
      return;
    }
    const { resumo, territorial, celulas } = territorialData;
    const blocked = resumo.veredito === "sem_veredito";
    let current = 0;
    let expected = 0;
    let highlighted = 0;
    const daily = Array(30).fill(0);
    const highlightedCells = new Set();
    const spots = new Set();
    const cellMap = new Map(celulas.map((cell) => [`${cell.q}_${cell.r}`, cell]));
    for (const group of territorial.grupos) {
      if (!fires.matchesSelection(group.areas)) continue;
      current += group.atual;
      if (group.esperado !== null) expected += group.esperado;
      if (!blocked && group.destacada) {
        highlighted += group.atual;
        group.diarios.forEach((value, index) => { daily[index] += value; });
        const key = `${group.q}_${group.r}`;
        if (group.atual || group.esperado) {
          highlightedCells.add(key);
          spots.add(cellMap.get(key).id_mancha);
        }
      }
    }
    $("distribution-territory-current").textContent = number.format(current);
    $("distribution-territory-status").textContent = blocked
      ? "Contagem territorial disponível; referência e destaques indisponíveis porque não há veredito regional."
      : "Contagens aproximadas para a seleção territorial; classificação mantida para toda a região.";
    if (blocked) {
      $("distribution-daily-status").textContent = "Série de células destacadas indisponível: sem veredito regional nesta janela.";
      return;
    }
    $("distribution-territory-expected").textContent = number.format(expected);
    $("distribution-territory-difference").textContent = signed.format(current - expected);
    $("distribution-territory-highlighted").textContent = number.format(highlighted);
    $("distribution-territory-cells").textContent = number.format(highlightedCells.size);
    $("distribution-territory-spots").textContent = number.format(spots.size);
    const suspect = new Set(territorial.dias_sem_registros);
    $("distribution-daily-status").textContent = suspect.size
      ? `${suspect.size} dia(s) sem registros em toda a região; valores desses dias são desconhecidos.`
      : "Dias locais de Manaus, janela diária das 10h às 22h.";
    const table = document.createElement("table");
    const head = table.createTHead().insertRow();
    for (const label of ["Dia", "Focos nas células destacadas"]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = label;
      head.append(th);
    }
    const body = table.createTBody();
    const first = Date.parse(`${territorial.inicio_diario}T00:00:00Z`);
    daily.forEach((value, index) => {
      const day = new Date(first + index * 86400000).toISOString().slice(0, 10);
      const row = body.insertRow();
      row.insertCell().textContent = formatDate(day);
      row.insertCell().textContent = suspect.has(day) ? "Sem registros" : number.format(value);
    });
    $("distribution-daily-values").append(table);
  }
  fires.onSelectionChange(renderTerritorialDistribution);

  function validateTerritorial(data, days, cellMap) {
    const territorial = data.territorial;
    const end = Date.parse(`${data.resumo.periodo.fim}T00:00:00Z`);
    if (!territorial || !Array.isArray(territorial.grupos) ||
        !Array.isArray(territorial.dias_sem_registros) ||
        Date.parse(`${territorial.inicio_diario}T00:00:00Z`) !== end - 29 * 86400000) {
      throw new Error("Série territorial ou período diário inválido.");
    }
    const daily = Array(30).fill(0);
    let total = 0;
    let expected = 0;
    const coarseTotals = new Map();
    const kinds = ["estados", "municipios", "ucs", "tis"];
    for (const group of territorial.grupos) {
      if (!group) throw new Error("Registro territorial inválido.");
      const cell = cellMap.get(`${group.q}_${group.r}`);
      if (!Number.isSafeInteger(group.q) || !Number.isSafeInteger(group.r) ||
          !Number.isSafeInteger(group.atual) || group.atual < 0 ||
          !(group.esperado === null || (Number.isFinite(group.esperado) && group.esperado >= 0)) ||
          (data.resumo.n === 0) !== (group.esperado === null) ||
          typeof group.destacada !== "boolean" ||
          group.destacada !== Boolean(cell?.destacada) ||
          (group.destacada && !Number.isSafeInteger(cell.id_mancha)) ||
          !group.areas || kinds.some((kind) => !Array.isArray(group.areas[kind]) ||
            group.areas[kind].some((id) => typeof id !== "string") ||
            new Set(group.areas[kind]).size !== group.areas[kind].length) ||
          !Array.isArray(group.diarios) || group.diarios.length !== 30 ||
          group.diarios.some((value) => !Number.isSafeInteger(value) || value < 0) ||
          group.diarios.slice(-days).reduce((sum, value) => sum + value, 0) !== group.atual) {
        throw new Error("Registro territorial inválido.");
      }
      total += group.atual;
      expected += group.esperado || 0;
      const key = `${group.q}_${group.r}`;
      const sums = coarseTotals.get(key) || { current: 0, expected: 0 };
      sums.current += group.atual;
      sums.expected += group.esperado || 0;
      coarseTotals.set(key, sums);
      group.diarios.forEach((value, index) => { daily[index] += value; });
    }
    const current = data.resumo.totais_por_ano[data.resumo.periodo.fim.slice(0, 4)];
    if (total !== current || (data.resumo.n && Math.abs(expected - current) > Math.max(0.01, current * 1e-8))) {
      throw new Error("Contagens territoriais inconsistentes com a análise regional.");
    }
    for (const [key, sums] of coarseTotals) {
      const cell = cellMap.get(key);
      if (sums.current !== (cell?.atual || 0) ||
          Math.abs(sums.expected - (cell?.esperado || 0)) > Math.max(0.01, sums.expected * 1e-8)) {
        throw new Error("Dados territoriais inconsistentes com as células regionais.");
      }
    }
    const daysWithoutRecords = daily.flatMap((value, index) => value === 0
      ? [new Date(end - (29 - index) * 86400000).toISOString().slice(0, 10)] : []);
    if (JSON.stringify(daysWithoutRecords) !== JSON.stringify(territorial.dias_sem_registros)) {
      throw new Error("Dias sem registros inconsistentes na série territorial.");
    }
  }

  function clearSelection() {
    selectedHex = null;
    if (map.hasLayer(hexLayer)) hexLayer.schedule();
    $("selection").hidden = true;
    $("selection-empty").hidden = false;
    $("selection-empty").textContent = "Selecione uma célula colorida no mapa.";
  }

  function hexAtLocation(latlng) {
    if (map.getZoom() < 6) return null;
    const [x, y] = projection.inverse([latlng.lng, latlng.lat]);
    const [q, r] = hexAt(x, y, cellSide);
    const id = `${q}_${r}`;
    const values = lookup.get(id);
    return values && visibleAnomalyColors.has(cellColor(values)) ? { id, values, q, r } : null;
  }

  function selectHex({ id, values, q, r }) {
    selectedHex = { q, r };
    hexLayer.schedule();
    $("hex-id").textContent = id;
    $("metric-current").textContent = number.format(values.atual);
    $("metric-mean").textContent = values.esperado === null ? "Indisponível" : number.format(values.esperado);
    $("metric-difference").textContent = values.excesso === null ? "Indisponível" : signed.format(values.excesso);
    $("metric-percent").textContent = values.destacada ? "Excesso destacado" : "Demais células";
    $("selection-empty").hidden = true;
    $("selection").hidden = false;
  }

  prioritizeHexClicks(map, () => analysisVisible && analysisOpacity > 0 && map.hasLayer(hexLayer), hexAtLocation, selectHex, () => {
    clearSelection();
    $("selection-empty").textContent = map.getZoom() < 6 ?
      "Aproxime mais o mapa para visualizar e selecionar uma célula." :
      "Nenhuma célula colorida neste ponto.";
  });

  async function loadPeriod(days) {
    if (activeRequest) activeRequest.abort();
    const request = new AbortController();
    activeRequest = request;
    territorialData = null;
    fires.setDistributionData(null);
    renderTerritorialDistribution();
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
    $("distribution-years").textContent = "Anos usados e excluídos: aguardando dados.";
    $("distribution-verdict").textContent = "Carregando…";
    for (const id of ["distribution-d", "distribution-raw", "distribution-rank"]) $(id).textContent = "—";
    $("distribution-reason").textContent = "";
    $("load-status").classList.remove("error");
    $("load-status").textContent = "Carregando dados do INPE…";
    try {
      const response = await fetch(`./data/live/distribuicao_focos_${days}d.json`, {
        cache: "no-store",
        signal: request.signal,
      });
      if (!response.ok) throw new Error(`Dados indisponíveis (HTTP ${response.status}).`);
      const data = await response.json();
      validateData(data, days);
      const summary = data.resumo;
      const entries = [];
      const nextLookup = new Map();
      for (const values of data.celulas) {
        if (!values || !Number.isSafeInteger(values.q) || !Number.isSafeInteger(values.r) ||
            !Number.isSafeInteger(values.atual) || values.atual < 0 ||
            ![values.esperado, values.excesso].every((value) => value === null || Number.isFinite(value)) ||
            (values.esperado !== null && values.esperado < 0) ||
            typeof values.destacada !== "boolean" ||
            (values.destacada && (values.esperado === null || values.excesso === null)) ||
            !(values.id_mancha === null || (Number.isSafeInteger(values.id_mancha) && values.id_mancha > 0))) {
          throw new Error("Registro de célula inválido nos dados publicados.");
        }
        const { q, r } = values;
        const id = `${q}_${r}`;
        if (nextLookup.has(id)) throw new Error("Célula duplicada nos dados publicados.");
        const [lon, lat] = projection.forward(hexCenter(q, r, cellSide));
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new Error("Erro na projeção da grade.");
        entries.push({ q, r, lon, lat, values });
        nextLookup.set(id, values);
      }
      validateTerritorial(data, days, nextLookup);
      if (request !== activeRequest) return;
      const blocked = summary.veredito === "sem_veredito";
      lookup = blocked ? new Map() : nextLookup;
      hexLayer.setEntries(blocked ? [] : entries, false, blocked);
      currentPeriod = { start: summary.periodo.inicio, end: summary.periodo.fim, timezone: summary.periodo.timezone };
      renderPeriod();
      const verdicts = { tipica: "Típica", pouco_comum: "Pouco comum", atipica: "Atípica", sem_veredito: "Sem veredito" };
      $("distribution-verdict").textContent = verdicts[summary.veredito];
      const percent = (value) => value === null ? "Indisponível" : `${number.format(value * 100)}%`;
      $("distribution-d").textContent = percent(summary.d);
      $("distribution-raw").textContent = percent(summary.d_bruto);
      $("distribution-rank").textContent = summary.k === null ? "Indisponível" : `${summary.k}/${summary.n} anos`;
      const explanations = {
        total_atual_abaixo_do_minimo: "menos de 500 focos no período atual",
        dias_sem_focos_no_periodo_atual: "há dias sem registros do sensor no território",
        menos_de_cinco_anos_validos: "menos de cinco anos históricos válidos",
        dias_sem_focos_no_territorio: "dias sem registros no território",
        total_abaixo_do_minimo: "menos de 500 focos",
        cobertura_utc_incompleta: "cobertura UTC incompleta",
      };
      const currentDays = summary.dias_sem_focos_no_territorio[summary.periodo.fim.slice(0, 4)] || [];
      if (!Array.isArray(currentDays)) throw new Error("Dias sem registros inválidos.");
      const daysNote = currentDays.length ? ` Dias sem registros: ${currentDays.map(formatDate).join(", ")}.` : "";
      $("distribution-reason").textContent = blocked
        ? `Sem veredito: ${summary.motivos_sem_veredito.map((reason) => explanations[reason] || reason).join("; ")}.${daysNote} Os valores de D, se disponíveis, são apenas diagnósticos; as células não são exibidas.`
        : "Resultado exploratório: a classificação não é uma probabilidade.";
      const total = summary.totais_por_ano[summary.periodo.fim.slice(0, 4)];
      if (!Number.isSafeInteger(total) || total < 0) throw new Error("Total atual inválido.");
      $("load-status").textContent = blocked
        ? `${number.format(total)} focos. Células não exibidas para este período.`
        : `${number.format(total)} focos; ${number.format(entries.length)} células com focos atuais ou históricos.`;
      $("baseline-label").textContent = `Referência: ${summary.n}/10 anos disponíveis e válidos`;
      $("sensor-label").textContent = "NPP-375 até 2019; NOAA-20 desde 2020";
      const excluded = Object.entries(summary.anos_excluidos)
        .map(([year, reasons]) => `${year} (${reasons.map((reason) => explanations[reason] || reason).join(", ")})`).join("; ");
      $("distribution-years").textContent = `Anos usados: ${summary.anos_validos.join(", ") || "nenhum"}. Excluídos: ${excluded || "nenhum"}.`;
      territorialData = data;
      fires.setDistributionData(data);
      renderTerritorialDistribution();
    } catch (error) {
      if (error.name === "AbortError" || request !== activeRequest) return;
      $("period-label").textContent = "Indisponível";
      $("load-status").classList.add("error");
      $("load-status").textContent = `Não foi possível carregar os dados: ${error.message}`;
      $("baseline-label").textContent = "Referência histórica indisponível";
      $("sensor-label").textContent = "Verifique a atualização dos dados.";
      $("distribution-verdict").textContent = "Indisponível";
      $("distribution-years").textContent = "Anos usados e excluídos indisponíveis.";
      $("distribution-reason").textContent = "";
      for (const id of ["distribution-d", "distribution-raw", "distribution-rank"]) $(id).textContent = "—";
      currentPeriod = null;
      lookup = new Map();
      clearSelection();
      hexLayer.setEntries(null, true);
    }
  }
  for (const button of buttons) button.addEventListener("click", () => loadPeriod(Number(button.dataset.days)));
  let anomalyLoaded = false;
  for (const mode of ["fires", "anomaly", "thermal", "priority"]) {
    $(`mode-${mode}`).addEventListener("click", () => {
      const anomaly = mode === "anomaly";
      const thermalMode = mode === "thermal";
      const priorityMode = mode === "priority";
      $("fire-panel").hidden = mode !== "fires";
      $("anomaly-panel").hidden = !anomaly;
      $("thermal-panel").hidden = !thermalMode;
      $("priority-panel").hidden = !priorityMode;
      const statistics = $("territory-statistics");
      if (thermalMode) $("thermal-panel").insertBefore(statistics, $("thermal-count-section"));
      else if (anomaly) $("anomaly-panel").insertBefore(statistics, $("distribution-territory-heading").closest("section"));
      else if (priorityMode) $("priority-panel").insertBefore(statistics, $("priority-list-heading").closest("section"));
      else $("fire-panel").insertBefore(statistics, $("trend-heading").closest("section"));
      $("thermal-territory-legend").hidden = !thermalMode;
      $("thermal-territory-info").hidden = !thermalMode;
      $("fire-territory-info").hidden = mode !== "fires";
      $("distribution-territory-info").hidden = !anomaly;
      $("priority-territory-info").hidden = !priorityMode;
      $("fire-map-legend").hidden = mode !== "fires";
      $("anomaly-map-legend").hidden = !anomaly;
      $("thermal-map-legend").hidden = !thermalMode;
      $("priority-map-legend").hidden = !priorityMode;
      for (const name of ["fires", "anomaly", "thermal", "priority"]) {
        const active = name === mode;
        $(`mode-${name}`).classList.toggle("active", active);
        $(`mode-${name}`).setAttribute("aria-pressed", String(active));
      }
      fires.setMode(mode);
      thermal.setVisible(thermalMode);
      priority.setVisible(priorityMode);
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
