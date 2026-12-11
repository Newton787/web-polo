import { formatDateTime, getTimeZone, onTimeZoneChange } from "./time-zone.js";

const GRID = 10 * 60_000;
const LATENCY = 20 * 60_000;
const REFRESH_INTERVAL = 5 * 60_000;
const CAPABILITIES = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/1.0.0/WMTSCapabilities.xml";
const BASE = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best";
const WMTS = "http://www.opengis.net/wmts/1.0";
const OWS = "http://www.opengis.net/ows/1.1";
const BUFFER_LIMIT_BYTES = 128 * 1024 * 1024;
const BUFFER_LIMIT_TILES = 512;
const UNITS = { minutos: 1, horas: 60, dias: 1440 };
const DATE_FORMAT = { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" };
const ICONS = {
  first: "M3 5h2v14H3z M12 5v14L5 12z M21 5v14l-9-7z",
  prev: "M6 5h2v14H6z M19 5v14L8 12z",
  play: "M7 4v16l13-8z",
  pause: "M6 5h4v14H6z M14 5h4v14h-4z",
  next: "M16 5h2v14h-2z M5 5v14l11-7z",
  last: "M19 5h2v14h-2z M12 5v14l7-7z M3 5v14l9-7z",
  loop: "M17 2l4 4-4 4V7H7a3 3 0 0 0-3 3H2a5 5 0 0 1 5-5h10z M7 22l-4-4 4-4v3h10a3 3 0 0 0 3-3h2a5 5 0 0 1-5 5H7z",
};

export const GOES_LAYERS = [
  { id: "goes19-geocolor", name: "GOES-19 RGB (GeoColor)", layerId: "GOES-East_ABI_GeoColor", maxNativeZoom: 7,
    description: "Cores naturais de dia; infravermelho multiespectral e luzes urbanas à noite." },
  { id: "goes19-firetemp", name: "GOES-19 Anomalia Térmica", layerId: "GOES-East_ABI_FireTemp", maxNativeZoom: 7,
    description: "Fire Temperature RGB: canais 7, 6 e 5 realçam anomalias térmicas intensas em vermelho, amarelo e branco." },
  { id: "goes19-band13", name: "GOES-19 Canal 13 (infravermelho)", layerId: "GOES-East_ABI_Band13_Clean_Infrared", maxNativeZoom: 6,
    description: "Infravermelho de 10,35 µm: temperatura de brilho e acompanhamento de nuvens e sistemas meteorológicos, dia e noite." },
].map((item) => ({ ...item, color: "#b1bbc8", raster: true, temporal: true }));

export function snapToGoesGrid(date) {
  const value = date instanceof Date ? date.getTime() : Number(date);
  if (!Number.isFinite(value)) throw new TypeError("Data GOES inválida.");
  return Math.floor(value / GRID) * GRID;
}

export function formatGoesTimestamp(timestamp) {
  return new Date(timestamp).toISOString().replace(".000Z", "Z");
}

function localInputValue(timestamp) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: getTimeZone(), year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(timestamp).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function localInputToUtc(value) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) throw new RangeError("Informe datas e horários válidos.");
  const desired = Date.parse(`${value}:00Z`);
  if (!Number.isFinite(desired) || new Date(desired).toISOString().slice(0, 16) !== value) {
    throw new RangeError("Informe datas e horários válidos.");
  }
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: getTimeZone(), year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  let instant = desired;
  for (let attempt = 0; attempt < 4; attempt++) {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
    const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
    if (shown === desired) return instant;
    instant += desired - shown;
  }
  throw new RangeError("O horário não existe no fuso selecionado.");
}

export function parseGoesCapabilities(xmlText) {
  const xml = new DOMParser().parseFromString(xmlText, "application/xml");
  if (xml.querySelector("parsererror")) throw new Error("Catálogo temporal do GIBS inválido.");
  const result = new Map();
  for (const layer of xml.getElementsByTagNameNS(WMTS, "Layer")) {
    const id = layer.getElementsByTagNameNS(OWS, "Identifier")[0]?.textContent;
    if (!GOES_LAYERS.some((item) => item.layerId === id)) continue;
    const matrix = [...layer.getElementsByTagNameNS(WMTS, "TileMatrixSetLink")]
      .map((link) => link.getElementsByTagNameNS(WMTS, "TileMatrixSet")[0]?.textContent)
      .find((name) => name === "GoogleMapsCompatible_Level7" || name === "GoogleMapsCompatible_Level6");
    const dimension = [...layer.getElementsByTagNameNS(WMTS, "Dimension")]
      .find((item) => item.getElementsByTagNameNS(OWS, "Identifier")[0]?.textContent === "Time");
    const ranges = [...(dimension?.getElementsByTagNameNS(WMTS, "Value") || [])].map((node) => {
      const [start, end, period] = node.textContent.split("/");
      const first = Date.parse(start);
      const last = Date.parse(end || start);
      if (!Number.isFinite(first) || !Number.isFinite(last) || last < first || (period && period !== "PT10M")) {
        throw new Error(`Período temporal inesperado para ${id}.`);
      }
      return [first, last];
    });
    if (!matrix || !ranges.length) throw new Error(`Metadados temporais indisponíveis para ${id}.`);
    result.set(id, { matrix, ranges });
  }
  for (const item of GOES_LAYERS) {
    if (!result.has(item.layerId)) throw new Error(`Produto ${item.layerId} indisponível no catálogo GIBS.`);
  }
  return result;
}

function isAvailable(metadata, time) {
  return metadata.ranges.some(([start, end]) => time >= start && time <= end && (time - start) % GRID === 0);
}

function latestAvailable(metadata, limit) {
  let latest = null;
  for (const [start, end] of metadata.ranges) {
    if (start > limit) continue;
    const candidate = start + Math.floor((Math.min(end, limit) - start) / GRID) * GRID;
    if (latest === null || candidate > latest) latest = candidate;
  }
  return latest;
}

export class GoesTimelineController {
  constructor(L, map, { clock } = {}) {
    this.L = L;
    this.map = map;
    this.clock = clock;
    this.entries = new Set();
    this.capabilities = null;
    this.capabilitiesAt = 0;
    this.current = null;
    this.frames = [];
    this.index = 0;
    this.playing = false;
    this.followingLatest = true;
    this.repeating = true;
    this.speed = 1;
    this.lastRequestAt = 0;
    this.intervalAmount = 10;
    this.intervalUnit = "minutos";
    this.deltaMinutes = 10;
    this.busy = false;
    this.valid = true;
    this.timer = null;
    this.operation = null;
    this.refreshTimer = null;
    this.refreshOperation = null;
    this.refreshError = "";
    this.buffer = new Map();
    this.bufferBytes = 0;
    this.bufferGeneration = 0;
    this.bufferActive = false;
    this.bufferFull = false;
    this.bufferError = false;
    this.onMapChange = () => { this.clearBuffer(); this.update(); };
    map.on("movestart zoomstart resize", this.onMapChange);
    this.render();
    this.unsubscribe = onTimeZoneChange(() => this.update());
  }

  render() {
    const element = document.createElement("section");
    element.className = "layer-temporal goes-temporal";
    element.setAttribute("aria-label", "Player temporal compartilhado");
    element.innerHTML = `
      <div class="goes-dates">
        <label>Data inicial <input type="datetime-local" data-field="start"></label>
        <label>Data final <input type="datetime-local" data-field="end"></label>
      </div>
      <div class="layer-temporal-transport">
        <button type="button" class="layer-temporal-button" data-action="first" aria-label="Primeiro quadro" title="Primeiro quadro">|◀</button>
        <button type="button" class="layer-temporal-button" data-action="prev" aria-label="Recuar quadro" title="Recuar quadro">◀</button>
        <button type="button" class="layer-temporal-button" data-action="play" aria-label="Reproduzir" title="Reproduzir">▶</button>
        <button type="button" class="layer-temporal-button" data-action="next" aria-label="Avançar quadro" title="Avançar quadro">▶|</button>
        <button type="button" class="layer-temporal-button" data-action="last" aria-label="Acompanhar quadros mais recentes" aria-pressed="false" title="Acompanhar quadros mais recentes">▶||</button>
      </div>
      <div class="goes-delta"><span>A cada:</span><label><span class="layers-visually-hidden">Intervalo</span><select data-field="amount"></select></label><label><span class="layers-visually-hidden">Unidade do intervalo</span><select data-field="unit"><option value="minutos">Minutos</option><option value="horas">Horas</option><option value="dias">Dias</option></select></label></div>
      <div class="layer-temporal-scrub"><button type="button" class="goes-speed" aria-label="Velocidade: até 1 quadro por segundo" title="Velocidade: até 1 quadro por segundo">1x</button><input class="layer-temporal-slider" type="range" min="0" step="1" aria-label="Selecionar quadro GOES"><button type="button" class="layer-temporal-button" data-action="loop" aria-label="Repetir reprodução" aria-pressed="false" title="Repetir reprodução">⇄</button></div>
      <p class="goes-frame" aria-live="polite"><span data-field="frame-local"></span><span data-field="frame-meta"></span></p>
      <div class="goes-error" role="alert" hidden></div>`;
    const start = element.querySelector('[data-field="start"]');
    const end = element.querySelector('[data-field="end"]');
    const amount = element.querySelector('[data-field="amount"]');
    const unit = element.querySelector('[data-field="unit"]');
    this.populateAmounts(amount, unit.value, this.intervalAmount);
    const slider = element.querySelector(".layer-temporal-slider");
    const status = element.querySelector(".goes-error");
    const frameLabel = element.querySelector(".goes-frame");
    const frameLocal = element.querySelector('[data-field="frame-local"]');
    const frameMeta = element.querySelector('[data-field="frame-meta"]');
    const speed = element.querySelector(".goes-speed");
    const buttons = Object.fromEntries([...element.querySelectorAll("[data-action]")].map((button) => [button.dataset.action, button]));
    for (const [name, button] of Object.entries(buttons)) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      path.setAttribute("d", ICONS[name]);
      svg.append(path);
      button.replaceChildren(svg);
    }
    const view = { element, start, end, amount, unit, slider, status, frameLabel, frameLocal, frameMeta, buttons, speed };
    buttons.first.addEventListener("click", () => this.go(0));
    buttons.prev.addEventListener("click", () => this.go(this.index - 1));
    buttons.next.addEventListener("click", () => this.go(this.index + 1));
    buttons.last.addEventListener("click", () => {
      if (this.followingLatest) {
        this.followingLatest = false;
        this.update();
        return;
      }
      this.stop();
      this.followingLatest = true;
      this.update();
      this.refreshAvailability();
    });
    buttons.play.addEventListener("click", () => {
      if (this.playing) this.stop();
      else {
        this.followingLatest = false;
        if (!this.bufferError) this.bufferActive = true;
        this.playing = true;
        this.lastRequestAt = Date.now();
        if (this.index === this.frames.length - 1) this.load(0);
        else this.schedule();
      }
      this.update();
    });
    buttons.loop.addEventListener("click", () => { this.repeating = !this.repeating; this.update(); });
    speed.addEventListener("click", () => {
      this.speed = this.speed % 7 + 1;
      clearTimeout(this.timer);
      this.timer = null;
      this.schedule();
      this.update();
    });
    slider.addEventListener("input", () => this.go(Number(slider.value)));
    for (const input of [start, end, amount]) input.addEventListener("change", () => this.configure(view));
    unit.addEventListener("change", () => {
      this.populateAmounts(amount, unit.value, Number(amount.value));
      this.configure(view);
    });
    this.view = view;
    this.element = element;
  }

  populateAmounts(select, unit, value) {
    const step = unit === "minutos" ? 10 : 1;
    select.replaceChildren();
    for (let amount = step; amount <= 60; amount += step) {
      const option = document.createElement("option");
      option.value = String(amount);
      option.textContent = String(amount);
      select.append(option);
    }
    select.value = String(value >= step && value <= 60 && value % step === 0 ? value : step);
  }

  async fetchCapabilities(signal, force = false) {
    if (!force && this.capabilities && Date.now() - this.capabilitiesAt < 60_000) return;
    const request = new AbortController();
    const cancel = () => request.abort();
    const timeout = setTimeout(cancel, 30_000);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const response = await fetch(CAPABILITIES, { cache: "no-store", signal: request.signal });
      if (!response.ok) throw new Error(`Catálogo GIBS: HTTP ${response.status}.`);
      const capabilities = parseGoesCapabilities(await response.text());
      if (request.signal.aborted) throw new Error("Tempo esgotado ao consultar o catálogo GIBS.");
      this.capabilities = capabilities;
      this.capabilitiesAt = Date.now();
    } catch (error) {
      if (request.signal.aborted && !signal.aborted) throw new Error("Tempo esgotado ao consultar o catálogo GIBS.");
      throw error;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
    }
  }

  async add(entry) {
    this.refreshOperation?.abort();
    this.clearBuffer();
    this.bufferActive = false;
    this.entries.add(entry);
    this.stop();
    this.operation?.abort();
    const operation = new AbortController();
    this.operation = operation;
    this.busy = true;
    this.message = "";
    this.update();
    try {
      await this.fetchCapabilities(operation.signal);
      if (operation.signal.aborted) return;
      if (!this.frames.length) {
        const latest = latestAvailable(this.capabilities.get(entry.layerId), snapToGoesGrid(Date.now() - LATENCY));
        if (latest === null) throw new Error("Não há quadros anteriores ao limite de latência.");
        this.startTime = latest - 3 * 3_600_000;
        this.endTime = latest;
        this.buildFrames();
        this.index = this.frames.length - 1;
      }
      await this.loadFrame(this.frames[this.index], operation.signal);
      if (!operation.signal.aborted) this.message = "";
    } catch (error) {
      if (!operation.signal.aborted) {
        console.error("Erro no GOES-19:", error);
        this.message = `Não foi possível carregar o GOES-19: ${error.message}`;
        for (const item of this.entries) {
          if (item.visible && !item.currentTile) {
            item.temporalStatus = "Sem imagem: não foi possível consultar a disponibilidade.";
            item.temporalState = "unavailable";
          }
        }
      }
    } finally {
      if (this.operation === operation) {
        this.busy = false;
        this.operation = null;
        this.update();
        this.scheduleRefresh();
      }
    }
  }

  remove(entry) {
    this.clearBuffer();
    this.bufferActive = false;
    this.entries.delete(entry);
    this.operation?.abort();
    if (entry.currentTile) entry.layer.removeLayer(entry.currentTile);
    entry.currentTile = null;
    entry.renderedTime = null;
    entry.temporalStatus = "";
    entry.temporalState = "";
    if (!this.entries.size) {
      this.stop();
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
      this.refreshOperation?.abort();
      if (this.clock) this.clock.hidden = true;
      this.map.off("movestart zoomstart resize", this.onMapChange);
      this.unsubscribe();
      this.element.remove();
    } else {
      this.add([...this.entries][0]);
    }
  }

  buildFrames(endAligned = false) {
    const step = this.deltaMinutes * 60_000;
    const count = Math.floor((this.endTime - this.startTime) / step) + 1;
    if (count < 1 || count > 4000) throw new RangeError("Selecione um período com até 4.000 quadros.");
    this.frames = Array.from({ length: count }, (_, i) =>
      endAligned ? this.endTime - (count - 1 - i) * step : this.startTime + i * step);
  }

  configure(view) {
    this.stop();
    this.followingLatest = false;
    try {
      const start = snapToGoesGrid(localInputToUtc(view.start.value));
      const end = snapToGoesGrid(Math.min(localInputToUtc(view.end.value), Date.now() - LATENCY));
      if (start > end) throw new RangeError("A data inicial deve ser anterior à data final disponível.");
      const oldStart = this.startTime;
      const oldEnd = this.endTime;
      const oldDelta = this.deltaMinutes;
      const oldAmount = this.intervalAmount;
      const oldUnit = this.intervalUnit;
      this.startTime = start;
      this.endTime = end;
      this.intervalAmount = Number(view.amount.value);
      this.intervalUnit = view.unit.value;
      if (!Number.isInteger(this.intervalAmount) || this.intervalAmount < 1 || this.intervalAmount > 60 ||
          !Object.hasOwn(UNITS, this.intervalUnit) ||
          (this.intervalUnit === "minutos" && this.intervalAmount % 10 !== 0)) {
        this.startTime = oldStart; this.endTime = oldEnd; this.intervalAmount = oldAmount; this.intervalUnit = oldUnit;
        throw new RangeError("Selecione um intervalo válido para a grade GOES.");
      }
      this.deltaMinutes = this.intervalAmount * UNITS[this.intervalUnit];
      try { this.buildFrames(); } catch (error) {
        this.startTime = oldStart; this.endTime = oldEnd; this.deltaMinutes = oldDelta;
        this.intervalAmount = oldAmount; this.intervalUnit = oldUnit; throw error;
      }
      const selected = this.current ?? end;
      let nearest = 0;
      this.frames.forEach((time, i) => { if (Math.abs(time - selected) < Math.abs(this.frames[nearest] - selected)) nearest = i; });
      this.valid = true;
      this.index = nearest;
      this.clearBuffer();
      this.bufferActive = false;
      this.load(nearest);
    } catch (error) {
      this.stop();
      this.valid = false;
      this.message = error.message;
      this.update(false);
    }
  }

  scheduleRefresh(delay = REFRESH_INTERVAL) {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = this.entries.size ? setTimeout(() => this.refreshAvailability(), delay) : null;
  }

  async moveToLatest() {
    const entries = [...this.entries];
    const visible = entries.filter((entry) => entry.visible);
    const candidates = (visible.length ? visible : entries)
      .map((entry) => latestAvailable(this.capabilities.get(entry.layerId), snapToGoesGrid(Date.now() - LATENCY)))
      .filter((time) => time !== null);
    if (!candidates.length) throw new Error("Não há quadros recentes disponíveis no catálogo.");
    const latest = Math.max(...candidates);
    if (latest !== this.endTime || this.frames[this.frames.length - 1] !== latest) {
      const duration = this.endTime - this.startTime;
      this.endTime = latest;
      this.startTime = latest - duration;
      this.buildFrames(true);
      this.clearBuffer();
      this.bufferActive = false;
    }
    const index = this.frames.length - 1;
    if (this.index !== index || this.current !== latest) {
      await this.load(index);
      return true;
    }
    return false;
  }

  async refreshAvailability() {
    if (!this.entries.size || this.refreshOperation) return;
    if (this.busy) { this.scheduleRefresh(5_000); return; }
    const operation = new AbortController();
    this.refreshOperation = operation;
    try {
      await this.fetchCapabilities(operation.signal, true);
      if (operation.signal.aborted) return;
      this.refreshError = "";
      if (!this.frames.length && !this.busy && this.entries.size) {
        this.refreshOperation = null;
        await this.add([...this.entries][0]);
      } else if (!this.busy && !this.playing && this.valid && this.frames.length) {
        const moved = this.followingLatest && await this.moveToLatest();
        if (!moved && !operation.signal.aborted && !this.busy && !this.playing && this.valid &&
          [...this.entries].some((entry) => entry.visible && (
            isAvailable(this.capabilities.get(entry.layerId), this.frames[this.index]) !== Boolean(entry.currentTile)
          ))) await this.load(this.index);
      }
    } catch (error) {
      if (!operation.signal.aborted) {
        console.error("Erro ao atualizar disponibilidade GOES:", error);
        this.refreshError = `Não foi possível atualizar a disponibilidade: ${error.message}. Nova tentativa em 5 minutos.`;
      }
    } finally {
      if (this.refreshOperation === operation) this.refreshOperation = null;
      if (this.entries.size) {
        this.update(this.valid);
        this.scheduleRefresh();
      }
    }
  }

  stop() {
    this.playing = false;
    clearTimeout(this.timer);
    this.timer = null;
    this.updateMapClock();
  }

  go(index) {
    this.stop();
    this.followingLatest = false;
    if (!this.busy && index >= 0 && index < this.frames.length && index !== this.index) this.load(index);
    else this.update();
  }

  schedule() {
    if (!this.playing || this.busy) return;
    const delay = Math.max(0, this.lastRequestAt + 1000 / this.speed - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.index >= this.frames.length - 1 && this.repeating) this.load(0);
      else if (this.index >= this.frames.length - 1) { this.stop(); this.update(); }
      else this.load(this.index + 1);
    }, delay);
  }

  async load(index) {
    if (this.busy || !this.frames.length) return;
    const operation = new AbortController();
    this.operation = operation;
    this.busy = true;
    this.lastRequestAt = Date.now();
    this.message = "";
    for (const entry of this.entries) {
      if (entry.visible) {
        entry.temporalStatus = "Atualizando quadro.";
        entry.temporalState = "";
      }
    }
    this.update();
    try {
      await this.loadFrame(this.frames[index], operation.signal);
      if (operation.signal.aborted) return;
      this.index = index;
      this.current = this.frames[index];
      this.message = "";
    } catch (error) {
      if (!operation.signal.aborted) {
        console.error("Erro ao carregar quadro GOES:", error);
        this.stop();
        this.message = `Não foi possível carregar o quadro: ${error.message}`;
      }
    } finally {
      if (this.operation === operation) {
        this.operation = null;
        this.busy = false;
        this.update();
        this.schedule();
      }
    }
  }

  async loadFrame(time, signal) {
    await Promise.all([...this.entries].map(async (entry) => {
      if (!entry.visible) {
        if (entry.currentTile) entry.layer.removeLayer(entry.currentTile);
        entry.currentTile = null;
        entry.renderedTime = null;
        entry.temporalStatus = "Camada oculta.";
        entry.temporalState = "";
        return;
      }
      const metadata = this.capabilities.get(entry.layerId);
      if (!isAvailable(metadata, time)) {
        if (entry.currentTile) entry.layer.removeLayer(entry.currentTile);
        entry.currentTile = null;
        entry.renderedTime = null;
        const hasRangeImage = metadata.ranges.some(([start, end]) => start <= this.endTime && end >= this.startTime);
        entry.temporalStatus = hasRangeImage ? "⚠ Quadro ausente neste horário." : "△ Sem imagem disponível no período.";
        entry.temporalState = hasRangeImage ? "missing" : "unavailable";
        return;
      }
      try {
        await this.swap(entry, time, metadata.matrix, signal);
        entry.renderedTime = time;
        entry.temporalStatus = `Em sincronia com o player: ${formatGoesTimestamp(time)}.`;
        entry.temporalState = "available";
      } catch (error) {
        if (signal.aborted) return;
        if (entry.currentTile) entry.layer.removeLayer(entry.currentTile);
        entry.currentTile = null;
        entry.renderedTime = null;
        entry.temporalStatus = "△ Não foi possível carregar a imagem.";
        entry.temporalState = "unavailable";
        console.error(`Erro ao carregar ${entry.name}:`, error);
      }
    }));
    if (!signal.aborted) this.current = time;
  }

  clearBuffer() {
    this.buffer.clear();
    this.bufferBytes = 0;
    this.bufferGeneration++;
    this.bufferFull = false;
    this.bufferError = false;
  }

  disableBuffer(error) {
    this.clearBuffer();
    this.bufferActive = false;
    this.bufferError = true;
    console.error("Buffer temporário GOES indisponível:", error);
    this.update();
  }

  rememberTile(key, image, generation) {
    if (!this.bufferActive || generation !== this.bufferGeneration || this.buffer.has(key) || this.bufferFull) return;
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const bytes = width * height * 4;
    if (!width || !height) {
      this.disableBuffer(new Error("Tile carregado sem dimensões válidas."));
      return;
    }
    if (this.buffer.size >= BUFFER_LIMIT_TILES || bytes > BUFFER_LIMIT_BYTES - this.bufferBytes) {
      this.bufferFull = true;
      return;
    }
    try {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas indisponível.");
      context.drawImage(image, 0, 0);
      this.buffer.set(key, canvas);
      this.bufferBytes += bytes;
    } catch (error) {
      this.disableBuffer(error);
    }
  }

  swap(entry, time, matrix, signal) {
    return new Promise((resolve, reject) => {
      const maxNativeZoom = Number(matrix.slice(-1));
      const url = `${BASE}/${entry.layerId}/default/${formatGoesTimestamp(time)}/${matrix}/{z}/{y}/{x}.png`;
      const tile = this.L.tileLayer(url, { pane: `reference-${entry.id}`, className: "goes-raster-tiles", opacity: 0, maxNativeZoom, maxZoom: 18,
        crossOrigin: "anonymous", attribution: 'NASA GIBS / NOAA GOES-19' });
      const generation = this.bufferGeneration;
      const createTile = tile.createTile.bind(tile);
      tile.createTile = (coords, done) => {
        const key = tile.getTileUrl(coords);
        const cached = this.bufferActive && generation === this.bufferGeneration && this.buffer.get(key);
        if (cached) {
          try {
            const canvas = document.createElement("canvas");
            canvas.width = cached.width;
            canvas.height = cached.height;
            const context = canvas.getContext("2d");
            if (!context) throw new Error("Canvas indisponível.");
            context.drawImage(cached, 0, 0);
            queueMicrotask(() => done(null, canvas));
            return canvas;
          } catch (error) {
            this.disableBuffer(error);
          }
        }
        return createTile(coords, done);
      };
      let loaded = 0;
      let completed = false;
      const finish = (error) => {
        if (completed) return;
        completed = true;
        clearTimeout(partialTimer);
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
        tile.off("tileload", onTileLoad);
        tile.off("load", onLoad);
        if (entry.pendingTile === tile) {
          entry.pendingTile = null;
          entry.pendingVisible = false;
        }
        if (error) {
          entry.layer.removeLayer(tile);
          reject(error);
        } else {
          tile.setOpacity(entry.opacity / 100);
          if (entry.currentTile) entry.layer.removeLayer(entry.currentTile);
          entry.currentTile = tile;
          resolve();
        }
      };
      const onTileLoad = (event) => {
        loaded++;
        if (event.tile instanceof HTMLImageElement) {
          this.rememberTile(tile.getTileUrl(event.coords), event.tile, generation);
        }
      };
      const onLoad = () => finish(loaded ? null : new Error("Nenhum tile disponível."));
      const abort = () => finish(new DOMException("Cancelado", "AbortError"));
      const partialTimer = setTimeout(() => {
        if (loaded && !completed) { entry.pendingVisible = true; tile.setOpacity(entry.opacity / 100); }
      }, 800);
      const timeout = setTimeout(() => finish(new Error("Tempo esgotado ao carregar tiles.")), 15000);
      tile.on("tileload", onTileLoad);
      tile.on("load", onLoad);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) { abort(); return; }
      entry.pendingTile = tile;
      entry.layer.addLayer(tile);
    });
  }

  updateMapClock() {
    if (!this.clock) return;
    this.clock.hidden = this.current === null || ![...this.entries].some((entry) => entry.visible);
    if (this.clock.hidden) return;
    const zone = getTimeZone().split("/").pop().replaceAll("_", " ");
    const available = [...this.entries].some((entry) => entry.visible && entry.currentTile && entry.renderedTime === this.current);
    this.clock.textContent = `${this.refreshError ? "⚠ Disponibilidade não atualizada · " : ""}${available ? "" : "Sem imagem · "}${zone} · ${formatDateTime(this.current, DATE_FORMAT)}`;
    this.clock.title = `Fuso de exibição: ${getTimeZone()}`;
  }

  update(resetInputs = true) {
    const count = this.frames.length;
    const view = this.view;
    if (resetInputs && this.startTime != null && this.endTime != null) {
      view.start.value = localInputValue(this.startTime);
      view.end.value = localInputValue(this.endTime);
      if (view.unit.value !== this.intervalUnit) {
        view.unit.value = this.intervalUnit;
        this.populateAmounts(view.amount, this.intervalUnit, this.intervalAmount);
      }
      view.amount.value = String(this.intervalAmount);
    }
    view.start.disabled = this.busy;
    view.end.disabled = this.busy;
    view.amount.disabled = this.busy;
    view.unit.disabled = this.busy;
    view.slider.disabled = this.busy || !this.valid || count < 2;
    view.slider.max = String(Math.max(0, count - 1));
    view.slider.value = String(this.index);
    view.buttons.first.disabled = this.busy || !this.valid || !count || this.index === 0;
    view.buttons.prev.disabled = view.buttons.first.disabled;
    view.buttons.last.disabled = this.busy || !this.valid || !count;
    view.buttons.next.disabled = this.busy || !this.valid || !count || this.index === count - 1;
    view.buttons.last.setAttribute("aria-pressed", String(this.followingLatest));
    view.buttons.play.disabled = !this.valid || count < 2 || (this.busy && !this.playing);
    view.buttons.play.querySelector("path").setAttribute("d", this.playing ? ICONS.pause : ICONS.play);
    view.buttons.play.setAttribute("aria-label", this.playing ? "Pausar" : "Reproduzir");
    view.buttons.play.title = this.playing ? "Pausar" : "Reproduzir";
    view.buttons.loop.setAttribute("aria-pressed", String(this.repeating));
    view.speed.textContent = `${this.speed}x`;
    const speedLabel = `Velocidade: até ${this.speed} ${this.speed === 1 ? "quadro" : "quadros"} por segundo`;
    view.speed.setAttribute("aria-label", speedLabel);
    view.speed.title = speedLabel;
    const zone = getTimeZone().split("/").pop().replaceAll("_", " ");
    view.frameLocal.textContent = this.current === null ? "Nenhum quadro selecionado." :
      `${zone} · ${formatDateTime(this.current, DATE_FORMAT)}`;
    view.frameMeta.textContent = this.current === null ? "" :
      `${new Date(this.current).toISOString().slice(11, 16)} UTC · quadro ${this.index + 1} / ${count}`;
    this.updateMapClock();
    view.element.setAttribute("aria-busy", String(this.busy));
    view.status.textContent = [this.message, this.refreshError, this.bufferError ? "Buffer em memória indisponível; reprodução sem buffer." : ""]
      .filter(Boolean).join(" ");
    view.status.hidden = !view.status.textContent;
    for (const entry of this.entries) {
      if (entry.statusNode) {
        const label = entry.temporalStatus || "Consultando disponibilidade.";
        entry.statusNode.querySelector(".layers-visually-hidden").textContent = `${entry.name}: ${label}`;
        entry.statusNode.title = `${label} Informações de ${entry.name}`;
        entry.statusNode.dataset.state = entry.temporalState || "";
      }
    }
  }
}
