const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const source = "./data/live/areas_prioritarias.geojson";
const pointsSource = "./data/live/focos_areas_prioritarias.json";
const territoryKinds = ["estados", "municipios", "ucs", "tis"];
const labels = {
  aumentando: "Aumento das detecções",
  reduzindo: "Redução das detecções",
  estavel: "Detecções estáveis",
  nova_atividade: "Nova atividade detectada",
};
const directions = { aumentando: "↗", reduzindo: "↘", estavel: "→", nova_atividade: "↗" };
const symbolRadiusMeters = 187.5;
let gradientSequence = 0;

function dateLabel(value) {
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

function dailyBackground(series) {
  const namespace = "http://www.w3.org/2000/svg";
  const create = (name) => document.createElementNS(namespace, name);
  const svg = create("svg");
  svg.classList.add("priority-area-background");
  svg.setAttribute("viewBox", "0 0 600 100");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const gradient = create("linearGradient");
  const gradientId = `priority-area-gradient-${++gradientSequence}`;
  gradient.setAttribute("id", gradientId);
  gradient.setAttribute("x1", "0");
  gradient.setAttribute("y1", "0");
  gradient.setAttribute("x2", "0");
  gradient.setAttribute("y2", "1");
  for (const [offset, opacity] of [["0%", ".12"], ["100%", "0"]]) {
    const stop = create("stop");
    stop.setAttribute("offset", offset);
    stop.setAttribute("stop-color", "currentColor");
    stop.setAttribute("stop-opacity", opacity);
    gradient.append(stop);
  }
  const definitions = create("defs");
  definitions.append(gradient);
  const max = Math.max(0, ...series.map((day) => day.contagem));
  const points = series.map((day, i) => `${8 + i * 584 / Math.max(1, series.length - 1)},${max ? 90 - day.contagem / max * 80 : 90}`).join(" ");
  const area = create("polygon");
  area.setAttribute("points", `8,100 ${points} 592,100`);
  area.setAttribute("fill", `url(#${gradientId})`);
  area.classList.add("priority-spark-fill");
  const line = create("polyline");
  line.classList.add("priority-spark-line");
  line.setAttribute("points", points);
  line.setAttribute("vector-effect", "non-scaling-stroke");
  line.setAttribute("pathLength", "1");
  svg.append(definitions, area, line);
  const dot = document.createElement("span");
  dot.className = "priority-spark-dot";
  dot.setAttribute("aria-hidden", "true");
  const y = max ? 90 - series[series.length - 1].contagem / max * 80 : 90;
  dot.style.bottom = `${44 * (1 - y / 100)}%`;
  return [svg, dot];
}

function validate(data) {
  const meta = data?.metadata;
  const start = Date.parse(meta?.inicio_utc_inclusivo);
  const end = Date.parse(meta?.fim_utc_exclusivo);
  if (data?.type !== "FeatureCollection" || !Array.isArray(data.features) ||
      !Number.isFinite(start) || start % 86400000 !== 0 || end - start !== 7 * 86400000) {
    throw new Error("Período ou estrutura das áreas inválidos.");
  }
  const ids = new Set();
  for (const feature of data.features) {
    const p = feature.properties;
    if (!p || ids.has(p.id_ensaio) || p.id_ensaio == null ||
        !["Polygon", "MultiPolygon"].includes(feature.geometry?.type) ||
        !Number.isFinite(p.centro_aproximado?.lat) || !Number.isFinite(p.centro_aproximado?.lon) ||
        !Array.isArray(p.serie_diaria) || p.serie_diaria.length !== 7 || !labels[p.atividade_observada?.classificacao] ||
        ![p.atividade_observada.tres_dias_anteriores, p.atividade_observada.ultimos_tres_dias].every((v) => Number.isSafeInteger(v) && v >= 0) ||
        !(p.atividade_observada.variacao_percentual === null || Number.isFinite(p.atividade_observada.variacao_percentual))) {
      throw new Error("Área prioritária ou série diária inválida.");
    }
    ids.add(p.id_ensaio);
    const validMembership = (membership, kinds) => membership && kinds.every((kind) =>
      Array.isArray(membership[kind]) && membership[kind].every((id) => typeof id === "string" && id) &&
      new Set(membership[kind]).size === membership[kind].length);
    if (!validMembership(p.areas, territoryKinds) || !p.areas_por_estado ||
        typeof p.areas_por_estado !== "object" || Array.isArray(p.areas_por_estado) ||
        Object.keys(p.areas_por_estado).length !== p.areas.estados.length ||
        p.areas.estados.some((state) => {
          const membership = p.areas_por_estado[state];
          return !validMembership(membership, territoryKinds.slice(1)) ||
            territoryKinds.slice(1).some((kind) => membership[kind].some((id) => !p.areas[kind].includes(id)));
        })) {
      throw new Error("Cruzamento territorial das áreas inválido ou indisponível.");
    }
    for (let i = 0; i < p.serie_diaria.length; i++) {
      const day = p.serie_diaria[i];
      if (day.data_utc !== new Date(start + i * 86400000).toISOString().slice(0, 10) ||
          !Number.isSafeInteger(day.contagem) || day.contagem < 0 ||
          !Number.isSafeInteger(day.frp_disponiveis) || day.frp_disponiveis < 0 || day.frp_disponiveis > day.contagem ||
          ![day.frp_mediana, day.frp_soma].every((v) => v === null || (Number.isFinite(v) && v >= 0)) ||
          (day.frp_disponiveis === 0 ? day.frp_mediana !== null || day.frp_soma !== null :
            day.frp_mediana === null || day.frp_soma === null)) {
        throw new Error("Série diária ou FRP inválido.");
      }
    }
    if (p.atividade_observada.tres_dias_anteriores !== p.serie_diaria.slice(1, 4).reduce((sum, day) => sum + day.contagem, 0) ||
        p.atividade_observada.ultimos_tres_dias !== p.serie_diaria.slice(4, 7).reduce((sum, day) => sum + day.contagem, 0)) {
      throw new Error("Tendência inconsistente com a série diária.");
    }
    const trend = p.atividade_observada;
    const previous = trend.tres_dias_anteriores;
    const current = trend.ultimos_tres_dias;
    const delta = current - previous;
    const expected = previous === 0 ? (current === 0 ? "estavel" : "nova_atividade") :
      5 * delta > previous ? "aumentando" : 5 * delta < -previous ? "reduzindo" : "estavel";
    const percentage = previous === 0 ? (current === 0 ? 0 : null) : 100 * delta / previous;
    if (trend.classificacao !== expected ||
        (percentage === null ? trend.variacao_percentual !== null :
          trend.variacao_percentual === null || Math.abs(trend.variacao_percentual - percentage) > 1e-8)) {
      throw new Error("Classificação ou variação inconsistente com as contagens.");
    }
  }
}

export function initPriorityAreas(map, L, territory, showTerritorialPanel) {
  const styles = getComputedStyle(document.documentElement);
  const dayColors = Array.from({ length: 7 }, (_, index) =>
    styles.getPropertyValue(`--priority-day-${index + 1}`).trim());
  const pane = map.createPane("priorityPane");
  pane.style.zIndex = "460";
  const layer = L.geoJSON(null, {
    pane: "priorityPane",
    style: () => ({ color: "#f7c77d", weight: 1.5, fillColor: "#d89047", fillOpacity: 0.3 }),
    onEachFeature(feature, item) {
      item.on("click", () => {
        showTerritorialPanel();
        select(feature.properties.id_ensaio, false, true);
      });
    },
  });
  let visible = false;
  let categoryVisible = true;
  let request = 0;
  let data = null;
  let pointsData = null;
  let pointsRequest = null;
  let selectedPoints = null;
  let expandedId = null;
  let selectedId = null;
  let revealTimer;
  let filteredKey = null;
  const detailSection = $("priority-detail-section");
  const storage = $("priority-detail-storage");
  const cards = new Map();
  const PointsLayer = L.Layer.extend({
    onAdd(currentMap) {
      this.map = currentMap;
      this.canvas = L.DomUtil.create("canvas", "hex-canvas");
      this.canvas.setAttribute("aria-hidden", "true");
      pane.appendChild(this.canvas);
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
      context.textAlign = "center";
      context.textBaseline = "middle";
      const zoomScale = 256 * 2 ** this.map.getZoom() / (2 * Math.PI * 6378137);
      for (const [lon, lat, day] of selectedPoints) {
        const point = this.map.latLngToContainerPoint([lat, lon]);
        const latitude = Math.max(-85.05112878, Math.min(85.05112878, lat));
        const radius = symbolRadiusMeters * zoomScale / Math.cos(latitude * Math.PI / 180);
        if (point.x + radius < 0 || point.y + radius < 0 ||
            point.x - radius > size.x || point.y - radius > size.y) continue;
        context.beginPath();
        context.strokeStyle = dayColors[day - 1];
        context.lineWidth = Math.max(0.5, radius * 0.07);
        context.arc(point.x, point.y, radius, 0, Math.PI * 2);
        context.stroke();
        const fontSize = radius * 1.15;
        if (fontSize >= 5) {
          context.font = `600 ${fontSize}px sans-serif`;
          context.strokeStyle = "#0d1117";
          context.lineWidth = Math.max(0.75, fontSize * 0.12);
          context.strokeText(String(day), point.x, point.y);
          context.fillStyle = dayColors[day - 1];
          context.fillText(String(day), point.x, point.y);
        }
      }
    },
  });
  const pointsLayer = new PointsLayer();

  function syncLayer() {
    if (visible && categoryVisible) {
      if (!map.hasLayer(layer)) layer.addTo(map);
    } else if (map.hasLayer(layer)) {
      map.removeLayer(layer);
    }
    if (visible && categoryVisible && selectedPoints) {
      if (!map.hasLayer(pointsLayer)) pointsLayer.addTo(map);
      else pointsLayer.schedule();
    } else if (map.hasLayer(pointsLayer)) {
      map.removeLayer(pointsLayer);
    }
  }

  async function showSelectedPoints(feature) {
    const currentData = data;
    const id = feature.properties.id_ensaio;
    selectedPoints = null;
    syncLayer();
    const status = $("priority-foci-status");
    const ageDetails = $("priority-age-details");
    ageDetails.hidden = true;
    ageDetails.open = false;
    status.classList.remove("error");
    status.textContent = "Carregando focos da área selecionada…";
    try {
      if (!pointsData) {
        if (!pointsRequest) {
          pointsRequest = (async () => {
            const response = await fetch(pointsSource, { cache: "no-store" });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const result = await response.json();
            for (const key of ["gerado_em_utc", "inicio_utc_inclusivo", "fim_utc_exclusivo"]) {
              if (!currentData.metadata[key] || result.metadata?.[key] !== currentData.metadata[key]) {
                throw new Error("Os focos não correspondem à atualização das áreas.");
              }
            }
            if (!result.areas || typeof result.areas !== "object" || Array.isArray(result.areas)) {
              throw new Error("Formato dos focos por área inválido.");
            }
            for (const area of currentData.features) {
              const entry = result.areas[area.properties.id_ensaio];
              const points = entry?.pontos;
              const count = area.properties.serie_diaria.reduce((sum, day) => sum + day.contagem, 0);
              const latest = Date.parse(entry?.mais_recente_utc);
              if (!Array.isArray(points) || points.length !== count || points.some((point) =>
                !Array.isArray(point) || point.length !== 3 ||
                !Number.isFinite(point[0]) || !Number.isFinite(point[1]) ||
                Math.abs(point[0]) > 180 || Math.abs(point[1]) > 90 ||
                !Number.isInteger(point[2]) || point[2] < 1 || point[2] > 7) ||
                (count === 0 ? entry?.mais_recente_utc !== null :
                  !Number.isFinite(latest) || latest < Date.parse(currentData.metadata.inicio_utc_inclusivo) ||
                  latest >= Date.parse(currentData.metadata.fim_utc_exclusivo) || !points.some((point) => point[2] === 1))) {
                throw new Error("Focos inconsistentes com as estatísticas das áreas.");
              }
            }
            return result.areas;
          })();
        }
        const pending = pointsRequest;
        try {
          const result = await pending;
          if (currentData !== data) return;
          pointsData = result;
        } finally {
          if (pointsRequest === pending) pointsRequest = null;
        }
      }
      if (currentData !== data || selectedId !== id) return;
      const entry = pointsData[id];
      selectedPoints = [...entry.pontos].sort((a, b) => b[2] - a[2]);
      const latest = entry.mais_recente_utc
        ? `${dateLabel(entry.mais_recente_utc.slice(0, 10))} ${entry.mais_recente_utc.slice(11).replace(/(?:Z|\+00:00)$/, "")} UTC`
        : "indisponível";
      status.textContent = `Área ${id} · ${number.format(selectedPoints.length)} focos no envoltório · 7 dias UTC. Mais recente: ${latest}.`;
      const totals = Array(7).fill(0);
      for (const point of selectedPoints) totals[point[2] - 1] += 1;
      const table = $("priority-age-values");
      table.replaceChildren();
      for (let i = 0; i < totals.length; i++) {
        const row = document.createElement("tr");
        for (const [index, value] of [String(i + 1), `${i * 24} a menos de ${(i + 1) * 24}h`, number.format(totals[i])].entries()) {
          const cell = document.createElement("td");
          if (index === 0) {
            const swatch = document.createElement("i");
            swatch.className = "priority-age-swatch";
            swatch.dataset.priorityDay = String(i + 1);
            swatch.setAttribute("aria-hidden", "true");
            cell.append(swatch);
          }
          cell.append(document.createTextNode(value));
          row.append(cell);
        }
        table.append(row);
      }
      ageDetails.hidden = false;
      syncLayer();
    } catch (error) {
      if (currentData !== data || selectedId !== id) return;
      status.classList.add("error");
      status.textContent = `Não foi possível exibir os focos: ${error.message}`;
    }
  }

  function closeExpanded() {
    clearTimeout(revealTimer);
    if (expandedId === null) return;
    const card = cards.get(expandedId);
    if (card.panel.contains(document.activeElement)) card.button.focus();
    card.button.setAttribute("aria-expanded", "false");
    card.button.querySelector(".priority-area-chevron").textContent = "+";
    card.panel.inert = true;
    card.item.classList.remove("is-expanded");
    expandedId = null;
  }

  function clearSelection() {
    const card = cards.get(selectedId);
    closeExpanded();
    selectedId = null;
    selectedPoints = null;
    card.item.classList.remove("is-selected");
    card.button.querySelector(".priority-area-selected").hidden = true;
    card.button.setAttribute("aria-label", card.label);
    layer.setStyle({ weight: 1.5, color: "#f7c77d", fillOpacity: 0.3 });
    $("priority-detail-status").textContent = "Selecione uma área no mapa ou na lista.";
    syncLayer();
  }

  function select(id, zoom, reveal = false) {
    if (!data) return;
    const feature = data.features.find((item) => item.properties.id_ensaio === id);
    if (!feature) throw new Error("Área selecionada não encontrada.");
    const p = feature.properties;
    const previous = expandedId === null ? null : cards.get(expandedId);
    const previousHeight = previous ? previous.panel.firstElementChild.getBoundingClientRect().height : 0;
    closeExpanded();
    const card = cards.get(id);
    if (previous && previous !== card && previousHeight) {
      const spacer = document.createElement("div");
      spacer.setAttribute("aria-hidden", "true");
      spacer.style.height = `${previousHeight}px`;
      previous.panel.firstElementChild.append(spacer);
      setTimeout(() => spacer.remove(), 350);
    }
    card.panel.firstElementChild.replaceChildren(detailSection);
    card.panel.inert = false;
    card.button.setAttribute("aria-expanded", "true");
    card.button.querySelector(".priority-area-chevron").textContent = "−";
    card.item.classList.add("is-expanded");
    expandedId = id;
    if (selectedId !== id) document.querySelector(".priority-chart-details").open = false;
    selectedId = id;
    showSelectedPoints(feature);
    $("priority-detail-status").textContent = "";
    $("priority-detail").hidden = false;
    const trend = p.atividade_observada;
    const variation = trend.variacao_percentual === null ? "" : ` · ${trend.variacao_percentual > 0 ? "+" : ""}${number.format(trend.variacao_percentual)}%`;
    $("priority-trend").textContent = `${labels[trend.classificacao]}${variation} · ${number.format(trend.tres_dias_anteriores)} → ${number.format(trend.ultimos_tres_dias)} focos (${dateLabel(p.serie_diaria[1].data_utc)}–${dateLabel(p.serie_diaria[3].data_utc)} vs. ${dateLabel(p.serie_diaria[4].data_utc)}–${dateLabel(p.serie_diaria[6].data_utc)} UTC)`;
    const chart = $("priority-chart");
    chart.dataset.trend = trend.classificacao;
    $("priority-detail").dataset.trend = trend.classificacao;
    const table = $("priority-daily");
    chart.replaceChildren();
    table.replaceChildren();
    const maximum = Math.max(...p.serie_diaria.map((item) => item.contagem));
    const axis = document.createElement("span");
    axis.className = "priority-chart-axis";
    const top = document.createElement("span");
    top.textContent = number.format(maximum);
    const zero = document.createElement("span");
    zero.textContent = "0";
    axis.append(top, zero);
    const plot = document.createElement("span");
    plot.className = "priority-chart-plot";
    chart.append(axis, plot);
    for (const day of p.serie_diaria) {
      const bar = document.createElement("span");
      bar.className = "priority-chart-bar";
      bar.style.setProperty("--height", `${maximum ? day.contagem / maximum * 100 : 0}%`);
      bar.title = `${dateLabel(day.data_utc)}: ${number.format(day.contagem)} focos`;
      const column = document.createElement("span");
      column.className = "priority-chart-column";
      const barArea = document.createElement("span");
      barArea.className = "priority-chart-bar-area";
      barArea.append(bar);
      const label = document.createElement("span");
      label.className = "priority-chart-date";
      label.textContent = dateLabel(day.data_utc).slice(0, 5);
      column.append(barArea, label);
      plot.append(column);
      const row = document.createElement("tr");
      for (const value of [
        dateLabel(day.data_utc), number.format(day.contagem),
        day.frp_mediana === null ? "—" : number.format(day.frp_mediana),
        day.frp_soma === null ? "—" : number.format(day.frp_soma),
        number.format(day.frp_disponiveis),
      ]) {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.append(cell);
      }
      table.append(row);
    }
    $("priority-frp-note").textContent = "FRP usa apenas valores disponíveis; soma em MW é a soma das potências das detecções, não energia. — indica dado indisponível.";
    for (const [cardId, entry] of cards) {
      entry.item.classList.toggle("is-selected", cardId === selectedId);
      entry.button.querySelector(".priority-area-selected").hidden = cardId !== selectedId;
      entry.button.setAttribute("aria-label", `${entry.label}${cardId === selectedId ? " Selecionada no mapa." : ""}`);
    }
    layer.eachLayer((item) => {
      const active = item.feature.properties.id_ensaio === id;
      item.setStyle({ weight: active ? 3 : 1.5, color: active ? "#ffffff" : "#f7c77d", fillOpacity: active ? 0 : 0.3 });
      if (active && zoom) map.fitBounds(item.getBounds(), { padding: [30, 30], maxZoom: 11 });
    });
    if (reveal) {
      const revealCard = () => {
        if (expandedId !== id) return;
        const mobile = window.matchMedia("(max-width: 800px)").matches;
        let precedingCard = card.item.previousElementSibling;
        while (precedingCard?.hidden) precedingCard = precedingCard.previousElementSibling;
        let nextCard = card.item.nextElementSibling;
        while (nextCard?.hidden) nextCard = nextCard.nextElementSibling;
        const target = !mobile && precedingCard && nextCard ? precedingCard : card.button;
        target.scrollIntoView({ block: "start", inline: "nearest", behavior: "auto" });
        if (mobile) {
          const mapArea = document.querySelector(".map-area");
          const visibleTop = mapArea.getBoundingClientRect().bottom + 8;
          window.scrollBy({ top: card.button.getBoundingClientRect().top - visibleTop, behavior: "auto" });
        }
      };
      revealCard();
      revealTimer = setTimeout(revealCard, 350);
    }
  }

  function updateFilter() {
    if (!visible || !territory.isPriorityMode() || !data) return;
    const features = data.features.filter((feature) => territory.matchesPrioritySelection(feature.properties));
    const ids = new Set(features.map((feature) => feature.properties.id_ensaio));
    if (selectedId !== null && !ids.has(selectedId)) clearSelection();
    const key = JSON.stringify([...ids]);
    if (filteredKey !== key) {
      filteredKey = key;
      for (const [id, card] of cards) card.item.hidden = !ids.has(id);
      layer.clearLayers();
      layer.addData({ type: "FeatureCollection", features });
      if (selectedId !== null) layer.eachLayer((item) => {
        if (item.feature.properties.id_ensaio === selectedId) {
          item.setStyle({ weight: 3, color: "#ffffff", fillOpacity: 0 });
        }
      });
      syncLayer();
    }
    $("priority-count").textContent = `${number.format(features.length)} áreas`;
    $("priority-detail-status").textContent = features.length
      ? selectedId === null ? "Selecione uma área no mapa ou na lista." : ""
      : "Nenhuma área prioritária intersecta a seleção territorial.";
  }

  async function load() {
    const currentRequest = ++request;
    data = null;
    filteredKey = null;
    territory.setPriorityFeatures(null);
    pointsData = null;
    pointsRequest = null;
    selectedPoints = null;
    syncLayer();
    layer.clearLayers();
    closeExpanded();
    storage.append(detailSection);
    cards.clear();
    selectedId = null;
    $("priority-list").replaceChildren();
    $("priority-count").textContent = "";
    $("priority-detail").hidden = true;
    $("priority-detail-status").textContent = "Selecione uma área no mapa ou na lista.";
    $("priority-status").classList.remove("error");
    $("priority-status").textContent = "Carregando áreas prioritárias…";
    try {
      const response = await fetch(source, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      validate(result);
      if (currentRequest !== request) return;
      data = result;
      const start = dateLabel(result.metadata.inicio_utc_inclusivo.slice(0, 10));
      const end = dateLabel(new Date(Date.parse(result.metadata.fim_utc_exclusivo) - 86400000).toISOString().slice(0, 10));
      const stale = Date.now() - Date.parse(result.metadata.fim_utc_exclusivo) > 2 * 86400000;
      $("priority-status").textContent = `Atualização automática: ${start} a ${end} UTC. ${stale ? "Dados desatualizados; verifique a atualização. " : ""}Registros provisórios; cobertura não garantida.`;
      const list = $("priority-list");
      for (const [index, feature] of data.features.entries()) {
        const id = feature.properties.id_ensaio;
        const total = feature.properties.serie_diaria.reduce((sum, day) => sum + day.contagem, 0);
        const item = document.createElement("div");
        item.className = "priority-area-item";
        item.dataset.trend = feature.properties.atividade_observada.classificacao;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "territory-rank-item priority-area-button";
        button.dataset.id = String(id);
        button.id = `priority-area-header-${index}`;
        button.setAttribute("aria-expanded", "false");
        button.setAttribute("aria-controls", `priority-area-details-${index}`);
        const name = document.createElement("span");
        name.className = "priority-area-name";
        name.textContent = `Área ${id}`;
        const location = document.createElement("span");
        location.className = "priority-area-location";
        const area = feature.properties.area_envoltorio_ha_epsg5880;
        const areaLabel = Number.isFinite(area) && area > 0
          ? `Envoltório: ${number.format(area)} ha`
          : "Área do envoltório indisponível";
        location.textContent = Number.isFinite(area) && area > 0 ? `${number.format(area)} ha` : areaLabel;
        const count = document.createElement("strong");
        count.className = "priority-area-count";
        count.textContent = number.format(total);
        const countLabel = document.createElement("span");
        countLabel.className = "priority-area-count-label";
        countLabel.textContent = "Focos · 7 dias";
        const trend = document.createElement("span");
        trend.className = "priority-area-trend";
        const classification = feature.properties.atividade_observada.classificacao;
        trend.textContent = `${directions[classification]} ${labels[classification]}`;
        const selected = document.createElement("span");
        selected.className = "priority-area-selected";
        selected.textContent = "Selecionada";
        selected.hidden = true;
        const chevron = document.createElement("span");
        chevron.className = "priority-area-chevron";
        chevron.textContent = "+";
        chevron.setAttribute("aria-hidden", "true");
        const daily = feature.properties.serie_diaria
          .map((day) => `${dateLabel(day.data_utc)}: ${number.format(day.contagem)}`).join("; ");
        const label = `Área ${id}; ${areaLabel}; ${number.format(total)} focos em 7 dias; ${trend.textContent}. Focos por dia UTC: ${daily}.`;
        button.setAttribute("aria-label", label);
        button.append(...dailyBackground(feature.properties.serie_diaria), name, count, location, countLabel, trend, selected, chevron);
        const panel = document.createElement("div");
        panel.className = "priority-area-details";
        panel.id = `priority-area-details-${index}`;
        panel.setAttribute("role", "region");
        panel.setAttribute("aria-labelledby", button.id);
        panel.inert = true;
        panel.append(document.createElement("div"));
        item.append(button, panel);
        cards.set(id, { item, button, panel, label });
        button.addEventListener("click", () => {
          if (expandedId === id) clearSelection();
          else select(id, true);
        });
        list.append(item);
      }
      territory.setPriorityFeatures(data.features);
      updateFilter();
    } catch (error) {
      if (currentRequest !== request) return;
      data = null;
      territory.setPriorityFeatures(null);
      layer.clearLayers();
      $("priority-list").replaceChildren();
      $("priority-count").textContent = "";
      $("priority-detail").hidden = true;
      $("priority-status").classList.add("error");
      $("priority-status").textContent = `Não foi possível carregar as áreas: ${error.message}`;
      $("priority-detail-status").textContent = "Dados indisponíveis.";
    }
  }

  territory.onSelectionChange(updateFilter);
  return {
    setVisible(value) {
      visible = value;
      if (visible && !data) load();
      else if (visible) updateFilter();
      syncLayer();
    },
    setCategoryVisible(value) {
      categoryVisible = value;
      syncLayer();
    },
  };
}
