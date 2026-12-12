import { GOES_LAYERS, GoesTimelineController } from "./goes19-player.js?v=14";
import { createSentinelLayer } from "./sentinel2-layer.js?v=3";
import { formatDateTime, getTimeZone, onTimeZoneChange } from "./time-zone.js";
import { FIRE_AGE_BANDS } from "./fire-age.js?v=2";
import { DISTRIBUTION_LEGEND } from "./grid.js?v=3";
import { createWindLayer, fetchWindForecast, WIND_LEGEND } from "./wind-layer.js?v=4";
import { dailyCenterTile, dailyTileUrl, latestDailyAtCenter, latestDailyDate } from "./gibs-daily.js?v=2";

const OSM_CREDIT = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> (openstreetmap.org/copyright)';
const dailyProducts = [
  { id: "modis-aqua", name: "MODIS · Aqua", layerId: "MODIS_Aqua_CorrectedReflectance_TrueColor" },
  { id: "viirs-noaa20", name: "VIIRS · NOAA-20", layerId: "VIIRS_NOAA20_CorrectedReflectance_TrueColor" },
  { id: "viirs-noaa21", name: "VIIRS · NOAA-21", layerId: "VIIRS_NOAA21_CorrectedReflectance_TrueColor" },
];
const dailyIds = dailyProducts.map((item) => item.layerId);
export const layerDefinitions = [
  { id: "esri-imagery", name: "Esri · Imagem de satélite", category: "basemaps", color: "#77a879", raster: true,
    tileServices: [{ path: "World_Imagery", attribution: "Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community" }],
    description: "Imagem de satélite e fotografias aéreas Esri World Imagery. A data e a resolução variam conforme o local; não representa necessariamente condições atuais." },
  { id: "esri-streets", name: "Esri · Mapa de ruas", category: "basemaps", color: "#d9b680", raster: true,
    tileServices: [{ path: "World_Street_Map", attribution: `Sources: Esri, HERE, Garmin, USGS, Intermap, INCREMENT P, NRCan, Esri Japan, METI, Esri China (Hong Kong), Esri Korea, Esri (Thailand), NGCC, ${OSM_CREDIT}, and the GIS User Community` }],
    description: "Mapa de ruas Esri World Street Map, com estradas, localidades e outros elementos de referência. A cobertura e o nível de detalhe variam conforme o local." },
  { id: "esri-reference", name: "Esri · Vias e rótulos", category: "basemaps", color: "#e5d6a5", raster: true,
    tileServices: [
      { path: "Reference/World_Transportation", attribution: `Esri, HERE, Garmin, ${OSM_CREDIT}` },
      { path: "Reference/World_Boundaries_and_Places", attribution: `Esri, HERE, Garmin, ${OSM_CREDIT}, and the GIS User Community` },
    ],
    description: "Sobreposição transparente de vias, limites e nomes da Esri. Adicione sobre a imagem de satélite e ajuste a ordem das camadas se necessário." },
  { id: "tis", name: "Terras indígenas", category: "vector", color: "#d99b53", path: "./data/live/limites_tis.geojson",
    description: "Limites de terras indígenas exibidos como referência cartográfica, sem alterar recortes ou estatísticas." },
  { id: "ucs", name: "Unidades de conservação", category: "vector", color: "#65b783", composite: true, path: "./data/live/limites_ucs.geojson",
    description: "Limites de unidades de conservação por esfera federal, estadual ou municipal. A seleção das esferas afeta apenas o mapa de referência." },
  { id: "municipios", name: "Limites municipais", category: "vector", color: "#8aa8c2", path: "./data/live/limites_municipios.geojson",
    description: "Limites municipais exibidos como referência cartográfica, sem alterar recortes ou estatísticas." },
  { id: "sentinel2", name: "Sentinel-2 · imagem recente", category: "satellite", color: "#629f76", raster: true, sentinel: true,
    description: "Cor natural Sentinel-2 L2A, 10 m, com a cena mais recente por quadrícula nos últimos 90 dias e até 20% de nuvens por cena. O limite é calculado para a cena inteira e não garante céu limpo no centro; pode haver lacunas. Independente do player temporal; disponível até a escala aproximada de 1:1.500.000 (96 dpi)." },
  ...dailyProducts.map((item) => ({ ...item, category: "satellite", color: "#629f76", raster: true, daily: true,
    description: "Refletância corrigida em cores naturais, resolução aproximada de 250 m, NASA GIBS. Busca imagem no centro do mapa na data global mais recente e nos sete dias anteriores. A verificação estima cobertura por pixels não pretos e pode falhar em áreas naturalmente escuras. Outras áreas podem ter lacunas ou nuvens. Não é uma imagem em tempo real; independente do player GOES." })),
  { id: "vento", name: "Vento a 10 m", category: "weather", color: "#62bad1", raster: true, wind: "10m",
    description: "Previsão de vento a 10 m acima do solo, GFS/NOAA, para a América do Sul e entorno. Grade publicada de 0,25°, amostrada a 1°, a cada 3 horas. As partículas não representam trajetórias de fumaça nem previsão de propagação do fogo." },
  { id: "vento-850", name: "Vento em 850 hPa", category: "weather", color: "#62bad1", raster: true, wind: "850hpa",
    description: "Previsão de vento GFS/NOAA em 850 hPa, aproximadamente 1,5 km acima do nível do mar; a altura varia com a pressão e o terreno. Grade publicada de 0,25°, amostrada a 1°, a cada 3 horas. As partículas não representam trajetórias reais de fumaça." },
  ...GOES_LAYERS.map((entry) => ({ ...entry, category: entry.id === "goes19-band13" ? "weather" : "nrt" })),
];
const catalogCategories = [
  { id: "basemaps", name: "Bases cartográficas" },
  { id: "vector", name: "Vetoriais" },
  { id: "nrt", name: "Imagens NRT" },
  { id: "weather", name: "Meteorologia" },
  { id: "satellite", name: "Imagens de satélite" },
];
const catalogIllustrations = {
  "esri-imagery": '<svg viewBox="0 0 100 60" aria-hidden="true"><rect x="2" y="2" width="96" height="56" rx="4" fill="#294936" stroke="none"/><path d="M4 48 27 16 42 27 58 8 96 37 96 57H4Z" fill="#5b7650" stroke="none"/><path d="M3 19C26 22 38 53 62 47S85 20 97 23" stroke="#88b9c3" stroke-width="5"/></svg>',
  "esri-streets": '<svg viewBox="0 0 100 60" aria-hidden="true"><rect x="2" y="2" width="96" height="56" rx="4" fill="#ddd7c3" stroke="none"/><path d="M0 39 100 13M20 0l38 60M3 12l83 48M72 0 37 60" stroke="#fff9e6" stroke-width="5"/><path d="M0 39 100 13M20 0l38 60" stroke="#cead79" stroke-width="1"/></svg>',
  "esri-reference": '<svg viewBox="0 0 100 60" aria-hidden="true"><rect x="2" y="2" width="96" height="56" rx="4" fill="#344c3e" stroke="none"/><path d="M0 42 100 13M16 0l40 60M4 15l78 45" stroke="#f4d899" stroke-width="2"/><path d="M20 19h12M60 30h18M42 45h10" stroke="#fff" stroke-width="3"/></svg>',
  vector: '<svg viewBox="0 0 100 60" aria-hidden="true"><path d="M5 42 21 18 40 23 54 8 77 17 95 39 82 53 60 47 44 55 27 43Z M21 18l6 25m13-20 4 32m10-47 6 39m17-30-5 32" /></svg>',
  nrt: '<svg viewBox="0 0 100 60" aria-hidden="true"><circle cx="50" cy="30" r="20" /><path d="M30 30h40M50 10c-12 11-12 29 0 40M50 10c12 11 12 29 0 40M10 46c20-17 60-30 80-31" /></svg>',
  weather: '<svg viewBox="0 0 100 60" aria-hidden="true"><path d="M10 22h48c12 0 12-15 2-15-6 0-9 4-9 8M7 31h72c14 0 14-16 2-16-6 0-9 4-9 7M14 40h45c11 0 11 13 1 13-6 0-8-4-8-7" /></svg>',
  satellite: '<svg viewBox="0 0 100 60" aria-hidden="true"><path d="m18 45 21-25 16 15 13-13 15 23H18Zm29-26 8 8m-15 14 8-8m19-20 6-5m-2 12 8-2" /><circle cx="28" cy="17" r="5" /></svg>',
};
const catalogThumbnails = {
  ...Object.fromEntries(layerDefinitions.filter((entry) => entry.id !== "sentinel2")
    .map((entry) => [entry.id, new URL(`../img/catalog-${entry.id}.png`, import.meta.url).href])),
  sentinel2: new URL("../img/sentinel2-thumbnail.jpg", import.meta.url).href,
};
export const ucSpheres = [
  { name: "Federal", color: "#65b783" },
  { name: "Estadual", color: "#50a866" },
  { name: "Municipal", color: "#a2ca82" },
];
const territorialLegends = {
  fires: FIRE_AGE_BANDS.map(({ key, label }) => ({ id: key, name: label, color: `var(--fire-${key})` })),
  anomaly: DISTRIBUTION_LEGEND.map(({ color, label }) => ({ id: color, name: label, color })),
  thermal: [
    { id: "active", name: "Ativa na hora mais recente", color: "var(--brand-highlight)" },
    { id: "inactive", name: "Sem detecção na hora mais recente", color: "#94a3b8" },
  ],
  priority: [
    { id: "priority", name: "Perímetro de atenção", color: "#d89047" },
  ],
};

export function initLayersManager(map, L, basemapLayers, territorialLayer) {
  const panel = document.getElementById("layers-panel");
  const addButton = document.getElementById("layers-add");
  const catalog = document.getElementById("layers-catalog");
  const closeButton = document.getElementById("layers-catalog-close");
  const mobileLayout = window.matchMedia("(max-width: 800px)");
  const search = document.getElementById("layers-search");
  const catalogItems = document.getElementById("layers-catalog-items");
  const emptySearch = document.getElementById("layers-search-empty");
  const list = document.getElementById("layers-list");
  const status = document.getElementById("layers-status");
  const catalogStatus = document.getElementById("layers-catalog-status");
  const mapLegendTabs = document.getElementById("map-legend-tabs");
  const mapLegendContent = document.getElementById("map-legend-content");
  const territorialMapLegends = document.getElementById("territorial-map-legends");
  const layerMapLegend = document.getElementById("layer-map-legend");
  const mapLegendVisibility = document.getElementById("map-legend-visibility");
  const definitions = layerDefinitions.map((definition) => ({ ...definition }));
  const categories = catalogCategories.map((category) => {
    const details = document.createElement("details");
    details.open = true;
    details.dataset.category = category.id;
    const summary = document.createElement("summary");
    summary.textContent = category.name;
    const items = document.createElement("div");
    items.className = "layers-catalog-items";
    details.append(summary, items);
    catalogItems.append(details);
    return { ...category, details, items };
  });
  let openBeforeSearch = null;
  const active = [];
  const territorial = { id: "territorial", name: "Inteligência territorial", color: "#ff5252", visible: true, opacity: 100, lastOpacity: 100,
    description: "Visualização da análise selecionada no painel territorial. Os filtros da legenda afetam apenas o mapa, sem alterar limites, contagens ou estatísticas." };
  let territorialMode = "fires";
  const territorialVisible = Object.fromEntries(Object.entries(territorialLegends).map(([mode, entries]) =>
    [mode, new Set(entries.map((entry) => entry.id))]));
  const fireLegendButtons = territorialMapLegends.querySelectorAll(".fire-legend [data-fire-band]");
  const priorityLegendButton = document.getElementById("priority-legend-toggle");
  function toggleTerritorialCategory(mode, id) {
    const selected = territorialVisible[mode];
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    const pressed = String(selected.has(id));
    if (mode === "fires") {
      for (const button of fireLegendButtons) {
        if (button.dataset.fireBand === id) button.setAttribute("aria-pressed", pressed);
      }
    }
    if (mode === "priority" && priorityLegendButton) priorityLegendButton.setAttribute("aria-pressed", pressed);
    if (territorialMode === mode) {
      for (const button of list.querySelectorAll(".layer-card[data-layer-id=\"territorial\"] [data-category-id]")) {
        if (button.dataset.categoryId === id) button.setAttribute("aria-pressed", pressed);
      }
    }
    territorialLayer.setVisibleCategories(mode, selected);
  }
  for (const button of fireLegendButtons) {
    button.addEventListener("click", () => toggleTerritorialCategory("fires", button.dataset.fireBand));
  }
  if (priorityLegendButton) priorityLegendButton.addEventListener("click", () => toggleTerritorialCategory("priority", "priority"));
  const basemap = { id: "basemap", name: "Cartográfico escuro", color: "#20242a", visible: true, opacity: 100, lastOpacity: 100,
    description: "Mapa cartográfico escuro usado como fundo de referência. Sua visibilidade e opacidade podem ser ajustadas." };
  let dragged = null;
  let goes = null;
  let selectedLegend = territorial.id;
  const sentinel = definitions.find((entry) => entry.sentinel);
  const windEntries = definitions.filter((entry) => entry.wind);
  let dailyRefresh = null;

  function renderDailyStatus(entry) {
    if (entry.dailyStatusNode) entry.dailyStatusNode.textContent = entry.dailyStatus || "Consultando NASA GIBS…";
  }

  function cancelDaily(entry) {
    entry.dailyRequest?.abort();
    entry.dailyRequest = null;
  }

  async function findDaily(entry, center, signal) {
    const globalDate = await latestDailyDate(entry.layerId, dailyIds);
    const date = await latestDailyAtCenter(entry.layerId, globalDate, center, signal);
    if (!date) throw new Error("Nenhuma imagem detectada no centro na data mais recente ou nos sete dias anteriores.");
    return date;
  }

  function dailyStatus(date) {
    return `Data NASA no centro: ${date.split("-").reverse().join("/")} (UTC). Cobertura estimada por pixels; outras áreas podem ter lacunas.`;
  }

  async function refreshDaily(entry) {
    cancelDaily(entry);
    const controller = new AbortController();
    entry.dailyRequest = controller;
    const center = dailyCenterTile(map);
    entry.dailyStatus = "Verificando imagem NASA no centro; a data anterior pode não cobrir este ponto.";
    renderDailyStatus(entry);
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const date = await findDaily(entry, center, controller.signal);
      if (entry.dailyRequest !== controller || !active.includes(entry) || !entry.visible) return;
      if (date !== entry.dailyDate) {
        entry.dailyDate = date;
        entry.tiles[0].setUrl(dailyTileUrl(entry.layerId, date));
      }
      entry.layer.addLayer(entry.tiles[0]);
      entry.dailyStatus = dailyStatus(date);
      renderDailyStatus(entry);
    } catch (error) {
      if (entry.dailyRequest !== controller || !active.includes(entry) || !entry.visible) return;
      console.error(`Erro ao atualizar ${entry.name}:`, error);
      entry.layer.removeLayer(entry.tiles[0]);
      entry.dailyStatus = controller.signal.aborted
        ? "Tempo esgotado ao verificar imagem NASA no centro."
        : `Imagem indisponível no centro: ${error.message}`;
      renderDailyStatus(entry);
      setStatus(`${entry.name}: ${entry.dailyStatus}`, true);
    } finally {
      clearTimeout(timeout);
      if (entry.dailyRequest === controller) entry.dailyRequest = null;
    }
  }

  function renderMapLegends(focus = false) {
    const entries = [territorial, ...active];
    if (!entries.some((entry) => entry.id === selectedLegend)) selectedLegend = territorial.id;
    const selected = entries.find((entry) => entry.id === selectedLegend);
    mapLegendTabs.hidden = active.length === 0;
    mapLegendTabs.replaceChildren();
    entries.forEach((entry, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.id = `map-legend-tab-${entry.id}`;
      button.dataset.layerId = entry.id;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", "map-legend-content");
      button.setAttribute("aria-selected", String(entry === selected));
      button.tabIndex = entry === selected ? 0 : -1;
      button.textContent = entry.name;
      const select = (next) => {
        selectedLegend = next.id;
        renderMapLegends(true);
      };
      button.addEventListener("click", () => select(entry));
      button.addEventListener("keydown", (event) => {
        let next;
        if (event.key === "ArrowRight") next = (index + 1) % entries.length;
        else if (event.key === "ArrowLeft") next = (index + entries.length - 1) % entries.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = entries.length - 1;
        else return;
        event.preventDefault();
        select(entries[next]);
      });
      mapLegendTabs.append(button);
    });
    mapLegendContent.setAttribute("aria-label", `Legenda de ${selected.name}`);
    if (active.length) mapLegendContent.setAttribute("aria-labelledby", `map-legend-tab-${selected.id}`);
    else mapLegendContent.removeAttribute("aria-labelledby");
    territorialMapLegends.hidden = selected !== territorial;
    layerMapLegend.hidden = selected === territorial;
    layerMapLegend.replaceChildren();
    mapLegendVisibility.hidden = selected.visible;
    if (selected !== territorial) {
      const card = list.querySelector(`[data-layer-id="${selected.id}"]`);
      const existing = card.querySelector(".band13-legend, .firetemp-legend, .wind-legend");
      const heading = document.createElement("h2");
      heading.className = "map-layer-legend-heading";
      const title = document.createElement("span");
      title.textContent = existing?.querySelector("strong")?.textContent ||
        (selected.wind ? `Velocidade do ${selected.name.toLocaleLowerCase("pt-BR")} · m/s` : selected.name);
      const hint = document.createElement("span");
      hint.className = "map-layer-legend-hint";
      hint.setAttribute("aria-hidden", "true");
      hint.textContent = "Deslize →";
      heading.append(title, hint);
      const content = document.createElement("div");
      content.className = "map-layer-legend-content";
      content.tabIndex = 0;
      content.setAttribute("role", "region");
      content.setAttribute("aria-label", `Legenda de ${selected.name}. Deslize ou use as setas para visualizar todo o conteúdo.`);
      if (existing) {
        if (selected.wind) {
          const label = document.createElement("p");
          label.textContent = "As partículas ilustram direção e velocidade relativa, não trajetórias reais de fumaça.";
          content.append(existing.cloneNode(true), label);
        } else if (selected.id === "goes19-band13") {
          heading.classList.add("map-layer-legend-band13-heading");
          const note = document.createElement("span");
          note.className = "map-layer-legend-band13-note";
          note.textContent = existing.querySelector("p").textContent;
          note.tabIndex = 0;
          note.setAttribute("role", "region");
          note.setAttribute("aria-label", `${note.textContent} Deslize ou use as setas para visualizar todo o aviso.`);
          note.title = "Deslize ou use as setas para ler o aviso completo.";
          heading.insertBefore(note, hint);
          const scale = document.createElement("a");
          scale.className = "map-layer-legend-scale";
          const image = existing.querySelector("img");
          scale.href = image.src;
          scale.target = "_blank";
          scale.rel = "noopener noreferrer";
          scale.setAttribute("aria-label", "Abrir escala de temperatura de brilho em tamanho maior");
          scale.title = "Abrir escala em tamanho maior";
          scale.append(image.cloneNode(true));
          hint.textContent = "Clique na escala para ampliar";
          content.append(scale);
        } else {
          const legend = existing.cloneNode(true);
          legend.querySelector("strong").remove();
          legend.removeAttribute("tabindex");
          legend.removeAttribute("role");
          legend.removeAttribute("aria-label");
          content.append(legend);
        }
      } else if (selected.category === "vector") {
        const items = document.createElement("div");
        items.className = "map-layer-legend-items";
        const marks = selected.id === "ucs" ? ucSpheres : [{ name: selected.name, color: selected.color }];
        for (const mark of marks) {
          const item = document.createElement("span");
          const symbol = document.createElement("i");
          symbol.style.backgroundColor = mark.color;
          symbol.setAttribute("aria-hidden", "true");
          const hidden = selected.id === "ucs" && !selected.spheres.has(mark.name);
          item.append(symbol, document.createTextNode(`${mark.name}${hidden ? " · oculta" : ""}`));
          items.append(item);
        }
        content.append(items);
      } else {
        const description = document.createElement("p");
        description.textContent = selected.description;
        content.append(description);
      }
      layerMapLegend.append(heading, content);
    }
    if (focus) {
      const tab = mapLegendTabs.querySelector('[aria-selected="true"]');
      tab.focus({ preventScroll: true });
      tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  function renderSentinelCenter() {
    if (!sentinel.centerNode) return;
    const state = sentinel.centerState;
    if (state?.date != null) {
      const time = formatDateTime(state.date, {
        day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
        second: "2-digit", timeZoneName: "shortOffset",
      });
      sentinel.centerNode.textContent = `Centro do mapa: ${time} (${getTimeZone()}).`;
    } else {
      sentinel.centerNode.textContent = `Centro do mapa: ${state?.message || "Aguardando imagem."}`;
    }
  }
  onTimeZoneChange(renderSentinelCenter);
  onTimeZoneChange(() => windEntries.forEach(renderWindControls));

  function renderWindControls(entry) {
    if (!entry.controls || !entry.layer) return;
    const { forecast, index } = entry.layer;
    entry.controls.range.max = String(forecast.frames.length - 1);
    entry.controls.range.value = String(index);
    entry.controls.time.textContent = `Válido em ${formatDateTime(forecast.frames[index].time)} (${getTimeZone()}).`;
    entry.controls.range.setAttribute("aria-valuetext", entry.controls.time.textContent);
    entry.controls.cycle.textContent = forecast.runAt == null
      ? `Arquivo gerado em ${formatDateTime(forecast.fetchedAt)} (${getTimeZone()}); ciclo não informado.`
      : `Ciclo GFS: ${formatDateTime(forecast.runAt)} (${getTimeZone()}).`;
    const warning = entry.warning || forecast.warning || (Date.now() - forecast.fetchedAt > 2 * 60 * 60 * 1000
      ? "Previsão sem atualização há mais de 2 horas."
      : forecast.runAt != null && Date.now() - forecast.runAt > 12 * 60 * 60 * 1000
        ? "O ciclo GFS tem mais de 12 horas." : "");
    entry.controls.warning.textContent = warning;
    entry.controls.warning.hidden = !warning;
  }

  function setStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle("error", error);
    catalogStatus.textContent = message;
    catalogStatus.classList.toggle("error", error);
  }

  function normalized(value) {
    return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR");
  }

  const mapArea = document.querySelector(".map-area");
  const catalogMapObserver = new ResizeObserver(updateMobileCatalogPosition);

  function updateMobileCatalogPosition() {
    catalog.style.setProperty("--catalog-top", `${Math.max(0, mapArea.getBoundingClientRect().bottom)}px`);
  }

  function setCatalogOpen(open, returnFocus = true) {
    if (open && mobileLayout.matches) {
      document.body.append(catalog);
      updateMobileCatalogPosition();
      catalogMapObserver.observe(mapArea);
      window.addEventListener("scroll", updateMobileCatalogPosition, { passive: true });
      window.addEventListener("resize", updateMobileCatalogPosition);
    } else if (!open) {
      catalogMapObserver.disconnect();
      window.removeEventListener("scroll", updateMobileCatalogPosition);
      window.removeEventListener("resize", updateMobileCatalogPosition);
      catalog.style.removeProperty("--catalog-top");
      if (catalog.parentElement !== panel) panel.append(catalog);
    }
    catalog.hidden = !open;
    panel.classList.toggle("catalog-open", open);
    addButton.setAttribute("aria-expanded", String(open));
    if (open && mobileLayout.matches) closeButton.focus({ preventScroll: true });
    else if (open) search.focus();
    else if (returnFocus) addButton.focus();
  }

  function iconButton(symbol, label) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "layers-icon-button";
    button.textContent = symbol;
    button.setAttribute("aria-label", label);
    button.title = label;
    return button;
  }

  function applyOpacity(entry) {
    const opacity = entry.opacity / 100;
    if (entry === territorial) {
      territorialLayer.setOpacity(opacity);
    } else if (entry === basemap) {
      for (const layer of basemapLayers) layer.setOpacity(opacity);
    } else if (entry.tileServices || entry.daily) {
      for (const tile of entry.tiles) tile.setOpacity(opacity);
    } else if (entry.sentinel || entry.wind) {
      entry.layer.setOpacity(opacity);
    } else if (entry.raster) {
      if (entry.currentTile) entry.currentTile.setOpacity(opacity);
      if (entry.pendingTile && entry.pendingTile !== entry.currentTile && entry.pendingVisible) entry.pendingTile.setOpacity(opacity);
    } else if (entry.id === "ucs") {
      entry.layer.setStyle((feature) => ucStyle(entry, feature));
    } else {
      entry.layer.setStyle({ opacity, fillOpacity: opacity * 0.12 });
    }
  }

  function ucStyle(entry, feature) {
    const sphere = entry.sphereById.get(String(feature.properties.area_id));
    const color = ucSpheres.find((item) => item.name === sphere).color;
    const opacity = entry.spheres.has(sphere) ? entry.opacity / 100 : 0;
    return { color, fillColor: color, weight: 1, opacity, fillOpacity: opacity * 0.12 };
  }

  async function fetchJSON(path) {
    const response = await fetch(path, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  function applyOrder() {
    active.forEach((entry, index) => {
      entry.pane.style.zIndex = String((entry.raster ? 350 : 430) - index);
    });
  }

  function renderCatalog() {
    const focusedId = document.activeElement.closest(".layers-catalog-item")?.dataset.layerId;
    const query = normalized(search.value.trim());
    if (query && !openBeforeSearch) {
      openBeforeSearch = categories.map((category) => category.details.open);
    } else if (!query && openBeforeSearch) {
      categories.forEach((category, index) => { category.details.open = openBeforeSearch[index]; });
      openBeforeSearch = null;
    }
    let matches = 0;
    for (const category of categories) {
      category.items.replaceChildren();
      const entries = definitions.filter((entry) => entry.category === category.id &&
        (normalized(entry.name).includes(query) || normalized(category.name).includes(query)));
      category.details.hidden = entries.length === 0;
      if (query && entries.length) category.details.open = true;
      for (const entry of entries) {
        matches += 1;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "layers-catalog-item";
        button.dataset.layerId = entry.id;
        if (entry.description) button.title = entry.description;
        const added = active.includes(entry);
        button.disabled = Boolean(entry.loading);
        button.setAttribute("aria-pressed", String(added));
        const preview = document.createElement("span");
        preview.className = `layers-catalog-preview is-${category.id}`;
        preview.style.setProperty("--catalog-accent", entry.color);
        preview.setAttribute("aria-hidden", "true");
        if (catalogThumbnails[entry.id]) {
          const image = document.createElement("img");
          image.src = catalogThumbnails[entry.id];
          image.alt = "";
          preview.append(image);
        } else {
          preview.innerHTML = catalogIllustrations[entry.id] || catalogIllustrations[category.id];
        }
        const name = document.createElement("span");
        name.className = "layers-catalog-name";
        name.textContent = entry.name;
        const type = document.createElement("span");
        type.className = "layers-catalog-type";
        type.textContent = entry.tileServices ? "Esri · base cartográfica" : entry.temporal ? "GOES-East · temporal" : entry.sentinel ? "Sentinel-2 · cena recente" : entry.daily ? "NASA GIBS · imagem diária" : entry.wind ? "GFS · previsão" : "Limites territoriais";
        const state = document.createElement("span");
        state.className = "layers-catalog-state";
        state.textContent = added ? "Adicionada · Remover" : entry.loading ? "Carregando…" : "Adicionar";
        button.append(preview, name, type, state);
        button.addEventListener("click", () => {
          if (active.includes(entry)) {
            removeLayer(entry);
          } else {
            const restoreFocus = document.activeElement === button;
            addLayer(entry).then(() => {
              if (restoreFocus && !catalog.hidden && document.activeElement === closeButton) {
                category.items.querySelector(`[data-layer-id="${entry.id}"]`)?.focus({ preventScroll: true });
              }
            });
          }
        });
        category.items.append(button);
      }
    }
    emptySearch.hidden = matches !== 0;
    if (focusedId) {
      const focusedItem = catalogItems.querySelector(`[data-layer-id="${focusedId}"]`);
      if (focusedItem && !focusedItem.disabled) focusedItem.focus({ preventScroll: true });
      else closeButton.focus({ preventScroll: true });
    }
  }

  function removeLayer(entry) {
    if (entry.temporal) {
      goes.remove(entry);
      if (!active.some((item) => item !== entry && item.temporal)) goes = null;
    }
    map.removeLayer(entry.layer);
    if (entry.daily) cancelDaily(entry);
    if (entry.wind) entry.layer = null;
    active.splice(active.indexOf(entry), 1);
    if (entry.daily && !active.some((item) => item.daily)) {
      clearInterval(dailyRefresh);
      dailyRefresh = null;
    }
    applyOrder();
    setStatus(`Camada ${entry.name} removida.`);
    renderList();
    renderCatalog();
  }

  async function addLayer(entry) {
    if (entry.loading || active.includes(entry)) return;
    entry.loading = true;
    setStatus(`Carregando ${entry.name.toLocaleLowerCase("pt-BR")}…`);
    renderCatalog();
    try {
      let dailyDate = null;
      let dailyCenter = null;
      if (entry.daily) {
        dailyCenter = dailyCenterTile(map);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        try {
          dailyDate = await findDaily(entry, dailyCenter, controller.signal);
        } finally {
          clearTimeout(timeout);
        }
      }
      if (!entry.layer) {
        if (entry.raster) {
          const windForecast = entry.wind ? await fetchWindForecast(Date.now(), undefined, entry.wind) : null;
          if (entry.wind) entry.warning = windForecast.warning;
          const pane = entry.pane || map.createPane(`reference-${entry.id}`);
          pane.style.pointerEvents = "none";
          entry.pane = pane;
          if (entry.daily) {
            entry.dailyDate = dailyDate;
            const tile = L.tileLayer(dailyTileUrl(entry.layerId, dailyDate), {
              pane: `reference-${entry.id}`, maxNativeZoom: 9, maxZoom: 18,
              crossOrigin: "anonymous", attribution: '<a href="https://earthdata.nasa.gov/gibs">NASA EOSDIS GIBS</a>',
            });
            tile.on("tileerror", () => setStatus(`Não foi possível carregar blocos de ${entry.name}. Verifique a conexão.`, true));
            entry.tiles = [tile];
            entry.layer = L.layerGroup(entry.tiles);
          } else if (entry.tileServices) {
            entry.tiles = entry.tileServices.map(({ path, attribution }) => {
              const tile = L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/${path}/MapServer/tile/{z}/{y}/{x}`, {
                pane: `reference-${entry.id}`, maxNativeZoom: 18, maxZoom: 18,
                crossOrigin: "anonymous", attribution,
              });
              tile.on("tileerror", () => setStatus(`Não foi possível carregar blocos de ${entry.name}. Verifique a conexão.`, true));
              return tile;
            });
            entry.layer = L.layerGroup(entry.tiles);
          } else entry.layer = entry.wind
            ? createWindLayer(L, pane, windForecast, (warning) => {
              entry.warning = warning;
              renderWindControls(entry);
            }, entry.wind)
            : entry.sentinel
            ? createSentinelLayer(L, map, `reference-${entry.id}`, document.getElementById("sentinel-map-status"), (state) => {
              entry.centerState = state;
              renderSentinelCenter();
            })
            : L.layerGroup();
        } else {
        const [data, catalogData] = await Promise.all([
          fetchJSON(entry.path),
          entry.id === "ucs" ? fetchJSON("./data/live/territorios_focos.json") : Promise.resolve(null),
        ]);
        if (data.type !== "FeatureCollection" || !Array.isArray(data.features) ||
            data.features.some((feature) => !["Polygon", "MultiPolygon"].includes(feature.geometry?.type) ||
              !Array.isArray(feature.geometry.coordinates))) {
          throw new Error("Limites territoriais inválidos.");
        }
        if (entry.id === "ucs") {
          if (!Array.isArray(catalogData.ucs) || catalogData.ucs.some((item) =>
            typeof item.id !== "string" || !ucSpheres.some((sphere) => sphere.name === item.esfera))) {
            throw new Error("Esferas das unidades de conservação indisponíveis ou inválidas.");
          }
          const sphereById = new Map(catalogData.ucs.map((item) => [item.id, item.esfera]));
          const remainingIds = new Set(sphereById.keys());
          if (sphereById.size !== catalogData.ucs.length || data.features.length !== sphereById.size ||
              data.features.some((feature) => !remainingIds.delete(String(feature.properties?.area_id)))) {
            throw new Error("Limites incompatíveis com as esferas das unidades de conservação.");
          }
          entry.sphereById = sphereById;
          entry.spheres = new Set(ucSpheres.map((sphere) => sphere.name));
        }
        entry.opacity = 100;
        const pane = map.createPane(`reference-${entry.id}`);
        pane.style.pointerEvents = "none";
        try {
          entry.layer = L.geoJSON(data, {
            pane: `reference-${entry.id}`,
            interactive: false,
            style: entry.id === "ucs" ? (feature) => ucStyle(entry, feature) :
              { color: entry.color, weight: 1, fillColor: entry.color },
          });
          entry.pane = pane;
        } catch (error) {
          pane.remove();
          throw error;
        }
        }
      }
      entry.visible = true;
      entry.opacity = 100;
      entry.lastOpacity = 100;
      applyOpacity(entry);
      entry.layer.addTo(map);
      active.unshift(entry);
      applyOrder();
      if (entry.daily) {
        if (dailyDate !== entry.dailyDate) {
          entry.dailyDate = dailyDate;
          entry.tiles[0].setUrl(dailyTileUrl(entry.layerId, dailyDate));
        }
        entry.layer.addLayer(entry.tiles[0]);
        entry.dailyStatus = dailyStatus(dailyDate);
        if (!dailyRefresh) dailyRefresh = setInterval(() => {
          active.filter((item) => item.daily && item.visible).forEach(refreshDaily);
        }, 30 * 60 * 1000);
        if (JSON.stringify(dailyCenter) !== JSON.stringify(dailyCenterTile(map))) refreshDaily(entry);
      }
      if (entry.temporal) {
        if (!goes) {
          goes = new GoesTimelineController(L, map, { clock: document.getElementById("goes-map-clock") });
          addButton.insertAdjacentElement("afterend", goes.element);
        }
        goes.add(entry);
      }
      setStatus(`Camada ${entry.name} adicionada.`);
      renderList();
    } catch (error) {
      console.error(`Erro ao adicionar ${entry.name}:`, error);
      setStatus(`Não foi possível adicionar ${entry.name.toLocaleLowerCase("pt-BR")}: ${error.message}`, true);
    } finally {
      entry.loading = false;
      renderCatalog();
    }
  }

  function moveLayer(entry, targetIndex) {
    const index = active.indexOf(entry);
    if (index < 0 || targetIndex < 0 || targetIndex >= active.length || targetIndex === index) return;
    const cards = [...list.children];
    const positions = new Map(cards.map((card) => [card, card.getBoundingClientRect()]));
    for (const card of cards) {
      card.classList.add("is-positioning");
      card.classList.remove("is-dragging");
      card.style.transform = "";
    }
    active.splice(index, 1);
    active.splice(targetIndex, 0, entry);
    const card = list.querySelector(`[data-layer-id="${entry.id}"]`);
    const next = active[targetIndex + 1];
    const nextCard = list.querySelector(`[data-layer-id="${next ? next.id : basemap.id}"]`);
    list.insertBefore(card, nextCard);
    applyOrder();
    renderMapLegends();
    for (const element of cards) {
      const before = positions.get(element);
      const after = element.getBoundingClientRect();
      const offset = before.top - after.top;
      element.classList.remove("is-positioning");
      if (offset && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        element.animate(
          [{ transform: `translateY(${offset}px)` }, { transform: "translateY(0)" }],
          { duration: 180, easing: "ease-out" },
        );
      }
    }
    setStatus(`${entry.name}: posição ${targetIndex + 1} de ${active.length}.`);
    card.querySelector(".layer-drag-handle").focus({ preventScroll: true });
  }

  function resetDrag() {
    for (const card of list.querySelectorAll(".layer-card")) {
      card.classList.remove("is-dragging");
      card.style.transform = "";
    }
  }

  function setupBarInteraction(entry, card, main, range) {
    function setFromPointer(clientX) {
      const rect = main.getBoundingClientRect();
      const button = main.querySelector(".layer-visibility").getBoundingClientRect();
      const swatch = main.querySelector(".layer-swatch-mark").getBoundingClientRect();
      const start = (swatch.right + button.left + button.width / 2) / 2;
      if (rect.right <= start) return;
      const progress = Math.max(0, Math.min(1, (clientX - start) / (rect.right - start)));
      range.value = String(progress === 0 ? 0 : Math.max(1, Math.round(progress * 100)));
      range.dispatchEvent(new Event("input", { bubbles: true }));
    }

    main.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0 || event.target.closest(".layer-visibility, .layer-swatch")) return;
      for (const element of list.children) element.getAnimations().forEach((animation) => animation.cancel());
      const cards = active.map((item) => list.querySelector(`[data-layer-id="${item.id}"]`));
      dragged = {
        entry, card, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
        grip: Boolean(event.target.closest(".layer-drag-handle")), mode: null,
        index: active.indexOf(entry), targetIndex: active.indexOf(entry),
        positions: cards.map((element) => element.getBoundingClientRect()),
        cards, gap: parseFloat(getComputedStyle(list).rowGap) || 0,
      };
      main.setPointerCapture(event.pointerId);
    });
    main.addEventListener("pointermove", (event) => {
      if (!dragged || dragged.pointerId !== event.pointerId) return;
      const dx = event.clientX - dragged.startX;
      const dy = event.clientY - dragged.startY;
      if (!dragged.mode && Math.max(Math.abs(dx), Math.abs(dy)) >= 6) {
        dragged.mode = dragged.grip || (active.includes(entry) && Math.abs(dy) > Math.abs(dx)) ? "reorder" : "opacity";
        if (dragged.mode === "reorder") card.classList.add("is-dragging");
      }
      if (dragged.mode === "opacity") {
        setFromPointer(event.clientX);
      } else if (dragged.mode === "reorder") {
        const center = dragged.positions[dragged.index].top + dragged.positions[dragged.index].height / 2 + dy;
        let closest = dragged.index;
        let distance = Infinity;
        dragged.positions.forEach((rect, index) => {
          const next = Math.abs(center - (rect.top + rect.height / 2));
          if (next < distance) { closest = index; distance = next; }
        });
        dragged.targetIndex = closest;
        const space = dragged.positions[dragged.index].height + dragged.gap;
        dragged.cards.forEach((element, index) => {
          let offset = 0;
          if (index === dragged.index) offset = dy;
          else if (dragged.index < closest && index > dragged.index && index <= closest) offset = -space;
          else if (dragged.index > closest && index >= closest && index < dragged.index) offset = space;
          element.style.transform = `translateY(${offset}px)`;
        });
      }
    });
    function finish(event, cancelled) {
      if (!dragged || dragged.pointerId !== event.pointerId) return;
      const drag = dragged;
      dragged = null;
      if (!cancelled && !drag.mode && !drag.grip) setFromPointer(event.clientX);
      if (!cancelled && drag.mode === "reorder" && drag.targetIndex !== drag.index) {
        moveLayer(entry, drag.targetIndex);
      } else {
        resetDrag();
        if (!cancelled && !drag.grip && drag.mode !== "reorder") range.focus({ preventScroll: true });
      }
    }
    main.addEventListener("pointerup", (event) => finish(event, false));
    main.addEventListener("pointercancel", (event) => finish(event, true));
    main.addEventListener("lostpointercapture", (event) => finish(event, true));
  }

  function renderList() {
    list.replaceChildren();
    for (const entry of [territorial, ...active, basemap]) {
      const base = entry === basemap;
      const fixed = base || entry === territorial;
      const card = document.createElement("section");
      card.className = "layer-card";
      card.dataset.layerId = entry.id;
      if (!fixed) card.dataset.movable = "";
      const track = document.createElement("div");
      track.className = "layer-track";
      const main = document.createElement("div");
      main.className = `layer-track-main${fixed ? " is-base" : ""}`;
      main.style.setProperty("--layer-opacity", `${entry.opacity}%`);
      main.style.setProperty("--layer-opacity-ratio", entry.opacity / 100);
      if (!fixed) {
        const handle = iconButton("⠿", `Reordenar ${entry.name}`);
        handle.classList.add("layer-drag-handle");
        handle.setAttribute("aria-describedby", "layers-reorder-help");
        handle.addEventListener("keydown", (event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          moveLayer(entry, active.indexOf(entry) + (event.key === "ArrowUp" ? -1 : 1));
        });
        main.append(handle);
      }
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = "layer-swatch";
      swatch.setAttribute("aria-label", `Informações de ${entry.name}`);
      swatch.setAttribute("aria-expanded", String(Boolean(entry.infoOpen)));
      swatch.setAttribute("aria-controls", `layer-description-${entry.id}`);
      swatch.title = `Informações de ${entry.name}`;
      const mark = document.createElement("span");
      mark.className = "layer-swatch-mark";
      mark.setAttribute("aria-hidden", "true");
      swatch.append(mark);
      if (entry.temporal) {
        swatch.classList.add("layer-temporal-indicator");
        swatch.dataset.state = entry.temporalState || "";
        swatch.title = `${entry.temporalStatus || "Consultando disponibilidade."} Informações de ${entry.name}`;
        mark.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="indicator-play" d="M4 3L21 12L4 21Z"></path><path class="indicator-warning" d="M12 3L22 21H2Z"></path></svg>';
        const statusText = document.createElement("span");
        statusText.id = `layer-status-${entry.id}`;
        statusText.className = "layers-visually-hidden";
        statusText.setAttribute("role", "status");
        statusText.textContent = `${entry.name}: ${entry.temporalStatus || "Consultando disponibilidade."}`;
        swatch.setAttribute("aria-describedby", statusText.id);
        swatch.append(statusText);
        entry.statusNode = swatch;
      } else {
        if (entry.composite || entry === territorial) swatch.classList.add("is-composite");
        else mark.style.backgroundColor = entry.color;
      }
      const visibility = iconButton(entry.visible ? "◉" : "○", `${entry.visible ? "Ocultar" : "Mostrar"} ${entry.name}`);
      visibility.classList.add("layer-visibility");
      visibility.dataset.action = "visibility";
      visibility.setAttribute("aria-pressed", String(entry.visible));
      function setVisibility(visible) {
        if (entry.visible !== visible) {
          entry.visible = visible;
          if (entry === territorial) {
            territorialLayer.setVisible(visible);
          } else {
            for (const layer of base ? basemapLayers : [entry.layer]) {
              if (visible) layer.addTo(map);
              else map.removeLayer(layer);
            }
          }
          if (entry.temporal) goes.add(entry);
          if (entry.daily) {
            if (visible) refreshDaily(entry);
            else cancelDaily(entry);
          }
        }
        visibility.textContent = entry.visible ? "◉" : "○";
        const label = `${entry.visible ? "Ocultar" : "Mostrar"} ${entry.name}`;
        visibility.setAttribute("aria-label", label);
        visibility.title = label;
        visibility.setAttribute("aria-pressed", String(entry.visible));
        renderMapLegends();
      }
      visibility.addEventListener("click", () => {
        if (!entry.visible && entry.opacity === 0) {
          opacity.value = String(entry.lastOpacity);
          opacity.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          setVisibility(!entry.visible);
        }
      });
      const title = document.createElement("span");
      title.className = "layer-card-title";
      title.textContent = entry.name;
      const opacity = document.createElement("input");
      opacity.type = "range";
      opacity.className = "layer-opacity";
      opacity.min = "0";
      opacity.max = "100";
      opacity.value = String(entry.opacity);
      opacity.setAttribute("aria-label", `Opacidade de ${entry.name}`);
      const value = document.createElement("output");
      value.className = "layer-opacity-value";
      value.textContent = `${entry.opacity}%`;
      opacity.addEventListener("input", () => {
        if (Number(opacity.value) === 0 && entry.opacity > 0) entry.lastOpacity = entry.opacity;
        entry.opacity = Number(opacity.value);
        main.style.setProperty("--layer-opacity", `${entry.opacity}%`);
        main.style.setProperty("--layer-opacity-ratio", entry.opacity / 100);
        value.textContent = `${entry.opacity}%`;
        applyOpacity(entry);
        setVisibility(entry.opacity > 0);
      });
      main.append(swatch, visibility, title, opacity, value);
      setupBarInteraction(entry, card, main, opacity);
      track.append(main);
      if (!fixed) {
        const remove = iconButton("×", `Remover ${entry.name}`);
        remove.classList.add("layer-remove");
        remove.addEventListener("click", () => {
          removeLayer(entry);
          addButton.focus();
        });
        track.append(remove);
      }
      card.append(track);
      if (entry.daily) {
        const dailyStatus = document.createElement("p");
        dailyStatus.className = "layers-help layer-daily-status";
        dailyStatus.setAttribute("role", "status");
        entry.dailyStatusNode = dailyStatus;
        renderDailyStatus(entry);
        card.append(dailyStatus);
      }
      if (entry.id === "goes19-band13") {
        const legend = document.createElement("div");
        legend.className = "band13-legend";
        const heading = document.createElement("strong");
        heading.textContent = "Temperatura de brilho · °C";
        const image = document.createElement("img");
        image.src = new URL("../img/goes19-band13-legend.png?v=3", import.meta.url).href;
        image.alt = "Escala NASA GIBS de −92 a mais de 57 °C: roxo e rosa; cinza a preto; vermelho, amarelo, verde, azul e ciano; cinza a preto.";
        const note = document.createElement("p");
        note.textContent = "Infravermelho do topo das nuvens ou da superfície; não é a temperatura do ar.";
        legend.append(heading, image, note);
        card.append(legend);
      }
      if (entry.id === "goes19-firetemp") {
        const legend = document.createElement("div");
        legend.className = "firetemp-legend";
        legend.tabIndex = 0;
        legend.setAttribute("role", "region");
        legend.setAttribute("aria-label", "Legenda Fire Temperature RGB. Deslize ou use as setas para visualizar toda a legenda.");
        const heading = document.createElement("strong");
        heading.textContent = "Fire Temperature RGB · interpretação";
        const items = document.createElement("div");
        items.className = "firetemp-legend-items";
        for (const [color, label] of [
          ["#ff3030", "Vermelho: possível foco menos intenso"],
          ["#ffff00", "Amarelo: possível foco mais intenso"],
          ["#ffffff", "Branco: possível foco muito intenso"],
        ]) {
          const item = document.createElement("span");
          const mark = document.createElement("i");
          mark.style.backgroundColor = color;
          mark.setAttribute("aria-hidden", "true");
          item.append(mark, document.createTextNode(label));
          items.append(item);
        }
        const note = document.createElement("p");
        note.textContent = "Interpretação qualitativa, sem valores de temperatura. Nuvens podem ocultar focos; nuvens e superfícies podem apresentar cores semelhantes.";
        legend.append(heading, items, note);
        card.append(legend);
      }
      if (entry.wind) {
        const controls = document.createElement("div");
        controls.className = "wind-controls";
        const label = document.createElement("label");
        label.textContent = "Previsão do vento · até 24 horas";
        const range = document.createElement("input");
        range.type = "range";
        range.min = "0";
        range.step = "1";
        range.setAttribute("aria-label", "Horário da previsão do vento");
        range.addEventListener("input", () => {
          entry.layer.setFrame(Number(range.value));
          renderWindControls(entry);
        });
        const time = document.createElement("p");
        time.setAttribute("aria-live", "polite");
        const cycle = document.createElement("p");
        const source = document.createElement("p");
        source.textContent = `GFS/NOAA · ${entry.wind === "10m" ? "10 m acima do solo" : "850 hPa (altura variável)"} · dados a cada 3 h · grade amostrada a 1°.`;
        const legend = document.createElement("div");
        legend.className = "wind-legend";
        legend.setAttribute("aria-label", "Velocidade do vento em metros por segundo");
        for (const item of WIND_LEGEND) {
          const part = document.createElement("span");
          const mark = document.createElement("i");
          mark.style.backgroundColor = item.color;
          mark.setAttribute("aria-hidden", "true");
          part.append(mark, document.createTextNode(item.label));
          legend.append(part);
        }
        const unit = document.createElement("span");
        unit.textContent = "m/s";
        legend.append(unit);
        const warning = document.createElement("p");
        warning.className = "wind-warning";
        warning.setAttribute("role", "status");
        label.append(range);
        controls.append(label, time, cycle, source, legend, warning);
        card.append(controls);
        entry.controls = { range, time, cycle, warning };
        renderWindControls(entry);
      }
      const info = document.createElement("div");
      info.id = `layer-info-${entry.id}`;
      info.className = "layer-info";
      info.hidden = entry.id !== "ucs" && entry !== territorial && !entry.infoOpen;
      swatch.addEventListener("click", () => {
        entry.infoOpen = !entry.infoOpen;
        swatch.setAttribute("aria-expanded", String(entry.infoOpen));
        description.hidden = !entry.infoOpen;
        info.hidden = entry.id !== "ucs" && entry !== territorial && !entry.infoOpen;
      });
      if (entry.id === "ucs") {
        const spheres = document.createElement("div");
        spheres.className = "layer-spheres";
        spheres.setAttribute("role", "group");
        spheres.setAttribute("aria-label", "Esferas das unidades de conservação");
        for (const sphere of ucSpheres) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "layer-sphere";
          button.setAttribute("aria-pressed", String(entry.spheres.has(sphere.name)));
          const mark = document.createElement("span");
          mark.className = "layer-sphere-mark";
          mark.style.setProperty("--sphere-color", sphere.color);
          mark.setAttribute("aria-hidden", "true");
          button.append(mark, document.createTextNode(sphere.name));
          button.addEventListener("click", () => {
            if (entry.spheres.has(sphere.name)) entry.spheres.delete(sphere.name);
            else entry.spheres.add(sphere.name);
            button.setAttribute("aria-pressed", String(entry.spheres.has(sphere.name)));
            applyOpacity(entry);
            renderMapLegends();
          });
          spheres.append(button);
        }
        info.append(spheres);
      }
      if (entry === territorial) {
        const categories = document.createElement("div");
        categories.className = "layer-spheres";
        categories.setAttribute("role", "group");
        categories.setAttribute("aria-label", "Classes da análise territorial exibidas no mapa");
        for (const item of territorialLegends[territorialMode]) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "layer-sphere";
          button.dataset.categoryId = item.id;
          button.setAttribute("aria-pressed", String(territorialVisible[territorialMode].has(item.id)));
          const mark = document.createElement("span");
          mark.className = "layer-sphere-mark";
          mark.style.setProperty("--sphere-color", item.color);
          mark.setAttribute("aria-hidden", "true");
          button.append(mark, document.createTextNode(item.name));
          button.addEventListener("click", () => {
            toggleTerritorialCategory(territorialMode, item.id);
          });
          categories.append(button);
        }
        info.append(categories);
      }
      const description = document.createElement("div");
      description.id = `layer-description-${entry.id}`;
      description.className = "layer-description";
      description.hidden = !entry.infoOpen;
      const heading = document.createElement("strong");
      heading.textContent = entry.temporal ? "Indicadores e descrição" : "Descrição";
      description.append(heading);
      if (entry.temporal) {
        const indicators = document.createElement("p");
        indicators.innerHTML = '<span class="goes-key-available">▶</span> Em sincronia · <span class="goes-key-missing">△</span> Quadro ausente · <span class="goes-key-unavailable">△</span> Sem imagem disponível · △ Atualizando quadro';
        description.append(indicators);
        const updating = document.createElement("p");
        updating.textContent = "Ao atualizar, a próxima imagem é carregada antes da troca de quadro.";
        description.append(updating);
      }
      const text = document.createElement("p");
      text.textContent = entry.description;
      description.append(text);
      if (entry.sentinel) {
        const center = document.createElement("p");
        center.setAttribute("role", "status");
        entry.centerNode = center;
        renderSentinelCenter();
        description.append(center);
      }
      info.append(description);
      card.append(info);
      list.append(card);
    }
    renderMapLegends();
  }

  addButton.addEventListener("click", () => setCatalogOpen(catalog.hidden));
  closeButton.addEventListener("click", () => setCatalogOpen(false));
  mobileLayout.addEventListener("change", () => {
    if (!catalog.hidden) setCatalogOpen(false, false);
  });
  document.addEventListener("click", (event) => {
    if (!catalog.hidden && !catalog.contains(event.target) && !addButton.contains(event.target)) {
      setCatalogOpen(false, false);
    }
  }, true);
  catalog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      setCatalogOpen(false);
    }
  });
  search.addEventListener("input", renderCatalog);
  map.on("moveend", () => active.filter((entry) => entry.daily && entry.visible).forEach(refreshDaily));
  renderList();
  renderCatalog();
  setStatus("");
  addButton.disabled = false;
  return {
    setTerritorialMode(mode) {
      if (!territorialLegends[mode]) throw new Error("Legenda territorial inválida.");
      if (territorialMode === mode) return;
      territorialMode = mode;
      renderList();
    },
  };
}
