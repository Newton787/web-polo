import { formatDateTime, getTimeZone } from "./time-zone.js";

const integer = new Intl.NumberFormat("pt-BR");
const decimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const windows = [1, 3, 7, 15, 30];

function variacao(atual, anterior) {
  if (atual == null || anterior == null) return { tipo: "indisponivel", texto: "—" };
  if (![atual, anterior].every((value) => Number.isFinite(value) && value >= 0)) {
    throw new RangeError("As contagens da tendência devem ser números não negativos.");
  }
  if (anterior === 0) {
    return atual === 0 ? { tipo: "estavel", texto: "• 0%" } : { tipo: "alta", texto: "▲ Novo" };
  }
  const diferenca = (atual - anterior) * 100;
  const percentual = diferenca / anterior;
  const tipo = diferenca > 15 * anterior ? "alta" : diferenca < -15 * anterior ? "queda" : "estavel";
  const arredondado = Math.round(Math.abs(percentual));
  const sinal = percentual > 0 ? "+" : percentual < 0 && arredondado !== 0 ? "-" : "";
  const simbolo = tipo === "alta" ? "▲" : tipo === "queda" ? "▼" : "•";
  return { tipo, texto: `${simbolo} ${sinal}${integer.format(arredondado)}%`, percentual };
}

export function calcularVariacao24h(atual, anterior) {
  return variacao(atual, anterior);
}

export function calcularVariacaoJanela(valores, dias) {
  if (!Array.isArray(valores) || !Number.isInteger(dias) || dias < 1) {
    throw new TypeError("Série diária ou janela inválida.");
  }
  if (valores.length < 2 * dias) return { tipo: "indisponivel", texto: "—" };
  const anteriores = valores.slice(-2 * dias, -dias);
  const atuais = valores.slice(-dias);
  if (![...anteriores, ...atuais].every((value) => Number.isFinite(value) && value >= 0)) {
    throw new RangeError("A série diária deve conter números não negativos.");
  }
  const somaAtual = atuais.reduce((sum, value) => sum + value, 0);
  const somaAnterior = anteriores.reduce((sum, value) => sum + value, 0);
  return { ...variacao(somaAtual, somaAnterior), atual: somaAtual / dias, anterior: somaAnterior / dias };
}

export function calcularSerieMediaMovel(valores, dias) {
  if (!Array.isArray(valores) || !Number.isInteger(dias) || dias < 1 ||
      valores.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new TypeError("Série diária ou janela inválida.");
  }
  let soma = 0;
  return valores.map((value, index) => {
    soma += value;
    if (index >= dias) soma -= valores[index - dias];
    return index >= dias - 1 ? soma / dias : null;
  });
}

export function initEvolucaoFocos({ canvas, buttons, status, chartError, legendMean, note, valuesContainer }) {
  let selecionada = 7;
  let chart;
  let dados = { days: [], currentDay: null, rolling: null };
  const startOfDay = (day) => Date.parse(`${day.date}T00:00:00Z`);
  const endOfDay = (day) => day.partial ? Date.parse(dados.end) : startOfDay(day) + 86400000;
  const shortTime = (time) => formatDateTime(time, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const interval = (day) => `${formatDateTime(startOfDay(day))} – ${formatDateTime(endOfDay(day))}${day.partial ? " (parcial, fim inclusivo)" : " (fim exclusivo)"}`;

  function atualizar() {
    const valores = dados.days.map((day) => day.value);
    const diasDoGrafico = dados.currentDay ? [...dados.days, dados.currentDay] : dados.days;
    const valoresDoGrafico = diasDoGrafico.map((day) => day.value);
    const resultados = new Map(windows.map((dias) => [dias, dias === 1
      ? calcularVariacao24h(dados.rolling?.atual, dados.rolling?.anterior)
      : calcularVariacaoJanela(valores, dias)]));
    for (const button of buttons) {
      const dias = Number(button.dataset.trendDays);
      const ativo = dias === selecionada;
      const resultado = resultados.get(dias);
      const value = button.querySelector(".trend-change");
      value.textContent = resultado.texto;
      value.style.setProperty("--variation-length", String(resultado.texto.length));
      button.dataset.trend = resultado.tipo;
      button.classList.toggle("active", ativo);
      button.setAttribute("aria-selected", String(ativo));
      button.tabIndex = ativo ? 0 : -1;
      if (ativo) canvas.closest('[role="tabpanel"]')?.setAttribute("aria-labelledby", button.id);
      const nome = dias === 1 ? "24 horas" : `${dias} dias`;
      const significado = { alta: "tendência de alta", queda: "tendência de queda", estavel: "estabilidade", indisponivel: "histórico insuficiente ou indisponível" };
      button.setAttribute("aria-label", `${nome}: ${significado[resultado.tipo]}, ${resultado.texto}`);
    }

    const linhaDias = selecionada === 1 ? 3 : selecionada;
    const serie = calcularSerieMediaMovel(valoresDoGrafico, linhaDias);
    const exibidos = diasDoGrafico.slice(-30).map((day, offset) => ({
      ...day, mean: serie[serie.length - Math.min(30, diasDoGrafico.length) + offset],
    }));
    legendMean.textContent = `Média móvel (${linhaDias}d)`;
    note.hidden = selecionada !== 1;
    valuesContainer.replaceChildren();

    if (selecionada === 1) {
      status.textContent = dados.rolling
        ? `Últimas 24h (${integer.format(dados.rolling.atual)} focos) vs. 24h anteriores · gráfico inclui dia corrente parcial`
        : "Comparação de 24 horas indisponível.";
    } else if (exibidos.length) {
      const media = serie[serie.length - 1];
      const detalhe = media == null ? "histórico insuficiente" : `${decimal.format(media)}/dia`;
      const cobertura = dados.currentDay ? " · inclui dia corrente parcial" : "";
      status.textContent = `${shortTime(startOfDay(exibidos[0]))}–${shortTime(endOfDay(exibidos[exibidos.length - 1]))} · média móvel de ${selecionada}d (${detalhe})${cobertura} · ${getTimeZone()}`;
    } else {
      status.textContent = "Série diária indisponível.";
    }
    if (dados.statusError) status.textContent = dados.statusError;

    if (chart) {
      chart.destroy();
      chart = undefined;
    }
    chartError.hidden = true;
    if (!exibidos.length) return;
    const table = document.createElement("table");
    const header = table.createTHead().insertRow();
    for (const label of [`Intervalo (${getTimeZone()})`, "Focos", `Média (${linhaDias} dias)`]) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = label;
      header.append(cell);
    }
    const body = table.createTBody();
    for (const day of exibidos) {
      const row = body.insertRow();
      for (const text of [interval(day), integer.format(day.value), day.mean == null ? "—" : decimal.format(day.mean)]) {
        row.insertCell().textContent = text;
      }
    }
    valuesContainer.append(table);
    const resumoParcial = dados.currentDay ? "; último dia parcial incluído na média móvel" : "";
    canvas.setAttribute("aria-label", `Focos diários e média móvel de ${linhaDias} dias, de ${shortTime(startOfDay(exibidos[0]))} a ${shortTime(endOfDay(exibidos[exibidos.length - 1]))} em ${getTimeZone()}${resumoParcial}.`);
    if (typeof Chart === "undefined") {
      chartError.textContent = "Gráfico indisponível: não foi possível carregar a biblioteca. Consulte os valores diários.";
      chartError.hidden = false;
      return;
    }
    chartError.hidden = true;
    const crosshair = {
      id: "poloCrosshair",
      afterDatasetsDraw(instance) {
        const active = instance.tooltip?.getActiveElements();
        if (!active?.length) return;
        const x = active[0].element.x;
        const ctx = instance.ctx;
        ctx.save();
        ctx.strokeStyle = "rgba(255,255,255,.15)";
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x, instance.chartArea.top);
        ctx.lineTo(x, instance.chartArea.bottom);
        ctx.stroke();
        ctx.restore();
      },
    };
    const hatchCanvas = document.createElement("canvas");
    hatchCanvas.width = 8;
    hatchCanvas.height = 8;
    const hatchContext = hatchCanvas.getContext("2d");
    hatchContext.fillStyle = "#7f1d1d";
    hatchContext.fillRect(0, 0, 8, 8);
    hatchContext.strokeStyle = "#fb7185";
    hatchContext.lineWidth = 2;
    hatchContext.beginPath();
    hatchContext.moveTo(-2, 8);
    hatchContext.lineTo(8, -2);
    hatchContext.moveTo(2, 10);
    hatchContext.lineTo(10, 2);
    hatchContext.stroke();
    let hatchPattern;
    chart = new Chart(canvas, {
      type: "bar",
      plugins: [crosshair],
      data: {
        labels: exibidos.map((day) => formatDateTime(startOfDay(day), { day: "2-digit", month: "2-digit" })),
        datasets: [{
          type: "line", label: `Média móvel (${linhaDias}d)`,
          data: exibidos.map((day) => day.mean), borderColor: "#fbbf24",
          borderWidth: 2, borderDash: selecionada === 1 ? [5, 4] : [],
          cubicInterpolationMode: "monotone", tension: .35,
          pointRadius: 0, pointHoverRadius: 4, pointHoverBackgroundColor: "#fbbf24",
          pointHoverBorderColor: "#161b22", pointHoverBorderWidth: 2, order: 1,
        }, {
          type: "bar", label: "Focos diários", data: exibidos.map((day) => day.value),
          backgroundColor(context) {
            if (exibidos[context.dataIndex].partial) {
              hatchPattern ??= context.chart.ctx.createPattern(hatchCanvas, "repeat");
              return hatchPattern;
            }
            if (selecionada === 1 && context.dataIndex === exibidos.length - 1) return "rgba(248,113,113,.95)";
            const { ctx, chartArea } = context.chart;
            if (!chartArea) return "rgba(239,68,68,.85)";
            const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            gradient.addColorStop(0, "rgba(239,68,68,.85)");
            gradient.addColorStop(1, "rgba(239,68,68,.10)");
            return gradient;
          },
          hoverBackgroundColor: "rgba(248,113,113,.95)",
          borderRadius: { topLeft: 3, topRight: 3 },
          barPercentage: .68, categoryPercentage: .95, order: 2,
        }],
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "rgba(15,19,23,.92)", borderColor: "rgba(255,255,255,.1)",
            borderWidth: 1, titleColor: "#f0f3f6", bodyColor: "#f0f3f6",
            callbacks: {
              title: (items) => `${interval(exibidos[items[0].dataIndex])} · ${getTimeZone()}`,
              label: (context) => {
                const parcial = context.dataset.type === "bar" && exibidos[context.dataIndex].partial;
                return `${context.dataset.label}${parcial ? " (parcial)" : ""}: ${decimal.format(context.parsed.y)}`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false }, border: { display: false },
            ticks: { color: "#9ca9b9", font: { size: 10 }, maxRotation: 0, minRotation: 0, maxTicksLimit: 5 },
          },
          y: {
            beginAtZero: true, border: { display: false, dash: [3, 3] },
            grid: { color: "rgba(255,255,255,.06)", tickLength: 0 },
            ticks: { color: "#9ca9b9", font: { size: 10 }, maxTicksLimit: 5,
              callback: (value) => value >= 1000 ? `${decimal.format(value / 1000)}k` : decimal.format(value) },
          },
        },
      },
    });
  }

  for (const button of buttons) {
    button.addEventListener("click", () => {
      selecionada = Number(button.dataset.trendDays);
      atualizar();
    });
    button.addEventListener("keydown", (event) => {
      const index = windows.indexOf(selecionada);
      let next;
      if (event.key === "ArrowRight") next = (index + 1) % windows.length;
      else if (event.key === "ArrowLeft") next = (index + windows.length - 1) % windows.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = windows.length - 1;
      else return;
      event.preventDefault();
      selecionada = windows[next];
      atualizar();
      buttons[next].focus();
    });
  }
  return { render(next) { dados = next; atualizar(); } };
}
