import { formatDateTime, getTimeZone, onTimeZoneChange } from "./time-zone.js";

const units = {
  minutos: { milliseconds: 60_000, singular: "MINUTO", plural: "MINUTOS" },
  horas: { milliseconds: 3_600_000, singular: "HORA", plural: "HORAS" },
  dias: { milliseconds: 86_400_000, singular: "DIA", plural: "DIAS" },
};
const dateOptions = { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" };
const paths = {
  first: "M3 5h2v14H3z M12 5v14L5 12z M21 5v14l-9-7z",
  previous: "M6 5h2v14H6z M19 5v14L8 12z",
  play: "M7 4v16l13-8z",
  pause: "M6 5h4v14H6z M14 5h4v14h-4z",
  next: "M16 5h2v14h-2z M5 5v14l11-7z",
  last: "M19 5h2v14h-2z M12 5v14l7-7z M3 5v14l9-7z",
  loop: "M17 2l4 4-4 4V7H7a3 3 0 0 0-3 3H2a5 5 0 0 1 5-5h10z M7 22l-4-4 4-4v3h10a3 3 0 0 0 3-3h2a5 5 0 0 1-5 5H7z",
};

export function createTemporalLayerControls({ frames, onFrameChange }) {
  if (!Array.isArray(frames) || typeof onFrameChange !== "function" ||
      frames.some((frame, index) => !frame || !Number.isSafeInteger(frame.timestamp) ||
        !Number.isFinite(new Date(frame.timestamp).getTime()) ||
        (index > 0 && frame.timestamp <= frames[index - 1].timestamp))) {
    throw new TypeError("Quadros temporais devem ter timestamps válidos, únicos e em ordem crescente.");
  }
  const items = frames.slice();
  const element = document.createElement("section");
  element.className = "layer-temporal";
  element.setAttribute("aria-label", "Controles temporais da camada");
  const row = document.createElement("div");
  row.className = "layer-temporal-row";
  const firstDate = document.createElement("time");
  const lastDate = document.createElement("time");
  firstDate.className = "layer-temporal-date";
  lastDate.className = "layer-temporal-date is-last";
  const transport = document.createElement("div");
  transport.className = "layer-temporal-transport";

  function button(label, icon) {
    const result = document.createElement("button");
    result.type = "button";
    result.className = "layer-temporal-button";
    result.setAttribute("aria-label", label);
    result.title = label;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", paths[icon]);
    svg.append(path);
    result.append(svg);
    return result;
  }

  const first = button("Voltar ao primeiro quadro", "first");
  const previous = button("Voltar um intervalo", "previous");
  const play = button("Reproduzir", "play");
  const next = button("Avançar um intervalo", "next");
  const last = button("Avançar ao último quadro", "last");
  const loop = button("Repetir reprodução", "loop");
  loop.setAttribute("aria-pressed", "false");
  transport.append(first, previous, play, next, last);
  row.append(firstDate, transport, lastDate);

  const interval = document.createElement("details");
  interval.className = "layer-temporal-interval";
  const summary = document.createElement("summary");
  const options = document.createElement("div");
  options.className = "layer-temporal-options";
  const amountLabel = document.createElement("label");
  amountLabel.textContent = "Intervalo";
  const amount = document.createElement("input");
  amount.type = "number";
  amount.min = "1";
  amount.max = "60";
  amount.step = "1";
  amount.value = "10";
  amountLabel.append(amount);
  const unitLabel = document.createElement("label");
  unitLabel.textContent = "Unidade";
  const unit = document.createElement("select");
  for (const name of Object.keys(units)) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name[0].toUpperCase() + name.slice(1);
    unit.append(option);
  }
  unitLabel.append(unit);
  options.append(amountLabel, unitLabel);
  interval.append(summary, options);

  const scrubRow = document.createElement("div");
  scrubRow.className = "layer-temporal-scrub";
  const slider = document.createElement("input");
  slider.type = "range";
  slider.className = "layer-temporal-slider";
  slider.setAttribute("aria-label", "Selecionar data do quadro");
  slider.min = String(items.length ? items[0].timestamp : 0);
  slider.max = String(items.length ? items[items.length - 1].timestamp : 0);
  slider.step = "1";
  const status = document.createElement("p");
  status.className = "layer-temporal-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "layer-temporal-retry";
  retry.textContent = "Tentar novamente";
  retry.hidden = true;
  scrubRow.append(slider, loop);
  element.append(row, interval, scrubRow, status, retry);

  let index = 0;
  let intervalAmount = 10;
  let intervalUnit = "minutos";
  let intervalValid = true;
  let playing = false;
  let repeating = false;
  let busy = false;
  let destroyed = false;
  let pendingIndex = null;
  let failedIndex = null;
  let inFlight = null;
  let timer = null;
  let message = items.length ? "" : "Nenhum quadro temporal disponível.";

  function stop() {
    playing = false;
    clearTimeout(timer);
    timer = null;
  }

  function update() {
    const available = items.length > 0;
    const multiple = items.length > 1;
    const firstTime = available ? items[0].timestamp : null;
    const lastTime = available ? items[items.length - 1].timestamp : null;
    for (const [node, time] of [[firstDate, firstTime], [lastDate, lastTime]]) {
      node.textContent = available ? formatDateTime(time, dateOptions) : "Indisponível";
      if (available) {
        node.dateTime = new Date(time).toISOString();
        node.title = `Fuso: ${getTimeZone()}`;
      } else {
        node.removeAttribute("datetime");
      }
    }
    summary.textContent = `${intervalAmount} ${intervalAmount === 1 ? units[intervalUnit].singular : units[intervalUnit].plural}`;
    first.disabled = busy || !multiple || index === 0;
    previous.disabled = first.disabled || !intervalValid;
    last.disabled = busy || !multiple || index === items.length - 1;
    next.disabled = last.disabled || !intervalValid;
    play.disabled = !multiple || !intervalValid || (busy && !playing);
    slider.disabled = !multiple;
    amount.disabled = !multiple;
    unit.disabled = !multiple;
    loop.disabled = !multiple;
    loop.setAttribute("aria-pressed", String(repeating));
    const playLabel = playing ? "Pausar" : "Reproduzir";
    play.setAttribute("aria-label", playLabel);
    play.title = playLabel;
    play.querySelector("path").setAttribute("d", paths[playing ? "pause" : "play"]);
    const displayedIndex = pendingIndex === null ? index : pendingIndex;
    slider.value = String(available ? items[displayedIndex].timestamp : 0);
    slider.setAttribute("aria-valuetext", available ? `${formatDateTime(items[displayedIndex].timestamp, dateOptions)} (${getTimeZone()})` : "Indisponível");
    status.textContent = intervalValid ? message : "Informe um intervalo inteiro entre 1 e 60.";
    retry.hidden = failedIndex === null;
    retry.disabled = busy;
  }

  function target(direction) {
    const targetTime = items[index].timestamp + direction * intervalAmount * units[intervalUnit].milliseconds;
    if (direction > 0) {
      const found = items.findIndex((frame, position) => position > index && frame.timestamp >= targetTime);
      return found < 0 ? items.length - 1 : found;
    }
    for (let position = index - 1; position >= 0; position--) {
      if (items[position].timestamp <= targetTime) return position;
    }
    return 0;
  }

  function schedule() {
    if (playing && !destroyed) {
      timer = setTimeout(() => {
        timer = null;
        if (index === items.length - 1) {
          if (!repeating) { stop(); update(); return; }
          show(0);
        } else {
          show(target(1));
        }
      }, 1000);
    }
  }

  async function show(nextIndex) {
    if (destroyed || busy || !items.length) return;
    busy = true;
    failedIndex = null;
    inFlight = new AbortController();
    message = "Carregando quadro…";
    update();
    try {
      await onFrameChange(items[nextIndex], nextIndex, inFlight.signal);
      if (destroyed) return;
      index = nextIndex;
      message = "";
      if (playing && index === items.length - 1 && !repeating) stop();
    } catch (error) {
      if (destroyed) return;
      console.error("Erro ao exibir quadro temporal:", error);
      stop();
      failedIndex = nextIndex;
      message = "Não foi possível exibir o quadro temporal. Tente novamente.";
    } finally {
      inFlight = null;
      if (!destroyed) {
        busy = false;
        const pending = pendingIndex;
        pendingIndex = null;
        if (pending !== null && pending !== index) {
          show(pending);
          return;
        }
        update();
        schedule();
      }
    }
  }

  function navigate(nextIndex) {
    stop();
    if (busy) {
      pendingIndex = nextIndex;
      update();
    } else if (nextIndex !== index) {
      show(nextIndex);
    } else {
      update();
    }
  }

  first.addEventListener("click", () => navigate(0));
  previous.addEventListener("click", () => navigate(target(-1)));
  next.addEventListener("click", () => navigate(target(1)));
  last.addEventListener("click", () => navigate(items.length - 1));
  play.addEventListener("click", () => {
    if (playing) {
      stop();
      update();
    } else {
      playing = true;
      if (index === items.length - 1) show(0);
      else { update(); schedule(); }
    }
  });
  loop.addEventListener("click", () => {
    repeating = !repeating;
    update();
  });
  retry.addEventListener("click", () => {
    if (failedIndex !== null) show(failedIndex);
  });
  slider.addEventListener("input", () => {
    const value = Number(slider.value);
    let nearest = 0;
    for (let position = 1; position < items.length; position++) {
      if (Math.abs(items[position].timestamp - value) < Math.abs(items[nearest].timestamp - value)) nearest = position;
    }
    navigate(nearest);
  });
  function updateInterval() {
    const value = Number(amount.value);
    if (!Number.isInteger(value) || value < 1 || value > 60 || !Object.hasOwn(units, unit.value)) {
      stop();
      intervalValid = false;
      update();
      return;
    }
    intervalValid = true;
    intervalAmount = value;
    intervalUnit = unit.value;
    if (failedIndex === null) message = "";
    update();
  }
  amount.addEventListener("change", updateInterval);
  unit.addEventListener("change", updateInterval);
  const unsubscribe = onTimeZoneChange(update);
  update();
  if (items.length) show(0);
  return {
    element,
    destroy() {
      destroyed = true;
      stop();
      if (inFlight) inFlight.abort();
      unsubscribe();
      element.remove();
    },
  };
}
