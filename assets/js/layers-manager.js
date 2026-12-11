import { GOES_LAYERS, GoesTimelineController } from "./goes19-player.js?v=12";
import { createSentinelLayer } from "./sentinel2-layer.js?v=3";
import { formatDateTime, getTimeZone, onTimeZoneChange } from "./time-zone.js";
import { FIRE_AGE_BANDS } from "./fire-age.js?v=2";
import { DISTRIBUTION_LEGEND } from "./grid.js?v=3";

const layerDefinitions = [
  { id: "tis", name: "Terras indígenas", category: "vector", color: "#d99b53", path: "./data/live/limites_tis.geojson",
    description: "Limites de terras indígenas exibidos como referência cartográfica, sem alterar recortes ou estatísticas." },
  { id: "ucs", name: "Unidades de conservação", category: "vector", color: "#65b783", composite: true, path: "./data/live/limites_ucs.geojson",
    description: "Limites de unidades de conservação por esfera federal, estadual ou municipal. A seleção das esferas afeta apenas o mapa de referência." },
  { id: "municipios", name: "Limites municipais", category: "vector", color: "#8aa8c2", path: "./data/live/limites_municipios.geojson",
    description: "Limites municipais exibidos como referência cartográfica, sem alterar recortes ou estatísticas." },
  { id: "sentinel2", name: "Sentinel-2 · imagem recente", category: "satellite", color: "#629f76", raster: true, sentinel: true,
    description: "Cor natural Sentinel-2 L2A, 10 m, com a cena mais recente por quadrícula nos últimos 90 dias e até 20% de nuvens por cena. O limite é calculado para a cena inteira e não garante céu limpo no centro; pode haver lacunas. Independente do player temporal; disponível até a escala aproximada de 1:1.500.000 (96 dpi)." },
  ...GOES_LAYERS.map((entry) => ({ ...entry, category: "nrt" })),
];
const catalogCategories = [
  { id: "vector", name: "Vetoriais" },
  { id: "nrt", name: "Imagens NRT" },
  { id: "satellite", name: "Imagens de satélite" },
];
const ucSpheres = [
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
};

export function initLayersManager(map, L, basemapLayers, territorialLayer) {
  const panel = document.getElementById("layers-panel");
  const addButton = document.getElementById("layers-add");
  const catalog = document.getElementById("layers-catalog");
  const closeButton = document.getElementById("layers-catalog-close");
  const search = document.getElementById("layers-search");
  const catalogItems = document.getElementById("layers-catalog-items");
  const emptySearch = document.getElementById("layers-search-empty");
  const list = document.getElementById("layers-list");
  const status = document.getElementById("layers-status");
  const catalogStatus = document.getElementById("layers-catalog-status");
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
  const basemap = { id: "basemap", name: "Cartográfico escuro", color: "#20242a", visible: true, opacity: 100, lastOpacity: 100,
    description: "Mapa cartográfico escuro usado como fundo de referência. Sua visibilidade e opacidade podem ser ajustadas." };
  let dragged = null;
  let goes = null;
  const sentinel = definitions.find((entry) => entry.sentinel);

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

  function setStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle("error", error);
    catalogStatus.textContent = message;
    catalogStatus.classList.toggle("error", error);
  }

  function normalized(value) {
    return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR");
  }

  function setCatalogOpen(open) {
    catalog.hidden = !open;
    panel.classList.toggle("catalog-open", open);
    addButton.setAttribute("aria-expanded", String(open));
    if (open && window.matchMedia("(max-width: 800px)").matches) closeButton.focus({ preventScroll: true });
    else if (open) search.focus();
    else addButton.focus();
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
    } else if (entry.sentinel) {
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
        button.disabled = added || Boolean(entry.loading);
        const icon = document.createElement("span");
        icon.setAttribute("aria-hidden", "true");
        icon.textContent = added ? "✓" : "+";
        const name = document.createElement("span");
        name.textContent = `${entry.name}${added ? " · Adicionada" : entry.loading ? " · Carregando…" : ""}`;
        button.append(icon, name);
        button.addEventListener("click", () => {
          closeButton.focus({ preventScroll: true });
          addLayer(entry);
        });
        category.items.append(button);
      }
    }
    emptySearch.hidden = matches !== 0;
  }

  async function addLayer(entry) {
    if (entry.loading || active.includes(entry)) return;
    entry.loading = true;
    setStatus(`Carregando ${entry.name.toLocaleLowerCase("pt-BR")}…`);
    renderCatalog();
    try {
      if (!entry.layer) {
        if (entry.raster) {
          const pane = map.createPane(`reference-${entry.id}`);
          pane.style.pointerEvents = "none";
          entry.pane = pane;
          entry.layer = entry.sentinel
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
      if (entry.temporal) {
        if (!goes) {
          goes = new GoesTimelineController(L, map, { panel, clock: document.getElementById("goes-map-clock") });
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
        }
        visibility.textContent = entry.visible ? "◉" : "○";
        const label = `${entry.visible ? "Ocultar" : "Mostrar"} ${entry.name}`;
        visibility.setAttribute("aria-label", label);
        visibility.title = label;
        visibility.setAttribute("aria-pressed", String(entry.visible));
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
          if (entry.temporal) {
            goes.remove(entry);
            if (!active.some((item) => item !== entry && item.temporal)) goes = null;
          }
          map.removeLayer(entry.layer);
          active.splice(active.indexOf(entry), 1);
          applyOrder();
          setStatus(`Camada ${entry.name} removida.`);
          renderList();
          renderCatalog();
          addButton.focus();
        });
        track.append(remove);
      }
      card.append(track);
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
            const selected = territorialVisible[territorialMode];
            if (selected.has(item.id)) selected.delete(item.id);
            else selected.add(item.id);
            button.setAttribute("aria-pressed", String(selected.has(item.id)));
            territorialLayer.setVisibleCategories(territorialMode, selected);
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
  }

  addButton.addEventListener("click", () => setCatalogOpen(catalog.hidden));
  closeButton.addEventListener("click", () => setCatalogOpen(false));
  catalog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      setCatalogOpen(false);
    }
  });
  search.addEventListener("input", renderCatalog);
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
