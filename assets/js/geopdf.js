const LIBRARIES = [
  {
    name: "html2canvas",
    url: "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js",
    integrity: "sha384-ZZ1pncU3bQe8y31yfZdMFdSpttDoPmOZg2wguVK9almUodir1PghgT0eY7Mrty8H",
  },
  {
    name: "PDFLib",
    url: "https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js",
    integrity: "sha384-weMABwrltA6jWR8DDe9Jp5blk+tZQh7ugpCsF3JwSA53WZM9/14PjS5LAJNHNjAI",
  },
];

const WEB_MERCATOR_WKT = 'PROJCS["WGS_1984_Web_Mercator_Auxiliary_Sphere",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Mercator_Auxiliary_Sphere"],PARAMETER["False_Easting",0.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",0.0],PARAMETER["Standard_Parallel_1",0.0],PARAMETER["Auxiliary_Sphere_Type",0.0],UNIT["Meter",1.0]]';

function loadLibrary({ name, url, integrity }) {
  if (window[name]) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.integrity = integrity;
    script.crossOrigin = "anonymous";
    script.onload = () => window[name] ? resolve() : reject(new Error(`Biblioteca ${name} indisponível.`));
    script.onerror = () => reject(new Error(`Não foi possível carregar ${name}. Verifique a conexão.`));
    document.head.append(script);
  });
}

function isDisplayed(element, stop) {
  for (let node = element; node && node !== stop; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
  }
  return true;
}

function checkMapImages(container) {
  const bounds = container.getBoundingClientRect();
  for (const tile of container.querySelectorAll("img.leaflet-tile")) {
    if (!isDisplayed(tile.parentElement, container)) continue;
    const rect = tile.getBoundingClientRect();
    if (rect.right <= bounds.left || rect.left >= bounds.right || rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
    if (!tile.complete || !tile.naturalWidth) throw new Error("Há imagens do mapa carregando ou indisponíveis. Aguarde ou tente novamente.");
    if (new URL(tile.currentSrc || tile.src, location.href).origin !== location.origin && tile.crossOrigin !== "anonymous") {
      throw new Error("Uma camada visível não permite captura segura. Oculte-a e tente novamente.");
    }
  }
  for (const canvas of container.querySelectorAll("canvas")) {
    if (!canvas.width || !canvas.height || !isDisplayed(canvas, container)) continue;
    try {
      canvas.getContext("2d").getImageData(0, 0, 1, 1);
    } catch (error) {
      console.error("Não foi possível ler uma camada do mapa.", error);
      throw new Error("Uma camada visível impede a captura. Oculte-a e tente novamente.");
    }
  }
}

function footerCanvas(width, lines) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  const context = canvas.getContext("2d");
  const padding = 18;
  const fontSize = 12;
  const lineHeight = 18;
  context.font = `${fontSize}px sans-serif`;
  const wrapped = [];
  for (const entry of lines) {
    const { text, color, opacity } = typeof entry === "string" ? { text: entry } : entry;
    let current = "";
    for (const word of text.trim().split(/\s+/)) {
      const next = current ? `${current} ${word}` : word;
      if (current && context.measureText(next).width > width - 2 * padding - (color ? 18 : 0)) {
        wrapped.push({ text: current, color, opacity });
        current = word;
      } else current = next;
    }
    if (current) wrapped.push({ text: current, color, opacity });
  }
  canvas.height = padding * 2 + wrapped.length * lineHeight;
  context.fillStyle = "#161b22";
  context.fillRect(0, 0, width, canvas.height);
  context.fillStyle = "#f0f3f6";
  context.font = `${fontSize}px sans-serif`;
  context.textBaseline = "top";
  wrapped.forEach((line, index) => {
    const y = padding + index * lineHeight;
    if (line.color) {
      context.globalAlpha = line.opacity ?? 1;
      context.fillStyle = line.color;
      context.fillRect(padding, y + 2, 10, 10);
      context.globalAlpha = 1;
      context.fillStyle = "#f0f3f6";
    }
    context.fillText(line.text, padding + (line.color ? 18 : 0), y);
  });
  return canvas;
}

function canvasBytes(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) { reject(new Error("Não foi possível gerar a imagem do mapa.")); return; }
      try { resolve(await blob.arrayBuffer()); } catch (error) { reject(error); }
    }, "image/png");
  });
}

export async function createGeoPdf(PDFLib, mapCanvas, footer, northWest, southEast) {
  const { PDFDocument, PDFName, PDFString } = PDFLib;
  const width = mapCanvas.width;
  const height = mapCanvas.height;
  if (!width || !height || !footer.height || width > 14400 || height + footer.height > 14400) {
    throw new Error("A dimensão do mapa não é compatível com a exportação em PDF.");
  }
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([width, height + footer.height]);
  const image = await pdf.embedPng(await canvasBytes(mapCanvas));
  const footerImage = await pdf.embedPng(await canvasBytes(footer));
  page.drawImage(image, { x: 0, y: footer.height, width, height });
  page.drawImage(footerImage, { x: 0, y: 0, width, height: footer.height });
  const context = pdf.context;
  const gcs = context.register(context.obj({
    Type: "PROJCS", EPSG: 3857, WKT: PDFString.of(WEB_MERCATOR_WKT),
  }));
  const measure = context.register(context.obj({
    Type: "Measure", Subtype: "GEO", GCS: gcs,
    Bounds: [0, 1, 0, 0, 1, 0, 1, 1],
    LPTS: [0, 1, 0, 0, 1, 0, 1, 1],
    GPTS: [
      northWest.lat, northWest.lng, southEast.lat, northWest.lng,
      southEast.lat, southEast.lng, northWest.lat, southEast.lng,
    ],
  }));
  const viewport = context.register(context.obj({
    Type: "Viewport", Name: PDFString.of("Mapa POLO"),
    BBox: [0, footer.height, width, footer.height + height], Measure: measure,
  }));
  page.node.set(PDFName.of("VP"), context.obj([viewport]));
  pdf.setTitle("POLO Amazônia - mapa georreferenciado");
  return pdf.save({ useObjectStreams: false });
}

function mapDescription(map) {
  const analysis = document.querySelector(".view-modes button.active")?.textContent.trim() || "Análise territorial";
  const statusId = document.getElementById("mode-thermal").classList.contains("active") ? "thermal-status" :
    document.getElementById("mode-anomaly").classList.contains("active") ? "load-status" : "fires-status";
  const dataStatus = document.getElementById(statusId).textContent.trim();
  const layers = [...document.querySelectorAll("#layers-list .layer-card-title")].map((node) => node.textContent.trim());
  const dailyDates = [...document.querySelectorAll("#layers-list .layer-card")]
    .filter((card) => card.querySelector(".layer-visibility")?.getAttribute("aria-pressed") === "true")
    .map((card) => {
      const status = card.querySelector(".layer-daily-status");
      return status ? `${card.querySelector(".layer-card-title").textContent.trim()}: ${status.textContent.trim()}` : null;
    }).filter(Boolean);
  const territorial = document.getElementById("territorial-map-legends");
  const legend = [];
  if (!territorial.hidden) {
    const section = [...territorial.querySelectorAll("section")].find((item) => !item.hidden);
    if (section) {
      legend.push(`Legenda: ${section.querySelector("h2 span:first-child, h2")?.textContent.trim() || "Análise territorial"}`);
      for (const item of section.querySelectorAll("li, :scope > span")) {
        const symbol = item.querySelector("i");
        const text = item.textContent.replace(/\s+/g, " ").trim();
        if (!text) continue;
        if (symbol) {
          const style = getComputedStyle(symbol);
          legend.push({ text, color: style.backgroundColor, opacity: Number(style.opacity) });
        } else legend.push(text);
      }
    }
  } else {
    const layerLegend = document.getElementById("layer-map-legend");
    const text = layerLegend.innerText.replace(/\s+/g, " ").trim();
    legend.push(`Legenda selecionada: ${text || "consulte a camada no POLO"}`);
  }
  const attributions = map.attributionControl.getContainer().innerText.replace(/\s+/g, " ").trim();
  const goesClock = document.getElementById("goes-map-clock");
  return [
    `POLO Amazônia · ${analysis} · gerado em ${new Date().toLocaleString("pt-BR")} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`,
    `${document.getElementById("map-place").textContent} · ${dataStatus}`,
    `Camadas no gerenciador: ${layers.join(", ") || "nenhuma"}. ${goesClock.hidden ? "" : goesClock.textContent}`,
    ...dailyDates,
    ...legend,
    "Imagem estática. Dados provisórios, sujeitos a atrasos e limitações; ausência de detecção não comprova ausência de fogo.",
    `Fontes cartográficas: ${attributions}`,
  ];
}

function viewSignature() {
  const ids = ["mode-fires", "mode-thermal", "mode-anomaly", "fires-status", "thermal-status", "load-status", "goes-map-clock"];
  return JSON.stringify({
    values: ids.map((id) => {
      const element = document.getElementById(id);
      return [element.className, element.hidden, element.textContent];
    }),
    layers: [...document.querySelectorAll("#layers-list .layer-card")].map((element) => element.outerHTML),
  });
}

function positionVectorRenderers(container) {
  for (const svg of container.querySelectorAll(".leaflet-pane > svg")) {
    const style = svg.ownerDocument.defaultView.getComputedStyle(svg);
    if (style.transform === "none") continue;
    const transform = new DOMMatrixReadOnly(style.transform);
    const left = parseFloat(style.left);
    const top = parseFloat(style.top);
    if (!transform.is2D || transform.a !== 1 || transform.b !== 0 || transform.c !== 0 ||
      transform.d !== 1 || !Number.isFinite(left) || !Number.isFinite(top)) {
      throw new Error("Não foi possível posicionar uma camada vetorial para exportação.");
    }
    // html2canvas applies an SVG's CSS translation twice; position the clone instead.
    svg.style.left = `${left + transform.e}px`;
    svg.style.top = `${top + transform.f}px`;
    svg.style.transform = "none";
  }
}

export function initGeoPdfExport(map, button, status) {
  button.addEventListener("click", async () => {
    const report = (message) => { status.textContent = message; status.hidden = false; };
    button.disabled = true;
    let moved = false;
    const markMoved = () => { moved = true; };
    map.on("movestart zoomstart resize", markMoved);
    try {
      report("Preparando exportação georreferenciada…");
      await Promise.all(LIBRARIES.map(loadLibrary));
      const container = map.getContainer();
      const size = map.getSize();
      if (size.x < 100 || size.y < 100) throw new Error("A área do mapa é pequena demais para exportar.");
      checkMapImages(container);
      const northWest = map.containerPointToLatLng([0, 0]);
      const southEast = map.containerPointToLatLng([size.x, size.y]);
      const description = mapDescription(map);
      const signature = viewSignature();
      const mapCanvas = await window.html2canvas(container, {
        backgroundColor: "#0d1117", scale: 1, useCORS: true,
        width: size.x, height: size.y, windowWidth: document.documentElement.clientWidth,
        onclone: (doc) => {
          const clone = doc.getElementById(container.id);
          const rect = clone.getBoundingClientRect();
          if (Math.abs(rect.width - size.x) > 1 || Math.abs(rect.height - size.y) > 1) {
            throw new Error("O tamanho do mapa mudou durante a captura.");
          }
          positionVectorRenderers(clone);
        },
        ignoreElements: (element) => element.classList?.contains("leaflet-control-container"),
      });
      if (moved || map.getSize().x !== size.x || map.getSize().y !== size.y) {
        throw new Error("O mapa mudou durante a captura. Tente novamente sem movê-lo.");
      }
      if (mapCanvas.width !== size.x || mapCanvas.height !== size.y) {
        throw new Error("A imagem capturada não corresponde às dimensões do mapa.");
      }
      checkMapImages(container);
      if (viewSignature() !== signature) {
        throw new Error("As camadas mudaram durante a captura. Pause a animação e tente novamente.");
      }
      report("Gerando PDF georreferenciado…");
      const footer = footerCanvas(mapCanvas.width, description);
      const bytes = await createGeoPdf(window.PDFLib, mapCanvas, footer, northWest, southEast);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `polo-mapa-${new Date().toISOString().replace(/[:.]/g, "-")}.pdf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      report("PDF gerado. É uma imagem estática; confira sua posição no aplicativo de campo.");
    } catch (error) {
      console.error("Erro ao exportar PDF georreferenciado:", error);
      report(`Não foi possível exportar o mapa: ${error.message}`);
    } finally {
      map.off("movestart zoomstart resize", markMoved);
      button.disabled = false;
    }
  });
}
