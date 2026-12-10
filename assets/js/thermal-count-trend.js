import { formatDateTime, getTimeZone } from "./time-zone.js";

const hourMs = 60 * 60 * 1000;
const windows = [12, 24, 48, 72];
const formatNumber = new Intl.NumberFormat("pt-BR");
const formatMean = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const formatPercent = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });

export function thermalCountSeries(history, latest, hours, matchesSelection) {
  if (!Array.isArray(history) || !Number.isFinite(Date.parse(latest)) ||
      !windows.includes(hours) || typeof matchesSelection !== "function") {
    throw new TypeError("Dados ou período da evolução térmica inválidos.");
  }
  return history.slice(-hours).map((sample, index, samples) => {
    const start = Date.parse(sample.hour_utc);
    const partial = index === samples.length - 1;
    return {
      start, end: partial ? Date.parse(latest) : start + hourMs, partial,
      count: sample.groups === null ? null : sample.groups.reduce(
        (sum, group) => sum + (matchesSelection(group.areas) ? group.count : 0), 0
      ),
    };
  });
}

export function thermalCountAnalysis(slots) {
  const counts = slots.map((slot) => slot.count);
  const means = counts.map((_, index) => {
    if (index < 3) return null;
    const values = counts.slice(index - 3, index + 1);
    return values.some((value) => value === null) ? null : values.reduce((a, b) => a + b, 0) / 4;
  });
  const unavailable = { kind: "indisponivel", text: "—", description: "variação indisponível" };
  if (counts.length < 2 || counts.length % 2 !== 0 || counts.some((value) => value === null)) {
    return { means, trend: counts.map(() => null), change: unavailable };
  }
  const half = counts.length / 2;
  const first = counts.slice(0, half).reduce((a, b) => a + b, 0) / half;
  const last = counts.slice(half).reduce((a, b) => a + b, 0) / half;
  const average = (first + last) / 2;
  const center = (counts.length - 1) / 2;
  let numerator = 0;
  let denominator = 0;
  for (const [index, count] of counts.entries()) {
    numerator += (index - center) * (count - average);
    denominator += (index - center) ** 2;
  }
  const slope = numerator / denominator;
  const trend = counts.map((_, index) => average + slope * (index - center));
  if (first === 0) {
    return { means, trend, change: last === 0
      ? { kind: "estavel", text: "• 0%", description: "sem variação" }
      : { kind: "alta", text: "▲ Novo", description: "variação percentual indisponível: média inicial zero" } };
  }
  const percent = (last - first) / first * 100;
  const kind = percent > 0 ? "alta" : percent < 0 ? "queda" : "estavel";
  const symbol = percent > 0 ? "▲" : percent < 0 ? "▼" : "•";
  const magnitude = formatPercent.format(Math.abs(percent));
  const text = percent !== 0 && magnitude === "0"
    ? `${symbol} <0,1%`
    : `${symbol} ${percent > 0 ? "+" : percent < 0 ? "-" : ""}${magnitude}%`;
  return { means, trend, change: { kind, text, description: `${kind === "alta" ? "aumento" : kind === "queda" ? "queda" : "estabilidade"}: ${text}` } };
}

export function initThermalCountTrend() {
  const buttons = [...document.querySelectorAll("[data-thermal-count-hours]")];
  const status = document.getElementById("thermal-count-status");
  const content = document.getElementById("thermal-count-content");
  const canvas = document.getElementById("thermal-count-chart");
  const chartError = document.getElementById("thermal-count-chart-error");
  const values = document.getElementById("thermal-count-values");
  let selectedHours = 24;
  let history = null;
  let latest = null;
  let matchesSelection = null;
  let chart = null;

  function clear(message) {
    history = null;
    latest = null;
    if (chart) chart.destroy();
    chart = null;
    content.hidden = true;
    status.textContent = message;
    values.replaceChildren();
    for (const button of buttons) {
      button.querySelector(".trend-change").textContent = "—";
      button.dataset.trend = "indisponivel";
      button.setAttribute("aria-label", `${button.dataset.thermalCountHours} horas: dados indisponíveis`);
    }
  }

  function render() {
    for (const button of buttons) {
      const hours = Number(button.dataset.thermalCountHours);
      const selected = hours === selectedHours;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
      const slots = history ? thermalCountSeries(history, latest, hours, matchesSelection) : null;
      const result = slots ? thermalCountAnalysis(slots) : null;
      const change = result?.change || { kind: "indisponivel", text: "—", description: "variação indisponível" };
      const changeElement = button.querySelector(".trend-change");
      changeElement.textContent = change.text;
      changeElement.style.setProperty("--variation-length", String(change.text.length));
      button.dataset.trend = change.kind;
      button.setAttribute("aria-label", `${hours} horas: ${change.description}`);
    }
    if (!history) return;

    const slots = thermalCountSeries(history, latest, selectedHours, matchesSelection);
    const { means, trend } = thermalCountAnalysis(slots);
    const short = (time) => formatDateTime(time, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    const interval = (slot) => `${formatDateTime(slot.start)} – ${formatDateTime(slot.end)} (${slot.partial ? "parcial, fim inclusivo" : "fim exclusivo"})`;
    const missing = slots.filter((slot) => slot.count === null).length;
    status.textContent = `${short(slots[0].start)}–${short(slots[slots.length - 1].end)} · ${getTimeZone()} · última hora parcial.` +
      (missing ? ` ${formatNumber.format(missing)} ${missing === 1 ? "hora sem dados" : "horas sem dados"}; variação e tendência indisponíveis.` : "");
    content.hidden = false;
    values.replaceChildren();
    const table = document.createElement("table");
    const header = table.createTHead().insertRow();
    for (const text of [`Intervalo (${getTimeZone()})`, "Ativas", "Média móvel (4h)", "Tendência"]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = text;
      header.append(th);
    }
    const body = table.createTBody();
    for (const [index, slot] of slots.entries()) {
      const row = body.insertRow();
      row.insertCell().textContent = interval(slot);
      row.insertCell().textContent = slot.count === null ? "—" : formatNumber.format(slot.count);
      row.insertCell().textContent = means[index] === null ? "—" : formatMean.format(means[index]);
      row.insertCell().textContent = trend[index] === null ? "—" : formatMean.format(trend[index]);
    }
    values.append(table);
    canvas.setAttribute("aria-label", `Anomalias ativas por hora, média móvel de 4 horas e tendência linear nas últimas ${selectedHours} horas, no fuso ${getTimeZone()}. Consulte os valores por hora para detalhes.`);
    if (chart) chart.destroy();
    chart = null;
    chartError.hidden = true;
    if (typeof Chart === "undefined") {
      chartError.textContent = "Gráfico indisponível: não foi possível carregar a biblioteca. Consulte os valores por hora.";
      chartError.hidden = false;
      return;
    }
    chart = new Chart(canvas, {
      type: "bar",
      data: {
        labels: slots.map((slot) => [
          formatDateTime(slot.start, { hour: "2-digit", minute: "2-digit" }),
          formatDateTime(slot.start, { day: "2-digit", month: "2-digit" }),
        ]),
        datasets: [{
          type: "line", label: "Tendência linear", data: trend,
          borderColor: "#38bdf8", borderWidth: 2, borderDash: [5, 3], pointRadius: 0, pointHoverRadius: 4, order: 1,
        }, {
          type: "line", label: "Média móvel (4h)", data: means,
          borderColor: "#fbbf24", borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: .2, order: 2,
        }, {
          type: "bar", label: "Anomalias ativas", data: slots.map((slot) => slot.count),
          backgroundColor: "rgba(239,68,68,.85)", borderRadius: 3, barPercentage: .8, order: 3,
        }],
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: {
            title: (items) => `${interval(slots[items[0].dataIndex])} · ${getTimeZone()}`,
            label: (context) => `${context.dataset.label}: ${context.dataset.type === "line" ? formatMean.format(context.parsed.y) : formatNumber.format(context.parsed.y)}`,
          } },
        },
        scales: {
          x: { grid: { display: false }, border: { display: false }, ticks: { color: "#9ca9b9", font: { size: 10 }, maxTicksLimit: 5, maxRotation: 0 } },
          y: { suggestedMin: 0, border: { display: false }, grid: { color: "rgba(255,255,255,.06)" },
            ticks: { color: "#9ca9b9", font: { size: 10 } } },
        },
      },
    });
  }

  for (const button of buttons) {
    button.addEventListener("click", () => {
      selectedHours = Number(button.dataset.thermalCountHours);
      render();
    });
  }
  return {
    setData(nextHistory, nextLatest, selection) {
      if (!nextHistory || !nextLatest) {
        clear("Histórico horário indisponível; é necessário atualizar o processamento térmico.");
        return;
      }
      history = nextHistory;
      latest = nextLatest;
      matchesSelection = selection;
      render();
    },
    clear,
  };
}
