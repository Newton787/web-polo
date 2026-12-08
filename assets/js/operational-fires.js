import { fireAgeBand, FIRE_AGE_BANDS } from "./fire-age.js";

const $ = (id) => document.getElementById(id);
const formatNumber = new Intl.NumberFormat("pt-BR");
const formatAverage = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const formatTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "UTC" });
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Manaus";
const formatLocalTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: localZone });
const areaKinds = ["estados", "municipios", "ucs", "tis"];

async function fetchJSON(path, signal) {
  const response = await fetch(path, { cache: "no-store", signal });
  if (!response.ok) throw new Error(`Dados indisponíveis (HTTP ${response.status}).`);
  return response.json();
}

export function initOperationalFires(map, L) {
  const satellite = $("fires-satellite");
  const status = $("fires-status");
  const territoryStatus = $("territory-status");
  const boundaryStatus = $("boundary-status");
  const navigationError = $("navigation-error");
  const breadcrumb = $("territory-breadcrumb");
  const territoryMenu = $("territory-menu");
  const periodButtons = [...document.querySelectorAll("[data-fire-window]")];
  const bandButton = $("fires-band-only");
  const colors = Object.fromEntries(FIRE_AGE_BANDS.map(({ key }) => [
    key, getComputedStyle(document.documentElement).getPropertyValue(`--fire-${key}`).trim(),
  ]));
  const boundaryPane = map.createPane("territoryPane");
  boundaryPane.style.zIndex = "450";
  const firePane = map.createPane("firePane");
  firePane.style.zIndex = "470";
  firePane.style.pointerEvents = "none";
  let visible = true;
  let catalog;
  let data;
  let annualData;
  let historicalData;
  let currentWindow = "7d";
  let bandOnly = false;
  let request;
  let states;
  let municipalities;
  let stateLayer;
  let municipalityLayer;
  const areaBoundaryData = {};
  const areaBoundaryLayers = {};
  let boundaryPreview = null;
  let boundaryVersion = 0;
  let displayedBoundary = null;
  let selection = { kind: "amazonia", ids: new Set(), name: "Amazônia Legal" };
  let stateSelection = null;
  let municipalityScope = null;
  const navigationStates = { fires: null, anomaly: null };
  let selectionVersion = 0;
  let selectedEntries = [];
  let menuTrigger;

  function reportNavigationError(message) {
    navigationError.textContent = message;
    navigationError.hidden = false;
  }

  function clearNavigationError() {
    navigationError.hidden = true;
  }

  const FireLayer = L.Layer.extend({
    onAdd(currentMap) {
      this.map = currentMap;
      this.canvas = L.DomUtil.create("canvas", "hex-canvas");
      this.canvas.setAttribute("aria-hidden", "true");
      firePane.appendChild(this.canvas);
      currentMap.on("moveend zoomend resize", this.schedule, this);
      this.schedule();
    },
    onRemove(currentMap) {
      currentMap.off("moveend zoomend resize", this.schedule, this);
      if (this.frame) cancelAnimationFrame(this.frame);
      this.frame = null;
      this.canvas.remove();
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
      const bounds = this.map.getBounds().pad(0.02);
      context.globalAlpha = 0.85;
      for (const entry of selectedEntries) {
        if (!bounds.contains([entry.lat, entry.lon])) continue;
        const point = this.map.latLngToContainerPoint([entry.lat, entry.lon]);
        context.beginPath();
        context.arc(point.x, point.y, 3, 0, Math.PI * 2);
        context.fillStyle = colors[entry.band];
        context.fill();
      }
    },
  });
  const fireLayer = new FireLayer().addTo(map);

  function showPoint(point) {
    if (!visible || !data) return false;
    const bounds = map.getBounds().pad(0.02);
    let best;
    let distance = 8;
    for (const entry of selectedEntries) {
      if (!bounds.contains([entry.lat, entry.lon])) continue;
      const projected = map.latLngToContainerPoint([entry.lat, entry.lon]);
      const next = projected.distanceTo(point);
      if (next <= distance) { best = entry; distance = next; }
    }
    if (!best) return false;
    const content = document.createElement("div");
    content.className = "fire-popup";
    const title = document.createElement("strong");
    title.textContent = `Foco ${best.properties.satellite}`;
    const utc = document.createElement("div");
    utc.textContent = `${formatTime.format(new Date(best.timestamp))} UTC`;
    const local = document.createElement("div");
    local.textContent = `${formatLocalTime.format(new Date(best.timestamp))} (${localZone})`;
    const frp = document.createElement("div");
    frp.textContent = best.properties.frp === null ? "FRP: indisponível" : `FRP: ${formatNumber.format(best.properties.frp)} MW`;
    content.append(title, utc, local, frp);
    L.popup().setLatLng([best.lat, best.lon]).setContent(content).openOn(map);
    return true;
  }

  function menuButton(text, callback) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.addEventListener("click", callback);
    return button;
  }

  function closeMenu(restoreFocus = false) {
    territoryMenu.hidden = true;
    if (boundaryPreview) {
      boundaryPreview = null;
      syncAreaBoundaries();
    }
    if (menuTrigger) {
      menuTrigger.setAttribute("aria-expanded", "false");
      if (restoreFocus) menuTrigger.focus();
      menuTrigger = null;
    }
  }

  function finishMenuSelection(callback) {
    closeMenu();
    callback();
    breadcrumb.lastElementChild.focus();
  }

  const categoryNames = {
    estados: "Estados", municipios: "Municípios",
    ucs: "Unidades de conservação", tis: "Terras indígenas",
  };

  function showAreaList(kind, stateId = null, withBack = false, stateIds = null) {
    territoryMenu.replaceChildren();
    if (withBack) territoryMenu.append(menuButton("‹ Tipos de território", showRootMenu));
    const heading = document.createElement("strong");
    heading.textContent = stateId ? `Municípios — ${stateId}` : categoryNames[kind];
    territoryMenu.append(heading);
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "Buscar território";
    search.setAttribute("aria-label", `Buscar em ${heading.textContent}`);
    territoryMenu.append(search);
    const draft = new Set(selection.kind === kind ? selection.ids : []);
    boundaryPreview = kind === "ucs" || kind === "tis" ? { kind, ids: draft } : null;
    syncAreaBoundaries();
    const summary = document.createElement("p");
    summary.className = "territory-menu-summary";
    summary.setAttribute("aria-live", "polite");
    const list = document.createElement("div");
    list.className = "territory-menu-list";
    const actions = document.createElement("div");
    actions.className = "territory-menu-actions";
    const clear = menuButton("Limpar seleção", () => { draft.clear(); updateList(); updateSummary(); });
    const apply = menuButton("Aplicar seleção", () => finishMenuSelection(() => selectAreas(kind, draft)));
    function updateSummary() {
      summary.textContent = `${formatNumber.format(draft.size)} selecionado(s). Um tipo de território por vez.`;
      apply.disabled = draft.size === 0;
      clear.disabled = draft.size === 0;
      refreshStyles();
    }
    actions.append(clear, apply);
    const items = catalog[kind]
      .filter((item) => (!stateId || item.uf === stateId) && (!stateIds || stateIds.has(item.uf)))
      .slice().sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
    function updateList() {
      const query = search.value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").trim();
      list.replaceChildren();
      for (const item of items) {
        const suffix = item.uf || item.esfera;
        const label = `${item.nome}${suffix ? ` — ${suffix}` : ""} (${item.id})`;
        if (!label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").includes(query)) continue;
        const row = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = draft.has(item.id);
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) draft.add(item.id);
          else draft.delete(item.id);
          updateSummary();
        });
        const name = document.createElement("span");
        name.textContent = label;
        row.append(checkbox, name);
        list.append(row);
      }
      if (!list.childElementCount) {
        const empty = document.createElement("p");
        empty.textContent = "Nenhum território encontrado.";
        list.append(empty);
      }
    }
    search.addEventListener("input", updateList);
    territoryMenu.append(summary, list, actions);
    updateList();
    updateSummary();
    search.focus();
  }

  function showRootMenu() {
    if (boundaryPreview) {
      boundaryPreview = null;
      syncAreaBoundaries();
    }
    territoryMenu.replaceChildren();
    territoryMenu.append(menuButton("Toda a Amazônia Legal", () => finishMenuSelection(() => selectAmazonia(true))));
    if (!catalog) {
      const message = document.createElement("p");
      message.textContent = territoryStatus.textContent;
      territoryMenu.append(message);
      return;
    }
    for (const kind of areaKinds) {
      territoryMenu.append(menuButton(categoryNames[kind], () => showAreaList(kind, null, true)));
    }
  }

  function openMenu(trigger, level) {
    if (menuTrigger === trigger && !territoryMenu.hidden) { closeMenu(true); return; }
    closeMenu();
    menuTrigger = trigger;
    trigger.setAttribute("aria-expanded", "true");
    territoryMenu.hidden = false;
    if (level === "root" || !catalog) showRootMenu();
    else if (level === "state") {
      showAreaList("municipios", stateSelection.id);
      territoryMenu.prepend(menuButton(`Selecionar ${stateSelection.name}`, () => {
        const id = stateSelection.id;
        finishMenuSelection(() => selectState(id, true));
      }));
    } else if (selection.kind === "municipios") showAreaList("municipios", stateSelection?.id, false, municipalityScope);
    else showAreaList(selection.kind);
  }

  function renderBreadcrumb() {
    closeMenu();
    breadcrumb.replaceChildren();
    function addLevel(name, level) {
      if (breadcrumb.childElementCount) breadcrumb.append("›");
      const button = menuButton(name, (event) => openMenu(event.currentTarget, level));
      button.setAttribute("aria-expanded", "false");
      button.setAttribute("aria-controls", "territory-menu");
      breadcrumb.append(button);
    }
    addLevel("Amazônia Legal", "root");
    if (stateSelection) addLevel(stateSelection.name, "state");
    if (selection.kind !== "amazonia" && (selection.kind !== "estados" || !stateSelection)) addLevel(selection.name, "selected");
  }

  function renderTerritory(counts, selectedCount, sensorCounts) {
    $("territory-total").textContent = data ? formatNumber.format(selectedCount) : "—";
    $("territory-sensors").textContent = data ? `${formatNumber.format(sensorCounts["NOAA-20"])} / ${formatNumber.format(sensorCounts["NOAA-21"])}` : "—";
    $("map-place").textContent = selection.name;
    $("map-description").textContent = visible ? "Focos de calor · limites simplificados" : "Anomalia · grade de 5 km";
    const list = $("territory-list");
    list.replaceChildren();
    if (!catalog) return;
    const kind = stateSelection ? "municipios" :
      (selection.kind === "amazonia" || selection.kind === "estados" ? "estados" : selection.kind);
    $("territory-list-title").textContent = stateSelection ? `MUNICÍPIOS — ${stateSelection.id}` : categoryNames[kind].toLocaleUpperCase("pt-BR");
    const items = catalog[kind].filter((item) =>
      (!stateSelection || item.uf === stateSelection.id) &&
      (selection.kind !== kind || selection.ids.has(item.id)));
    items.sort((a, b) => (counts[kind].get(b.id) || 0) - (counts[kind].get(a.id) || 0) || a.nome.localeCompare(b.nome, "pt-BR"));
    const maxCount = items.length ? counts[kind].get(items[0].id) || 0 : 0;
    for (const item of items) {
      const button = document.createElement("button");
      button.type = "button";
      const name = document.createElement("span");
      const suffix = kind === "municipios" && !stateSelection ? item.uf : kind === "ucs" ? item.esfera : null;
      name.textContent = `${item.nome}${suffix ? ` — ${suffix}` : ""}`;
      const count = document.createElement("span");
      const value = counts[kind].get(item.id) || 0;
      count.textContent = data ? formatNumber.format(value) : "—";
      button.style.setProperty("--bar-width", `${maxCount ? 100 * value / maxCount : 0}%`);
      button.append(name, count);
      button.addEventListener("click", (event) => selectAreaFromInteraction(kind, item.id, event.shiftKey));
      list.append(button);
    }
  }

  function renderAnnual() {
    const list = $("monthly-list");
    list.replaceChildren();
    if (!annualData) return;
    const sensors = satellite.value === "ambos" ? ["NOAA-20", "NOAA-21"] : [satellite.value];
    const countSelection = (stats) => selection.kind === "amazonia" ? stats.total :
      stats[selection.kind].reduce((sum, [ids, count]) =>
        sum + (ids.some((id) => selection.ids.has(id)) ? count : 0), 0);
    const values = annualData.months.map(({ satellites }) =>
      sensors.reduce((sum, sensor) => sum + countSelection(satellites[sensor]), 0));
    const averages = annualData.months.map(({ month }) => {
      if (!historicalData) return null;
      const years = historicalData.years.filter((year) => year.months[month - 1].reference.available);
      if (!years.length) return { value: null, years: [] };
      return {
        value: years.reduce((sum, year) => sum + countSelection(year.months[month - 1].reference), 0) / years.length,
        years: years.map((year) => year.year),
      };
    });
    const max = Math.max(0, ...values, ...averages.map((average) => average?.value ?? 0));
    const monthName = new Intl.DateTimeFormat("pt-BR", { month: "long", timeZone: "UTC" });
    annualData.months.forEach(({ month }, index) => {
      const row = document.createElement("div");
      row.className = "monthly-row";
      row.style.setProperty("--bar-width", `${max ? 100 * values[index] / max : 0}%`);
      const average = averages[index];
      row.dataset.average = average?.value == null ? "none" : "available";
      row.style.setProperty("--average-width", `${max && average?.value != null ? 100 * average.value / max : 0}%`);
      const name = document.createElement("span");
      name.textContent = monthName.format(new Date(Date.UTC(annualData.year, month - 1, 1)));
      const numbers = document.createElement("span");
      numbers.className = "monthly-values";
      const count = document.createElement("strong");
      count.textContent = formatNumber.format(values[index]);
      const mean = document.createElement("small");
      mean.textContent = `Média: ${average?.value == null ? "—" : formatAverage.format(average.value)}`;
      if (average?.years.length) {
        mean.textContent += ` (${average.years.length} ${average.years.length === 1 ? "ano" : "anos"})`;
        row.title = `Anos da média: ${average.years.join(", ")}.`;
      } else if (historicalData) {
        row.title = "Nenhum ano com registros diários do satélite de referência neste mês.";
      }
      row.setAttribute("aria-label", `${name.textContent}: ${formatNumber.format(values[index])} focos no ano corrente. ${mean.textContent}. ${row.title}`);
      numbers.append(count, mean);
      row.append(name, numbers);
      list.append(row);
    });
    $("monthly-status").textContent = `${annualData.year} · até ${formatTime.format(new Date(annualData.end_utc_inclusive))} UTC`;
  }

  function validStats(stats) {
    return stats && Number.isSafeInteger(stats.total) && stats.total >= 0 && areaKinds.every((kind) =>
      Array.isArray(stats[kind]) && !stats[kind].some((group) => !Array.isArray(group) || group.length !== 2 ||
        !Array.isArray(group[0]) || group[0].some((id) => typeof id !== "string") ||
        !Number.isSafeInteger(group[1]) || group[1] <= 0) &&
      stats[kind].reduce((sum, group) => sum + group[1], 0) === stats.total);
  }

  async function loadHistorical() {
    const status = $("monthly-baseline-status");
    try {
      const next = await fetchJSON("./data/live/focos_historicos.json");
      const year = new Date().getUTCFullYear();
      if (!Array.isArray(next.years) || next.years.length !== 10 || next.years.some((item, index) =>
        item.year !== year - 10 + index || !Array.isArray(item.months) || item.months.length !== 12 ||
        item.months.some((month, monthIndex) => {
          const stats = month.reference;
          const days = new Date(Date.UTC(item.year, month.month, 0)).getUTCDate();
          return month.month !== monthIndex + 1 ||
            !validStats(stats) || stats.sensor !== (item.year < 2020 ? "NPP-375" : "NOAA-20") ||
            typeof stats.available !== "boolean" ||
            !Number.isInteger(stats.observed_days) || stats.observed_days < 0 || stats.observed_days > days ||
            (stats.available && stats.observed_days !== days);
        }))) throw new Error("Formato ou período do histórico inválido.");
      historicalData = next;
      status.classList.remove("error");
      status.textContent = `Média de ${year - 10}–${year - 1}: NPP-375 até 2019 e NOAA-20 desde 2020, das 10h às 22h em Manaus. Inclui apenas meses com registros diários; isso não garante cobertura completa. A série de referência difere dos focos atuais, que usam o satélite selecionado e 24h UTC. O mês corrente é parcial.`;
      renderAnnual();
    } catch (error) {
      historicalData = undefined;
      status.classList.add("error");
      status.textContent = `Média histórica indisponível: ${error.message}`;
      renderAnnual();
    }
  }

  async function loadAnnual() {
    try {
      const next = await fetchJSON("./data/live/focos_mensais.json");
      const end = new Date(next.end_utc_inclusive);
      if (!Number.isInteger(next.year) || Number.isNaN(end.getTime()) || end.getUTCFullYear() !== next.year ||
          !Array.isArray(next.months) || next.months.length !== end.getUTCMonth() + 1 ||
          next.months.some((month, index) => month.month !== index + 1 || ["NOAA-20", "NOAA-21"].some((sensor) => {
            const stats = month.satellites?.[sensor];
            return !validStats(stats);
          }))) throw new Error("Formato da distribuição mensal inválido.");
      if (next.year !== new Date().getUTCFullYear()) throw new Error("Dados do ano corrente ainda indisponíveis.");
      annualData = next;
      $("monthly-status").classList.remove("error");
      renderAnnual();
    } catch (error) {
      $("monthly-status").classList.add("error");
      $("monthly-status").textContent = `Não foi possível carregar a distribuição mensal: ${error.message}`;
    }
  }

  function render() {
    const counts = Object.fromEntries(areaKinds.map((kind) => [kind, new Map()]));
    const sensorCounts = { "NOAA-20": 0, "NOAA-21": 0 };
    selectedEntries = [];
    if (data) {
      for (const entry of data.entries) {
        if (satellite.value !== "ambos" && entry.properties.satellite !== satellite.value) continue;
        if (bandOnly && entry.band !== currentWindow) continue;
        for (const kind of areaKinds) {
          for (const id of entry.properties.areas[kind]) counts[kind].set(id, (counts[kind].get(id) || 0) + 1);
        }
        if (selection.kind !== "amazonia" && !entry.properties.areas[selection.kind].some((id) => selection.ids.has(id))) continue;
        selectedEntries.push(entry);
        sensorCounts[entry.properties.satellite] += 1;
      }
      selectedEntries.sort((a, b) => a.timestamp - b.timestamp);
      const meta = data.metadata;
      const start = new Date(meta.start_utc_exclusive);
      const end = new Date(meta.end_utc_inclusive);
      const bandIndex = FIRE_AGE_BANDS.findIndex((band) => band.key === currentWindow);
      const displayEnd = bandOnly && bandIndex > 0 ? new Date(end.getTime() - FIRE_AGE_BANDS[bandIndex - 1].maxHours * 3600000) : end;
      const stale = Date.now() - end.getTime() > 13 * 60 * 60 * 1000;
      status.classList.remove("error");
      status.textContent = `${formatNumber.format(selectedEntries.length)} focos · ${bandOnly ? "Faixa isolada · " : ""}${formatTime.format(start)}–${formatTime.format(displayEnd)} UTC · ${formatLocalTime.format(start)}–${formatLocalTime.format(displayEnd)} (${localZone}). Dados provisórios.${stale ? " Atualização atrasada: o período termina na última atualização, não no horário atual." : ""}`;
    }
    renderTerritory(counts, selectedEntries.length, sensorCounts);
    renderAnnual();
    if (map.hasLayer(fireLayer)) fireLayer.schedule();
  }

  function stateStyle(feature) {
    const active = (stateSelection && feature.properties.abbrev_state === stateSelection.id) ||
      (selection.kind === "estados" && selection.ids.has(feature.properties.abbrev_state)) ||
      (selection.kind === "municipios" && municipalityScope?.has(feature.properties.abbrev_state));
    return { color: active ? "#f0f3f6" : "#9ca9b9", weight: active ? 2 : 1, fillOpacity: 0, pane: "territoryPane" };
  }

  function municipalityStyle(feature) {
    const active = selection.kind === "municipios" && selection.ids.has(String(feature.properties.code_muni));
    return { color: active ? "#ff5252" : "#9ca9b9", weight: active ? 2 : 0.7, fillOpacity: active ? 0.08 : 0, fillColor: "#ff5252", pane: "territoryPane" };
  }

  function areaBoundaryStyle(kind, feature) {
    const ids = boundaryPreview?.kind === kind ? boundaryPreview.ids :
      (selection.kind === kind ? selection.ids : new Set());
    const active = ids.has(feature.properties.area_id);
    return { color: active ? "#ff5252" : "#b9d1c5", weight: active ? 2 : 1, fillOpacity: active ? 0.08 : 0, fillColor: "#ff5252", pane: "territoryPane" };
  }

  function refreshStyles() {
    if (stateLayer) stateLayer.setStyle(stateStyle);
    if (municipalityLayer) municipalityLayer.setStyle(municipalityStyle);
    for (const kind of ["ucs", "tis"]) {
      if (areaBoundaryLayers[kind]) areaBoundaryLayers[kind].setStyle((feature) => areaBoundaryStyle(kind, feature));
    }
  }

  async function syncAreaBoundaries(zoomIds = null) {
    const version = ++boundaryVersion;
    const kind = boundaryPreview?.kind || (selection.kind === "ucs" || selection.kind === "tis" ? selection.kind : null);
    if (displayedBoundary) {
      map.removeLayer(displayedBoundary);
      displayedBoundary = null;
    }
    if (!kind || (!visible && !zoomIds?.size)) {
      boundaryStatus.hidden = true;
      return;
    }
    boundaryStatus.hidden = false;
    boundaryStatus.classList.remove("error");
    boundaryStatus.textContent = `Carregando limites de ${categoryNames[kind].toLocaleLowerCase("pt-BR")}…`;
    try {
      if (!areaBoundaryLayers[kind]) {
        if (!areaBoundaryData[kind]) areaBoundaryData[kind] = fetchJSON(`./data/live/limites_${kind}.geojson`);
        const request = areaBoundaryData[kind];
        let collection;
        try {
          collection = await request;
        } catch (error) {
          if (areaBoundaryData[kind] === request) delete areaBoundaryData[kind];
          throw error;
        }
        if (version !== boundaryVersion) return;
        const ids = new Set(catalog[kind].map((item) => item.id));
        if (collection.type !== "FeatureCollection" || !Array.isArray(collection.features) ||
            collection.features.length !== ids.size || collection.features.some((feature) =>
              !ids.delete(feature.properties?.area_id) || !["Polygon", "MultiPolygon"].includes(feature.geometry?.type) ||
              !Array.isArray(feature.geometry.coordinates) || !feature.geometry.coordinates.length)) {
          throw new Error("Limites incompatíveis com o catálogo territorial.");
        }
        areaBoundaryLayers[kind] = L.geoJSON(collection, {
          pane: "territoryPane",
          style: (feature) => areaBoundaryStyle(kind, feature),
          onEachFeature: (feature, layer) => layer.on("click", (event) => {
            L.DomEvent.stopPropagation(event.originalEvent);
            if (event.originalEvent.shiftKey || !showPoint(event.containerPoint)) {
              selectAreaFromInteraction(kind, feature.properties.area_id, event.originalEvent.shiftKey);
            }
          }),
        });
      }
      if (version !== boundaryVersion) return;
      const layer = areaBoundaryLayers[kind];
      if (visible) {
        displayedBoundary = layer.addTo(map);
        displayedBoundary.setStyle((feature) => areaBoundaryStyle(kind, feature));
      }
      boundaryStatus.textContent = `Limites de ${categoryNames[kind].toLocaleLowerCase("pt-BR")} exibidos; clique em uma área para selecioná-la.`;
      if (zoomIds?.size) {
        const targets = layer.getLayers().filter((item) => zoomIds.has(item.feature.properties.area_id));
        if (targets.length !== zoomIds.size) throw new Error("Limite territorial selecionado não encontrado.");
        fitLayers(targets);
      }
    } catch (error) {
      if (version !== boundaryVersion) return;
      delete areaBoundaryData[kind];
      boundaryStatus.classList.add("error");
      boundaryStatus.textContent = `Não foi possível carregar os limites de ${categoryNames[kind].toLocaleLowerCase("pt-BR")}: ${error.message}`;
      reportNavigationError(boundaryStatus.textContent);
    }
  }

  function setSelection(kind, ids, name, zoomIds = null) {
    clearNavigationError();
    selection = { kind, ids: new Set(ids), name };
    renderBreadcrumb();
    refreshStyles();
    render();
    syncAreaBoundaries(zoomIds);
  }

  function selectAmazonia(zoom) {
    selectionVersion += 1;
    stateSelection = null;
    municipalityScope = null;
    if (municipalityLayer) { map.removeLayer(municipalityLayer); municipalityLayer = null; }
    setSelection("amazonia", [], "Amazônia Legal");
    territoryStatus.classList.remove("error");
    if (states) territoryStatus.textContent = "Selecione um estado no mapa ou na lista.";
    if (zoom && stateLayer) map.fitBounds(stateLayer.getBounds(), { padding: [20, 20] });
  }

  async function showMunicipalities(stateIds, version, zoomIds) {
    territoryStatus.textContent = "Carregando municípios…";
    try {
      if (!municipalities) municipalities = await fetchJSON("./data/live/limites_municipios.geojson");
      if (version !== selectionVersion) return;
      if (municipalities.type !== "FeatureCollection" || !Array.isArray(municipalities.features)) throw new Error("Limites de municípios inválidos.");
      if (municipalityLayer) map.removeLayer(municipalityLayer);
      municipalityLayer = L.geoJSON(municipalities, {
        pane: "territoryPane",
        filter: (feature) => stateIds.has(feature.properties.abbrev_state),
        style: municipalityStyle,
        onEachFeature: (feature, layer) => layer.on("click", (event) => {
          L.DomEvent.stopPropagation(event.originalEvent);
          if (event.originalEvent.shiftKey || !showPoint(event.containerPoint)) {
            selectAreaFromInteraction("municipios", String(feature.properties.code_muni), event.originalEvent.shiftKey);
          }
        }),
      }).addTo(map);
      if (!municipalityLayer.getLayers().length) throw new Error("Nenhum limite municipal encontrado para os estados selecionados.");
      territoryStatus.textContent = "Selecione um município no mapa ou na lista.";
      if (zoomIds.size) {
        const targets = municipalityLayer.getLayers().filter((layer) => zoomIds.has(String(layer.feature.properties.code_muni)));
        if (targets.length !== zoomIds.size) throw new Error("Limite de município selecionado não encontrado.");
        fitLayers(targets);
      }
    } catch (error) {
      if (version !== selectionVersion) return;
      territoryStatus.textContent = `Não foi possível carregar os municípios: ${error.message}`;
      territoryStatus.classList.add("error");
      reportNavigationError(territoryStatus.textContent);
    }
  }

  function selectState(id, zoom) {
    if (!catalog) return;
    const item = catalog.estados.find((entry) => entry.id === id);
    if (!item) { territoryStatus.textContent = "Estado não encontrado no catálogo."; territoryStatus.classList.add("error"); reportNavigationError(territoryStatus.textContent); return; }
    if (municipalityLayer && stateSelection?.id !== id) {
      map.removeLayer(municipalityLayer);
      municipalityLayer = null;
    }
    stateSelection = { id, name: item.nome };
    municipalityScope = new Set([id]);
    const version = ++selectionVersion;
    territoryStatus.classList.remove("error");
    setSelection("estados", [id], item.nome);
    if (zoom && stateLayer) {
      const target = stateLayer.getLayers().find((layer) => layer.feature.properties.abbrev_state === id);
      if (target) map.fitBounds(target.getBounds(), { padding: [20, 20] });
      else reportNavigationError("Limite de estado selecionado não encontrado.");
    }
    showMunicipalities(new Set([id]), version, new Set());
  }

  function selectMunicipality(id, zoom) {
    if (!catalog) return;
    const item = catalog.municipios.find((entry) => entry.id === id);
    if (!item) { territoryStatus.textContent = "Município não encontrado no catálogo."; territoryStatus.classList.add("error"); reportNavigationError(territoryStatus.textContent); return; }
    const state = catalog.estados.find((entry) => entry.id === item.uf);
    if (!state) { territoryStatus.textContent = "Estado do município não encontrado."; territoryStatus.classList.add("error"); reportNavigationError(territoryStatus.textContent); return; }
    const keepScope = municipalityScope?.has(state.id) && (selection.kind === "estados" || selection.kind === "municipios");
    municipalityScope = keepScope ? municipalityScope : new Set([state.id]);
    if (municipalityLayer) {
      map.removeLayer(municipalityLayer);
      municipalityLayer = null;
    }
    stateSelection = municipalityScope.size === 1 ? { id: state.id, name: state.nome } : null;
    const version = ++selectionVersion;
    territoryStatus.classList.remove("error");
    setSelection("municipios", [id], item.nome);
    showMunicipalities(municipalityScope, version, new Set(zoom ? [id] : []));
  }

  function selectAreaFromInteraction(kind, id, additive) {
    if (additive) {
      const ids = new Set(boundaryPreview?.kind === kind ? boundaryPreview.ids : selection.kind === kind ? selection.ids : []);
      ids.add(id);
      selectAreas(kind, ids);
    } else if (kind === "estados") selectState(id, true);
    else if (kind === "municipios") selectMunicipality(id, true);
    else selectAreas(kind, new Set([id]));
  }

  function fitLayers(layers) {
    const bounds = L.latLngBounds();
    for (const layer of layers) bounds.extend(layer.getBounds());
    map.fitBounds(bounds, { padding: [20, 20] });
  }

  function selectAreas(kind, ids) {
    const items = catalog[kind].filter((item) => ids.has(item.id));
    if (!items.length || items.length !== ids.size) {
      territoryStatus.textContent = "Seleção territorial inválida.";
      territoryStatus.classList.add("error");
      reportNavigationError(territoryStatus.textContent);
      return;
    }
    if (items.length === 1 && kind === "estados") { selectState(items[0].id, true); return; }
    if (items.length === 1 && kind === "municipios") { selectMunicipality(items[0].id, true); return; }
    let stateIds;
    let parentState = null;
    if (kind === "municipios") {
      stateIds = new Set(items.map((item) => item.uf));
      if (stateIds.has(undefined) || [...stateIds].some((id) => !catalog.estados.some((state) => state.id === id))) {
        territoryStatus.textContent = "Estado de município selecionado não encontrado.";
        territoryStatus.classList.add("error");
        reportNavigationError(territoryStatus.textContent);
        return;
      }
      if (municipalityScope && (selection.kind === "estados" || selection.kind === "municipios") &&
          [...stateIds].every((id) => municipalityScope.has(id))) stateIds = new Set(municipalityScope);
      if (stateIds.size === 1) parentState = catalog.estados.find((state) => state.id === items[0].uf);
    }
    const version = ++selectionVersion;
    if (municipalityLayer) { map.removeLayer(municipalityLayer); municipalityLayer = null; }
    municipalityScope = kind === "municipios" ? stateIds : kind === "estados" ? new Set(ids) : null;
    stateSelection = parentState ? { id: parentState.id, name: parentState.nome } : null;
    territoryStatus.classList.remove("error");
    const name = items.length === 1 ? items[0].nome : `${formatNumber.format(items.length)} ${categoryNames[kind].toLocaleLowerCase("pt-BR")}`;
    setSelection(kind, ids, name, kind === "ucs" || kind === "tis" ? ids : null);
    if (kind === "municipios") {
      showMunicipalities(stateIds, version, new Set(ids));
    } else if (kind === "estados") {
      const targets = stateLayer.getLayers().filter((layer) => ids.has(layer.feature.properties.abbrev_state));
      if (targets.length !== ids.size) {
        territoryStatus.classList.add("error");
        territoryStatus.textContent = "Limite de estado selecionado não encontrado.";
        reportNavigationError(territoryStatus.textContent);
        return;
      }
      territoryStatus.textContent = "Estados selecionados. Escolha um estado para navegar pelos municípios.";
      fitLayers(targets);
      showMunicipalities(municipalityScope, version, new Set());
    } else {
      territoryStatus.textContent = "Selecione áreas no mapa ou no menu territorial.";
    }
  }

  async function loadTerritories() {
    try {
      const [nextCatalog, nextStates] = await Promise.all([
        fetchJSON("./data/live/territorios_focos.json"),
        fetchJSON("./data/live/limites_estados.geojson"),
      ]);
      if (areaKinds.some((kind) => !Array.isArray(nextCatalog[kind]) || nextCatalog[kind].some((item) => typeof item.id !== "string" || typeof item.nome !== "string")) ||
          nextStates.type !== "FeatureCollection" || !Array.isArray(nextStates.features)) throw new Error("Catálogo ou limites estaduais inválidos.");
      catalog = nextCatalog;
      states = nextStates;
      stateLayer = L.geoJSON(states, {
        pane: "territoryPane",
        style: stateStyle,
        onEachFeature: (feature, layer) => layer.on("click", (event) => {
          L.DomEvent.stopPropagation(event.originalEvent);
          if (event.originalEvent.shiftKey || !showPoint(event.containerPoint)) {
            selectAreaFromInteraction("estados", feature.properties.abbrev_state, event.originalEvent.shiftKey);
          }
        }),
      }).addTo(map);
      territoryStatus.classList.remove("error");
      territoryStatus.textContent = "Selecione um estado no mapa ou na lista.";
      render();
    } catch (error) {
      territoryStatus.classList.add("error");
      territoryStatus.textContent = `Não foi possível carregar os territórios: ${error.message}`;
      reportNavigationError(territoryStatus.textContent);
    }
  }

  async function load() {
    if (request) request.abort();
    const current = new AbortController();
    request = current;
    data = null;
    status.classList.remove("error");
    status.textContent = "Carregando focos…";
    render();
    try {
      const next = await fetchJSON(`./data/live/focos_${currentWindow}.geojson`, current.signal);
      if (current !== request) return;
      const end = Date.parse(next.metadata?.end_utc_inclusive);
      if (next.type !== "FeatureCollection" || !Array.isArray(next.features) || next.metadata?.count !== next.features.length ||
          Number.isNaN(Date.parse(next.metadata?.start_utc_exclusive)) || Number.isNaN(end)) throw new Error("Formato dos focos operacionais inválido.");
      const entries = next.features.map((feature) => {
        const p = feature.properties;
        const coords = feature.geometry?.coordinates;
        const timestamp = Date.parse(p?.acq_datetime_utc);
        if (feature.geometry?.type !== "Point" || !Array.isArray(coords) || coords.length !== 2 ||
            coords.some((value) => !Number.isFinite(value)) || !["NOAA-20", "NOAA-21"].includes(p?.satellite) ||
            !p.areas || areaKinds.some((kind) => !Array.isArray(p.areas[kind])) ||
            timestamp <= Date.parse(next.metadata.start_utc_exclusive)) throw new Error("Registro de foco inválido.");
        return { lon: coords[0], lat: coords[1], timestamp, band: fireAgeBand(timestamp, end), properties: p };
      });
      data = { metadata: next.metadata, entries };
      render();
    } catch (error) {
      if (error.name === "AbortError" || current !== request) return;
      status.classList.add("error");
      status.textContent = `Não foi possível carregar os focos: ${error.message}`;
    }
  }

  for (const button of periodButtons) button.addEventListener("click", (event) => {
    currentWindow = button.dataset.fireWindow;
    bandOnly = event.ctrlKey;
    bandButton.setAttribute("aria-pressed", String(bandOnly));
    for (const option of periodButtons) {
      const active = option === button;
      option.classList.toggle("active", active);
      option.setAttribute("aria-pressed", String(active));
    }
    load();
  });
  bandButton.addEventListener("click", () => {
    bandOnly = !bandOnly;
    bandButton.setAttribute("aria-pressed", String(bandOnly));
    render();
  });
  satellite.addEventListener("change", render);
  document.addEventListener("click", (event) => {
    const path = event.composedPath();
    if (!territoryMenu.hidden && !path.includes(territoryMenu) && !path.includes(breadcrumb)) closeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !territoryMenu.hidden) closeMenu(true);
  });
  map.on("click", (event) => { if (visible) showPoint(event.containerPoint); });
  renderBreadcrumb();
  loadTerritories();
  load();
  loadAnnual();
  loadHistorical();
  return {
    setVisible(value) {
      if (visible === value) return;
      closeMenu();
      navigationStates[visible ? "fires" : "anomaly"] = { selection, stateSelection, municipalityScope };
      const next = navigationStates[value ? "fires" : "anomaly"] || { selection, stateSelection, municipalityScope };
      visible = value;
      ({ selection, stateSelection, municipalityScope } = next);
      const version = ++selectionVersion;
      if (municipalityLayer) { map.removeLayer(municipalityLayer); municipalityLayer = null; }
      clearNavigationError();
      renderBreadcrumb();
      refreshStyles();
      syncAreaBoundaries();
      boundaryPane.style.pointerEvents = value ? "auto" : "none";
      if (value) {
        fireLayer.addTo(map);
      } else {
        if (map.hasLayer(fireLayer)) map.removeLayer(fireLayer);
      }
      render();
      if (municipalityScope?.size && (selection.kind === "estados" || selection.kind === "municipios")) {
        showMunicipalities(municipalityScope, version, new Set());
      }
    },
  };
}
