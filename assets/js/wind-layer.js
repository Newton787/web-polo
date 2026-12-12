const STEP_MS = 3 * 60 * 60 * 1000;
const WEST = 265;
const EAST = 335;
const SOUTH = -60;
const NORTH = 20;
export const SOUTH_AMERICA_BOUNDS = [[SOUTH, WEST - 360], [NORTH, EAST - 360]];
const WIDTH = EAST - WEST + 1;
const HEIGHT = NORTH - SOUTH + 1;
const FORECAST_STEPS = 9;
const REFRESH_MS = 60 * 60 * 1000;
export const WIND_LEGEND = [
  { label: "0", color: "#6ba7ba", rgb: [107, 167, 186] },
  { label: "2", color: "#62bad1", rgb: [98, 186, 209] },
  { label: "4", color: "#5193c9", rgb: [81, 147, 201] },
  { label: "6", color: "#777ac4", rgb: [119, 122, 196] },
  { label: "≥ 8", color: "#bc8dc4", rgb: [188, 141, 196] },
];

export function speedColor(speed) {
  const position = Math.min(Math.max(speed / 2, 0), WIND_LEGEND.length - 1);
  const lower = Math.floor(position);
  const upper = Math.min(lower + 1, WIND_LEGEND.length - 1);
  const fraction = position - lower;
  const rgb = WIND_LEGEND[lower].rgb.map((value, i) =>
    Math.round(value + (WIND_LEGEND[upper].rgb[i] - value) * fraction));
  return `rgb(${rgb.join(",")})`;
}

export async function fetchWindForecast(now = Date.now(), signal, level = "10m") {
  if (!["10m", "850hpa"].includes(level)) throw new RangeError("Nível de vento inválido.");
  const response = await fetch(level === "10m" ? "./data/live/vento.json" : "./data/live/vento_850.json", { signal, cache: "no-store" });
  if (!response.ok) throw new Error(`Fonte de vento indisponível (HTTP ${response.status}).`);
  const data = await response.json();
  if (data.error) throw new Error(data.error);
  const fetchedAt = Date.parse(data.generated_utc);
  const runAt = data.version === 3 ? Date.parse(data.run_utc) : null;
  if (!((data.version === 2 && level === "10m") ||
        (data.version === 3 && data.level === level && Number.isFinite(runAt) && runAt <= now)) ||
      !Number.isFinite(fetchedAt) || !data.grid ||
      data.grid.west !== WEST - 360 || data.grid.east !== EAST - 360 ||
      data.grid.south !== SOUTH || data.grid.north !== NORTH || data.grid.step !== 1 ||
      !Array.isArray(data.frames) ||
      data.frames.length !== FORECAST_STEPS) {
    throw new Error("Grade ou metadados da previsão de vento inválidos.");
  }
  if (fetchedAt - now > STEP_MS) {
    throw new Error("Horário de geração da previsão de vento inválido.");
  }
  const frames = data.frames.map((frame, index) => {
    const time = Date.parse(frame.time);
    if (!Number.isFinite(time) || (index && time - Date.parse(data.frames[index - 1].time) !== STEP_MS) ||
        !Array.isArray(frame.u) || !Array.isArray(frame.v) ||
        frame.u.length !== WIDTH * HEIGHT || frame.v.length !== WIDTH * HEIGHT ||
        !frame.u.every(Number.isFinite) || !frame.v.every(Number.isFinite)) {
      throw new Error("Quadro de vento incompleto ou inválido.");
    }
    return { time, u: Float32Array.from(frame.u), v: Float32Array.from(frame.v) };
  });
  if (runAt != null && (runAt % (2 * STEP_MS) !== 0 || frames[0].time < runAt ||
      (frames[0].time - runAt) % STEP_MS !== 0)) {
    throw new Error("Ciclo ou horários da previsão de vento inválidos.");
  }
  if (frames[0].time > now || frames[frames.length - 1].time <= now) {
    throw new Error("Horários da previsão de vento indisponíveis.");
  }
  return { frames, fetchedAt, runAt, warning: data.warning || "" };
}

export function sampleWind(frame, lat, lon) {
  const x = lon + 360 - WEST;
  const y = NORTH - lat;
  if (x < 0 || y < 0 || x > WIDTH - 1 || y > HEIGHT - 1) return null;
  const x0 = Math.min(Math.floor(x), WIDTH - 2);
  const y0 = Math.min(Math.floor(y), HEIGHT - 2);
  const dx = x - x0;
  const dy = y - y0;
  const indices = [y0 * WIDTH + x0, y0 * WIDTH + x0 + 1, (y0 + 1) * WIDTH + x0, (y0 + 1) * WIDTH + x0 + 1];
  if (indices.some((index) => !Number.isFinite(frame.u[index]) || !Number.isFinite(frame.v[index]))) return null;
  const weights = [(1 - dx) * (1 - dy), dx * (1 - dy), (1 - dx) * dy, dx * dy];
  return {
    u: indices.reduce((sum, index, i) => sum + frame.u[index] * weights[i], 0),
    v: indices.reduce((sum, index, i) => sum + frame.v[index] * weights[i], 0),
  };
}

export function createWindLayer(L, pane, forecast, onUpdate, level = "10m") {
  const WindLayer = L.Layer.extend({
    initialize() {
      this.forecast = forecast;
      this.index = forecast.frames.reduce((selected, frame, index) =>
        frame.time <= Date.now() ? index : selected, 0);
      this.opacity = 1;
      this.particles = [];
      this.followingLatest = true;
      this.warning = forecast.warning || "";
    },
    onAdd(map) {
      this.map = map;
      this.moving = false;
      this.background = L.DomUtil.create("canvas", "wind-canvas");
      this.trails = L.DomUtil.create("canvas", "wind-canvas");
      this.background.setAttribute("aria-hidden", "true");
      this.trails.setAttribute("aria-hidden", "true");
      pane.append(this.background, this.trails);
      this.setOpacity(this.opacity);
      map.on("movestart zoomstart", this.beginMove, this);
      map.on("move zoom resize", this.scheduleDraw, this);
      map.on("moveend zoomend", this.endMove, this);
      this.draw();
      this.timer = setInterval(() => this.refresh(), REFRESH_MS);
      this.scheduleExpiry();
      this.scheduleNextFrame();
      if (Date.now() - this.forecast.fetchedAt >= REFRESH_MS) this.refresh();
    },
    onRemove(map) {
      map.off("movestart zoomstart", this.beginMove, this);
      map.off("move zoom resize", this.scheduleDraw, this);
      map.off("moveend zoomend", this.endMove, this);
      clearInterval(this.timer);
      clearTimeout(this.expiryTimer);
      clearTimeout(this.nextFrameTimer);
      if (this.controller) this.controller.abort();
      cancelAnimationFrame(this.animation);
      cancelAnimationFrame(this.drawFrame);
      this.animation = null;
      this.drawFrame = null;
      this.moving = false;
      this.background.remove();
      this.trails.remove();
      this.map = null;
    },
    setOpacity(opacity) {
      this.opacity = opacity;
      if (this.background) this.background.style.opacity = String(opacity);
      if (this.trails) this.trails.style.opacity = String(opacity);
    },
    setFrame(index) {
      if (!Number.isInteger(index) || index < 0 || index >= this.forecast.frames.length) {
        throw new RangeError("Horário de previsão de vento inválido.");
      }
      this.index = index;
      this.followingLatest = false;
      clearTimeout(this.nextFrameTimer);
      if (this.map) this.draw();
    },
    beginMove() {
      this.moving = true;
      cancelAnimationFrame(this.animation);
      this.animation = null;
    },
    scheduleDraw() {
      if (this.drawFrame) return;
      this.drawFrame = requestAnimationFrame(() => {
        this.drawFrame = null;
        this.draw();
      });
    },
    endMove() {
      this.moving = false;
      this.scheduleDraw();
    },
    scheduleExpiry() {
      clearTimeout(this.expiryTimer);
      const delay = Math.max(0, this.forecast.frames[this.forecast.frames.length - 1].time - Date.now());
      this.expiryTimer = setTimeout(() => {
        if (!this.map) return;
        cancelAnimationFrame(this.animation);
        for (const canvas of [this.background, this.trails]) {
          canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
        }
        this.warning = "Previsão expirada; aguardando dados válidos.";
        onUpdate(this.warning);
        this.refresh();
      }, delay);
    },
    scheduleNextFrame() {
      clearTimeout(this.nextFrameTimer);
      if (!this.followingLatest) return;
      const next = this.forecast.frames.findIndex((frame) => frame.time > Date.now());
      if (next < 0 || next === this.forecast.frames.length - 1) return;
      this.nextFrameTimer = setTimeout(() => {
        if (!this.map || !this.followingLatest) return;
        this.index = this.forecast.frames.reduce((current, frame, index) =>
          frame.time <= Date.now() ? index : current, 0);
        this.draw();
        onUpdate(this.warning);
        this.scheduleNextFrame();
      }, Math.max(0, this.forecast.frames[next].time - Date.now()));
    },
    async refresh() {
      if (this.controller) return;
      const controller = new AbortController();
      this.controller = controller;
      try {
        const next = await fetchWindForecast(Date.now(), controller.signal, level);
        if (controller.signal.aborted || !this.map) return;
        const previous = this.forecast;
        const older = previous.runAt != null && (next.runAt == null || next.runAt < previous.runAt ||
          (next.runAt === previous.runAt && (next.frames[0].time < previous.frames[0].time ||
            (next.frames[0].time === previous.frames[0].time && next.fetchedAt < previous.fetchedAt))));
        if (older && previous.frames[previous.frames.length - 1].time > Date.now()) {
          throw new Error("A fonte retornou um ciclo ou intervalo mais antigo que o exibido.");
        }
        const selected = this.forecast.frames[this.index].time;
        this.forecast = next;
        const selectedIndex = next.frames.findIndex((frame) => frame.time >= selected);
        this.index = this.followingLatest
          ? next.frames.reduce((current, frame, index) => frame.time <= Date.now() ? index : current, 0)
          : selectedIndex < 0 ? next.frames.length - 1 : selectedIndex;
        this.scheduleExpiry();
        this.scheduleNextFrame();
        this.draw();
        this.warning = next.warning;
        onUpdate(this.warning);
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error("Erro ao atualizar previsão de vento:", error);
          const expired = this.forecast.frames[this.forecast.frames.length - 1].time <= Date.now();
          this.warning = expired
            ? `Previsão expirada e atualização falhou: ${error.message}`
            : `Falha ao atualizar o vento: ${error.message} Os dados exibidos podem estar desatualizados.`;
          onUpdate(this.warning);
        }
      } finally {
        if (this.controller === controller) this.controller = null;
      }
    },
    draw() {
      if (!this.map) return;
      cancelAnimationFrame(this.animation);
      this.animation = null;
      const size = this.map.getSize();
      const scale = window.devicePixelRatio || 1;
      for (const canvas of [this.background, this.trails]) {
        canvas.width = Math.round(size.x * scale);
        canvas.height = Math.round(size.y * scale);
        canvas.style.width = `${size.x}px`;
        canvas.style.height = `${size.y}px`;
        L.DomUtil.setPosition(canvas, this.map.containerPointToLayerPoint([0, 0]));
        canvas.getContext("2d").setTransform(scale, 0, 0, scale, 0, 0);
      }
      if (this.forecast.frames[this.forecast.frames.length - 1].time <= Date.now()) return;
      const context = this.background.getContext("2d");
      const frame = this.forecast.frames[this.index];
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const cell = this.moving ? 16 : 8;
      for (let y = 0; y < size.y; y += cell) {
        for (let x = 0; x < size.x; x += cell) {
          const point = this.map.containerPointToLatLng([
            Math.min(x + cell / 2, size.x - 1), Math.min(y + cell / 2, size.y - 1),
          ]);
          const wind = sampleWind(frame, point.lat, point.lng);
          if (!wind) continue;
          const speed = Math.hypot(wind.u, wind.v);
          context.fillStyle = speedColor(speed);
          context.globalAlpha = 0.3;
          context.fillRect(x, y, cell, cell);
          if (reducedMotion && x % 48 === 0 && y % 48 === 0 && speed > 0) {
            context.globalAlpha = 0.9;
            context.strokeStyle = "#fff";
            const dx = 8 * wind.u / speed;
            const dy = -8 * wind.v / speed;
            const endX = x + 4 + dx;
            const endY = y + 4 + dy;
            context.beginPath();
            context.moveTo(x + 4, y + 4);
            context.lineTo(endX, endY);
            context.lineTo(endX - dx * 0.4 + dy * 0.3, endY - dy * 0.4 - dx * 0.3);
            context.moveTo(endX, endY);
            context.lineTo(endX - dx * 0.4 - dy * 0.3, endY - dy * 0.4 + dx * 0.3);
            context.stroke();
          }
        }
      }
      context.globalAlpha = 1;
      if (!this.moving && !reducedMotion) {
        this.particles = Array.from({ length: Math.min(500, Math.max(100, Math.round(size.x * size.y / 1800))) },
          () => ({ x: Math.random() * size.x, y: Math.random() * size.y, age: Math.random() * 100 }));
      }
      this.previousTime = null;
      if (!reducedMotion && !this.moving) this.animation = requestAnimationFrame((time) => this.animate(time));
    },
    animate(time) {
      if (!this.map) return;
      const elapsed = this.previousTime == null ? 1 : Math.min((time - this.previousTime) / 16.67, 3);
      this.previousTime = time;
      const size = this.map.getSize();
      const context = this.trails.getContext("2d");
      context.globalCompositeOperation = "destination-in";
      context.fillStyle = "rgba(0,0,0,0.97)";
      context.fillRect(0, 0, size.x, size.y);
      context.globalCompositeOperation = "source-over";
      context.strokeStyle = "rgba(255,255,255,0.8)";
      context.lineWidth = 1;
      context.beginPath();
      const frame = this.forecast.frames[this.index];
      for (const particle of this.particles) {
        const point = this.map.containerPointToLatLng([particle.x, particle.y]);
        const wind = sampleWind(frame, point.lat, point.lng);
        if (!wind || particle.age++ > 100 || particle.x < 0 || particle.y < 0 || particle.x >= size.x || particle.y >= size.y) {
          particle.x = Math.random() * size.x;
          particle.y = Math.random() * size.y;
          particle.age = 0;
          continue;
        }
        const nextX = particle.x + wind.u * 0.15 * elapsed;
        const nextY = particle.y - wind.v * 0.15 * elapsed;
        context.moveTo(particle.x, particle.y);
        context.lineTo(nextX, nextY);
        particle.x = nextX;
        particle.y = nextY;
      }
      context.stroke();
      this.animation = requestAnimationFrame((next) => this.animate(next));
    },
  });
  return new WindLayer();
}
