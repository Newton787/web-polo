const $ = (id) => document.getElementById(id);
const formatNumber = new Intl.NumberFormat("pt-BR");
const formatTime = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "short", timeZone: "UTC",
});
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Manaus";
const formatLocalTime = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "short", timeZone: localZone,
});

export function initOperationalFires(map, L) {
  const enabled = $("fires-enabled");
  const windowSelect = $("fires-window");
  const satellite = $("fires-satellite");
  const areaType = $("fires-area-type");
  const area = $("fires-area");
  const areaLabel = $("fires-area-label");
  const status = $("fires-status");
  const layer = L.layerGroup().addTo(map);
  const renderer = L.canvas({ padding: 0.3 });
  const styles = getComputedStyle(document.documentElement);
  const colors = {
    "NOAA-20": styles.getPropertyValue("--chart-yellow").trim(),
    "NOAA-21": styles.getPropertyValue("--chart-blue").trim(),
  };
  let catalog;
  let data;
  let request;

  function populateAreas() {
    area.replaceChildren();
    const show = areaType.value !== "amazonia";
    area.hidden = !show;
    areaLabel.hidden = !show;
    if (!show || !catalog) return;
    const areas = catalog[areaType.value];
    if (!Array.isArray(areas)) throw new Error("Catálogo territorial inválido.");
    areas.slice().sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")).forEach((item) => {
      if (typeof item.id !== "string" || typeof item.nome !== "string") throw new Error("Território inválido.");
      const suffix = item.uf || item.esfera;
      area.add(new Option(`${item.nome}${suffix ? ` — ${suffix}` : ""} (${item.id})`, item.id));
    });
  }

  function popupFor(properties) {
    const content = document.createElement("div");
    content.className = "fire-popup";
    const heading = document.createElement("strong");
    heading.textContent = `Foco ${properties.satellite}`;
    const date = document.createElement("div");
    date.textContent = `${formatTime.format(new Date(properties.acq_datetime_utc))} UTC`;
    const localDate = document.createElement("div");
    localDate.textContent = `${formatLocalTime.format(new Date(properties.acq_datetime_utc))} (${localZone})`;
    const frp = document.createElement("div");
    frp.textContent = properties.frp === null ? "FRP: indisponível" : `FRP: ${formatNumber.format(properties.frp)} MW`;
    content.append(heading, date, localDate, frp);
    return content;
  }

  function render() {
    layer.clearLayers();
    if (!enabled.checked || !data) return;
    const selected = data.features.filter((feature) => {
      const p = feature.properties;
      return (satellite.value === "ambos" || p.satellite === satellite.value) &&
        (areaType.value === "amazonia" || p.areas[areaType.value].includes(area.value));
    });
    for (const feature of selected) {
      const [lon, lat] = feature.geometry.coordinates;
      const marker = L.circleMarker([lat, lon], {
        renderer, radius: 3, stroke: false, fillOpacity: 0.85,
        fillColor: colors[feature.properties.satellite],
        bubblingMouseEvents: false,
      });
      marker.bindPopup(() => popupFor(feature.properties));
      layer.addLayer(marker);
    }
    const meta = data.metadata;
    status.classList.remove("error");
    const stale = Date.now() - Date.parse(meta.end_utc_inclusive) > 18 * 60 * 60 * 1000;
    const start = new Date(meta.start_utc_exclusive);
    const end = new Date(meta.end_utc_inclusive);
    status.textContent = `${formatNumber.format(selected.length)} focos · ${formatTime.format(start)}–${formatTime.format(end)} UTC · ${formatLocalTime.format(start)}–${formatLocalTime.format(end)} (${localZone}). ${meta.source}. Dados provisórios.${stale ? " Atualização atrasada." : ""}`;
  }

  async function load() {
    if (request) request.abort();
    layer.clearLayers();
    data = null;
    if (!enabled.checked) {
      status.classList.remove("error");
      status.textContent = "Ative a camada para consultar os focos.";
      return;
    }
    const current = new AbortController();
    request = current;
    status.classList.remove("error");
    status.textContent = "Carregando focos e territórios…";
    try {
      const paths = [`./data/live/focos_${windowSelect.value}.geojson`];
      if (!catalog) paths.push("./data/live/territorios_focos.json");
      const responses = await Promise.all(paths.map((path) => fetch(path, { cache: "no-store", signal: current.signal })));
      for (const response of responses) {
        if (!response.ok) throw new Error(`Dados indisponíveis (HTTP ${response.status}).`);
      }
      const payloads = await Promise.all(responses.map((response) => response.json()));
      if (current !== request || !enabled.checked) return;
      const next = payloads[0];
      if (next.type !== "FeatureCollection" || !Array.isArray(next.features) || !next.metadata ||
          Number.isNaN(Date.parse(next.metadata.start_utc_exclusive)) || Number.isNaN(Date.parse(next.metadata.end_utc_inclusive)) ||
          typeof next.metadata.source !== "string" ||
          next.features.some((f) => f.geometry?.type !== "Point" || !Array.isArray(f.geometry.coordinates) ||
            f.geometry.coordinates.length !== 2 || f.geometry.coordinates.some((v) => !Number.isFinite(v)) ||
            !["NOAA-20", "NOAA-21"].includes(f.properties?.satellite) ||
            Number.isNaN(Date.parse(f.properties.acq_datetime_utc)) ||
            !f.properties.areas || ["estados", "municipios", "ucs", "tis"].some((key) => !Array.isArray(f.properties.areas[key])))) {
        throw new Error("Formato dos focos operacionais inválido.");
      }
      if (!catalog) {
        catalog = payloads[1];
        populateAreas();
      }
      data = next;
      render();
    } catch (error) {
      if (error.name === "AbortError" || current !== request) return;
      status.classList.add("error");
      status.textContent = `Não foi possível carregar os focos: ${error.message}`;
    }
  }

  enabled.addEventListener("change", load);
  windowSelect.addEventListener("change", load);
  satellite.addEventListener("change", render);
  area.addEventListener("change", render);
  areaType.addEventListener("change", () => {
    try {
      populateAreas();
      render();
    } catch (error) {
      layer.clearLayers();
      status.classList.add("error");
      status.textContent = `Não foi possível selecionar o território: ${error.message}`;
    }
  });
}
