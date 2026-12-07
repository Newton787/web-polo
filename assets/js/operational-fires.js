import { fireAgeBand, FIRE_AGE_BANDS } from "./fire-age.js";

const $ = (id) => document.getElementById(id);
const formatNumber = new Intl.NumberFormat("pt-BR");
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
  const areaType = $("fires-area-type");
  const area = $("fires-area");
  const status = $("fires-status");
  const territoryStatus = $("territory-status");
  const periodButtons = [...document.querySelectorAll("[data-fire-window]")];
  const colors = Object.fromEntries(FIRE_AGE_BANDS.map(({ key }) => [
    key, getComputedStyle(document.documentElement).getPropertyValue(`--fire-${key}`).trim(),
  ]));
  const boundaryPane = map.createPane("territoryPane");
  boundaryPane.style.zIndex = "450";
  let visible = true;
  let catalog;
  let data;
  let currentWindow = "7d";
  let request;
  let states;
  let municipalities;
  let stateLayer;
  let municipalityLayer;
  let selection = { kind: "amazonia", id: "", name: "Amazônia Legal" };
  let stateSelection = null;
  let selectionVersion = 0;
  let selectedEntries = [];

  const FireLayer = L.Layer.extend({
    onAdd(currentMap) {
      this.map = currentMap;
      this.canvas = L.DomUtil.create("canvas", "hex-canvas");
      this.canvas.setAttribute("aria-hidden", "true");
      currentMap.getPanes().overlayPane.appendChild(this.canvas);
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
    if (!visible || !data || map.getZoom() < 9) return false;
    const bounds = map.getBounds().pad(0.02);
    let best;
    let distance = 8;
    for (const entry of selectedEntries) {
      if (!bounds.contains([entry.lat, entry.lon])) continue;
      const projected = map.latLngToContainerPoint([entry.lat, entry.lon]);
      const next = projected.distanceTo(point);
      if (next < distance) { best = entry; distance = next; }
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

  function setAreaOptions(kind, selectedId = "") {
    area.replaceChildren();
    const show = kind !== "amazonia";
    area.hidden = !show;
    $("fires-area-label").hidden = !show;
    if (!show || !catalog) return;
    for (const item of catalog[kind].slice().sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"))) {
      const suffix = item.uf || item.esfera;
      area.add(new Option(`${item.nome}${suffix ? ` — ${suffix}` : ""} (${item.id})`, item.id));
    }
    if (selectedId) area.value = selectedId;
  }

  function breadcrumbButton(text, callback) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.addEventListener("click", callback);
    return button;
  }

  function renderTerritory(counts, selectedCount, sensorCounts) {
    const breadcrumb = $("territory-breadcrumb");
    breadcrumb.replaceChildren(breadcrumbButton("Amazônia Legal", () => selectAmazonia(true)));
    if (stateSelection) {
      breadcrumb.append("›", breadcrumbButton(stateSelection.name, () => selectState(stateSelection.id, true)));
    }
    if (selection.kind !== "amazonia" && selection.kind !== "estados") {
      breadcrumb.append("›");
      const current = document.createElement("span");
      current.textContent = selection.name;
      breadcrumb.append(current);
    }
    $("territory-total").textContent = data ? formatNumber.format(selectedCount) : "—";
    $("territory-sensors").textContent = data ? `${formatNumber.format(sensorCounts["NOAA-20"])} / ${formatNumber.format(sensorCounts["NOAA-21"])}` : "—";
    $("map-place").textContent = selection.name;
    $("map-description").textContent = "Focos de calor · limites simplificados";
    const list = $("territory-list");
    list.replaceChildren();
    if (!catalog) return;
    const kind = stateSelection ? "municipios" : "estados";
    $("territory-list-title").textContent = stateSelection ? `MUNICÍPIOS — ${stateSelection.id}` : "ESTADOS";
    const items = catalog[kind].filter((item) => !stateSelection || item.uf === stateSelection.id);
    items.sort((a, b) => (counts[kind].get(b.id) || 0) - (counts[kind].get(a.id) || 0) || a.nome.localeCompare(b.nome, "pt-BR"));
    for (const item of items) {
      const button = document.createElement("button");
      button.type = "button";
      const name = document.createElement("span");
      name.textContent = item.nome;
      const count = document.createElement("span");
      count.textContent = data ? formatNumber.format(counts[kind].get(item.id) || 0) : "—";
      button.append(name, count);
      button.addEventListener("click", () => kind === "estados" ? selectState(item.id, true) : selectMunicipality(item.id, true));
      list.append(button);
    }
  }

  function render() {
    const counts = Object.fromEntries(areaKinds.map((kind) => [kind, new Map()]));
    const sensorCounts = { "NOAA-20": 0, "NOAA-21": 0 };
    selectedEntries = [];
    if (data) {
      for (const entry of data.entries) {
        if (satellite.value !== "ambos" && entry.properties.satellite !== satellite.value) continue;
        for (const kind of areaKinds) {
          for (const id of entry.properties.areas[kind]) counts[kind].set(id, (counts[kind].get(id) || 0) + 1);
        }
        if (selection.kind !== "amazonia" && !entry.properties.areas[selection.kind].includes(selection.id)) continue;
        selectedEntries.push(entry);
        sensorCounts[entry.properties.satellite] += 1;
      }
      selectedEntries.sort((a, b) => a.timestamp - b.timestamp);
      const meta = data.metadata;
      const start = new Date(meta.start_utc_exclusive);
      const end = new Date(meta.end_utc_inclusive);
      const stale = Date.now() - end.getTime() > 18 * 60 * 60 * 1000;
      status.classList.remove("error");
      status.textContent = `${formatNumber.format(selectedEntries.length)} focos · ${formatTime.format(start)}–${formatTime.format(end)} UTC · ${formatLocalTime.format(start)}–${formatLocalTime.format(end)} (${localZone}). Dados provisórios.${stale ? " Atualização atrasada." : ""}`;
    }
    renderTerritory(counts, selectedEntries.length, sensorCounts);
    if (map.hasLayer(fireLayer)) fireLayer.schedule();
  }

  function stateStyle(feature) {
    const active = stateSelection && feature.properties.abbrev_state === stateSelection.id;
    return { color: active ? "#f0f3f6" : "#9ca9b9", weight: active ? 2 : 1, fillOpacity: 0, pane: "territoryPane" };
  }

  function municipalityStyle(feature) {
    const active = selection.kind === "municipios" && String(feature.properties.code_muni) === selection.id;
    return { color: active ? "#ff5252" : "#9ca9b9", weight: active ? 2 : 0.7, fillOpacity: active ? 0.08 : 0, fillColor: "#ff5252", pane: "territoryPane" };
  }

  function refreshStyles() {
    if (stateLayer) stateLayer.setStyle(stateStyle);
    if (municipalityLayer) municipalityLayer.setStyle(municipalityStyle);
  }

  function setSelection(kind, id, name) {
    selection = { kind, id, name };
    areaType.value = kind;
    setAreaOptions(kind, id);
    refreshStyles();
    render();
  }

  function selectAmazonia(zoom) {
    selectionVersion += 1;
    stateSelection = null;
    if (municipalityLayer) { map.removeLayer(municipalityLayer); municipalityLayer = null; }
    setSelection("amazonia", "", "Amazônia Legal");
    if (states) territoryStatus.textContent = "Selecione um estado no mapa ou na lista.";
    if (zoom && stateLayer) map.fitBounds(stateLayer.getBounds(), { padding: [20, 20] });
  }

  async function showMunicipalities(stateId, version, zoomId) {
    territoryStatus.textContent = "Carregando municípios…";
    try {
      if (!municipalities) municipalities = await fetchJSON("./data/live/limites_municipios.geojson");
      if (version !== selectionVersion) return;
      if (municipalities.type !== "FeatureCollection" || !Array.isArray(municipalities.features)) throw new Error("Limites de municípios inválidos.");
      if (municipalityLayer) map.removeLayer(municipalityLayer);
      municipalityLayer = L.geoJSON(municipalities, {
        pane: "territoryPane",
        filter: (feature) => feature.properties.abbrev_state === stateId,
        style: municipalityStyle,
        onEachFeature: (feature, layer) => layer.on("click", (event) => {
          L.DomEvent.stopPropagation(event.originalEvent);
          if (!showPoint(event.containerPoint)) selectMunicipality(String(feature.properties.code_muni), true);
        }),
      }).addTo(map);
      if (!municipalityLayer.getLayers().length) throw new Error(`Nenhum limite municipal encontrado para ${stateId}.`);
      territoryStatus.textContent = "Selecione um município no mapa ou na lista.";
      if (zoomId) {
        const target = municipalityLayer.getLayers().find((layer) => String(layer.feature.properties.code_muni) === zoomId);
        if (!target) throw new Error("Limite do município selecionado não encontrado.");
        map.fitBounds(target.getBounds(), { padding: [20, 20] });
      }
    } catch (error) {
      if (version !== selectionVersion) return;
      territoryStatus.textContent = `Não foi possível carregar os municípios: ${error.message}`;
      territoryStatus.classList.add("error");
    }
  }

  function selectState(id, zoom) {
    if (!catalog) return;
    const item = catalog.estados.find((entry) => entry.id === id);
    if (!item) { territoryStatus.textContent = "Estado não encontrado no catálogo."; territoryStatus.classList.add("error"); return; }
    if (municipalityLayer && stateSelection?.id !== id) {
      map.removeLayer(municipalityLayer);
      municipalityLayer = null;
    }
    stateSelection = { id, name: item.nome };
    const version = ++selectionVersion;
    territoryStatus.classList.remove("error");
    setSelection("estados", id, item.nome);
    if (zoom && stateLayer) {
      const target = stateLayer.getLayers().find((layer) => layer.feature.properties.abbrev_state === id);
      if (target) map.fitBounds(target.getBounds(), { padding: [20, 20] });
    }
    showMunicipalities(id, version, null);
  }

  function selectMunicipality(id, zoom) {
    if (!catalog) return;
    const item = catalog.municipios.find((entry) => entry.id === id);
    if (!item) { territoryStatus.textContent = "Município não encontrado no catálogo."; territoryStatus.classList.add("error"); return; }
    const state = catalog.estados.find((entry) => entry.id === item.uf);
    if (!state) { territoryStatus.textContent = "Estado do município não encontrado."; territoryStatus.classList.add("error"); return; }
    if (municipalityLayer && stateSelection?.id !== state.id) {
      map.removeLayer(municipalityLayer);
      municipalityLayer = null;
    }
    stateSelection = { id: state.id, name: state.nome };
    const version = ++selectionVersion;
    territoryStatus.classList.remove("error");
    setSelection("municipios", id, item.nome);
    showMunicipalities(state.id, version, zoom ? id : null);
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
          if (!showPoint(event.containerPoint)) selectState(feature.properties.abbrev_state, true);
        }),
      }).addTo(map);
      territoryStatus.classList.remove("error");
      territoryStatus.textContent = "Selecione um estado no mapa ou na lista.";
      if (areaType.value !== "amazonia") {
        setAreaOptions(areaType.value);
        area.dispatchEvent(new Event("change"));
      }
      render();
    } catch (error) {
      territoryStatus.classList.add("error");
      territoryStatus.textContent = `Não foi possível carregar os territórios: ${error.message}`;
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

  for (const button of periodButtons) button.addEventListener("click", () => {
    currentWindow = button.dataset.fireWindow;
    for (const option of periodButtons) {
      const active = option === button;
      option.classList.toggle("active", active);
      option.setAttribute("aria-pressed", String(active));
    }
    load();
  });
  satellite.addEventListener("change", render);
  areaType.addEventListener("change", () => {
    if (areaType.value === "amazonia") { selectAmazonia(true); return; }
    setAreaOptions(areaType.value);
    area.dispatchEvent(new Event("change"));
  });
  area.addEventListener("change", () => {
    if (!catalog) return;
    const item = catalog[areaType.value].find((entry) => entry.id === area.value);
    if (!item) { territoryStatus.textContent = "Território não encontrado."; territoryStatus.classList.add("error"); return; }
    if (areaType.value === "estados") selectState(item.id, true);
    else if (areaType.value === "municipios") selectMunicipality(item.id, true);
    else {
      selectionVersion += 1;
      stateSelection = null;
      if (municipalityLayer) { map.removeLayer(municipalityLayer); municipalityLayer = null; }
      territoryStatus.classList.remove("error");
      territoryStatus.textContent = "Contagem por área; o limite dessa área ainda não é exibido.";
      setSelection(areaType.value, item.id, item.nome);
    }
  });
  map.on("click", (event) => { if (visible) showPoint(event.containerPoint); });
  loadTerritories();
  load();
  return {
    setVisible(value) {
      visible = value;
      boundaryPane.style.pointerEvents = value ? "auto" : "none";
      if (value) {
        fireLayer.addTo(map);
        render();
      } else {
        if (map.hasLayer(fireLayer)) map.removeLayer(fireLayer);
        $("map-description").textContent = "Anomalia · grade de 5 km";
      }
    },
  };
}
