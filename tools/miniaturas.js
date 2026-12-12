import { layerDefinitions, ucSpheres } from "../assets/js/layers-manager.js?v=50";
import { AMAZONIA_BOUNDS } from "../assets/js/operational-fires.js?v=51";
import { dailyTileUrl } from "../assets/js/gibs-daily.js?v=2";
import { fetchWindForecast, sampleWind, speedColor } from "../assets/js/wind-layer.js?v=5";

const ZOOM = 4;
const WORLD = 256 * 2 ** ZOOM;
const definitions = layerDefinitions.filter((entry) => entry.id !== "sentinel2");
const byId = new Map(definitions.map((entry) => [entry.id, entry]));

function project(lat, lon) {
  const radians = lat * Math.PI / 180;
  return {
    x: (lon + 180) / 360 * WORLD,
    y: (1 - Math.log(Math.tan(radians) + 1 / Math.cos(radians)) / Math.PI) / 2 * WORLD,
  };
}

function unproject(x, y) {
  return {
    lon: x / WORLD * 360 - 180,
    lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / WORLD))) * 180 / Math.PI,
  };
}

function viewport(canvas) {
  const [[south, west], [north, east]] = AMAZONIA_BOUNDS;
  const northwest = project(north, west);
  const southeast = project(south, east);
  const scale = Math.min((canvas.width - 24) / (southeast.x - northwest.x),
    (canvas.height - 24) / (southeast.y - northwest.y));
  return {
    scale,
    left: (northwest.x + southeast.x) / 2 - canvas.width / (2 * scale),
    top: (northwest.y + southeast.y) / 2 - canvas.height / (2 * scale),
  };
}

async function json(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timeout = setTimeout(() => {
      image.src = "";
      reject(new Error(`Tempo esgotado ao carregar o bloco: ${url}`));
    }, 15000);
    image.crossOrigin = "anonymous";
    image.onload = () => { clearTimeout(timeout); resolve(image); };
    image.onerror = () => { clearTimeout(timeout); reject(new Error(`Não foi possível carregar o bloco: ${url}`)); };
    image.src = url;
  });
}

function requireRasterContent(context, canvas) {
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let visible = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const empty = pixels[i] <= 24 && pixels[i + 1] <= 36 && pixels[i + 2] <= 46;
    if (!empty) visible++;
  }
  if (visible < canvas.width * canvas.height * 0.001) {
    throw new Error("Imagem preta ou vazia; escolha outra data ou horário.");
  }
}

async function drawTiles(context, canvas, view, template) {
  const firstX = Math.floor(view.left / 256);
  const lastX = Math.floor((view.left + canvas.width / view.scale) / 256);
  const firstY = Math.floor(view.top / 256);
  const lastY = Math.floor((view.top + canvas.height / view.scale) / 256);
  const tiles = [];
  for (let y = firstY; y <= lastY; y++) {
    for (let x = firstX; x <= lastX; x++) {
      const url = template.replace("{z}", ZOOM).replace("{y}", y).replace("{x}", x);
      tiles.push(loadImage(url).then((image) => ({ image, x, y })));
    }
  }
  for (const tile of await Promise.all(tiles)) {
    context.drawImage(tile.image, (tile.x * 256 - view.left) * view.scale,
      (tile.y * 256 - view.top) * view.scale, 256 * view.scale, 256 * view.scale);
  }
}

function drawFeatures(context, view, data, colorFor, fill = false) {
  if (!Array.isArray(data.features) || !data.features.length) throw new Error("Limites territoriais vazios ou inválidos.");
  for (const feature of data.features) {
    const geometry = feature.geometry;
    if (!geometry || !["Polygon", "MultiPolygon"].includes(geometry.type)) throw new Error("Geometria territorial inválida.");
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    context.beginPath();
    for (const polygon of polygons) {
      for (const ring of polygon) {
        ring.forEach(([lon, lat], index) => {
          const point = project(lat, lon);
          const x = (point.x - view.left) * view.scale;
          const y = (point.y - view.top) * view.scale;
          if (index) context.lineTo(x, y);
          else context.moveTo(x, y);
        });
        context.closePath();
      }
    }
    const color = colorFor(feature);
    if (!color) throw new Error("Cor da feição territorial indisponível.");
    context.strokeStyle = color;
    context.lineWidth = 0.8;
    if (fill) {
      context.globalAlpha = 0.18;
      context.fillStyle = color;
      context.fill("evenodd");
      context.globalAlpha = 1;
    }
    context.stroke();
  }
}

async function drawStates(context, view) {
  const data = await json("data/live/limites_estados.geojson");
  drawFeatures(context, view, data, () => "#c9d4db");
}

async function drawWind(context, canvas, view, level) {
  const forecast = await fetchWindForecast(Date.now(), undefined, level);
  const frame = forecast.frames.reduce((selected, item) => item.time <= Date.now() ? item : selected, forecast.frames[0]);
  const cell = 8;
  for (let y = 0; y < canvas.height; y += cell) {
    for (let x = 0; x < canvas.width; x += cell) {
      const point = unproject(view.left + (x + cell / 2) / view.scale, view.top + (y + cell / 2) / view.scale);
      const wind = sampleWind(frame, point.lat, point.lon);
      if (!wind) continue;
      const speed = Math.hypot(wind.u, wind.v);
      context.globalAlpha = 0.55;
      context.fillStyle = speedColor(speed);
      context.fillRect(x, y, cell, cell);
      if (x % 32 === 0 && y % 32 === 0 && speed > 0) {
        context.globalAlpha = 0.95;
        const dx = 10 * wind.u / speed;
        const dy = -10 * wind.v / speed;
        context.strokeStyle = "#fff";
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(x + 4, y + 4);
        context.lineTo(x + 4 + dx, y + 4 + dy);
        context.lineTo(x + 4 + dx * 0.6 - dy * 0.3, y + 4 + dy * 0.6 + dx * 0.3);
        context.moveTo(x + 4 + dx, y + 4 + dy);
        context.lineTo(x + 4 + dx * 0.6 + dy * 0.3, y + 4 + dy * 0.6 - dx * 0.3);
        context.stroke();
      }
    }
  }
  context.globalAlpha = 1;
  await drawStates(context, view);
  const cycle = forecast.runAt == null ? "ciclo não informado" : `ciclo ${new Date(forecast.runAt).toISOString()}`;
  return `GFS/NOAA · ${cycle} · quadro ${new Date(frame.time).toISOString()}`;
}

export async function renderThumbnail(canvas, id, options) {
  const entry = byId.get(id);
  if (!entry) throw new Error("Camada não disponível para geração.");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas indisponível.");
  const view = viewport(canvas);
  context.fillStyle = "#15212b";
  context.fillRect(0, 0, canvas.width, canvas.height);
  if (entry.tileServices) {
    for (const service of entry.tileServices) {
      await drawTiles(context, canvas, view,
        `https://server.arcgisonline.com/ArcGIS/rest/services/${service.path}/MapServer/tile/{z}/{y}/{x}`);
    }
    requireRasterContent(context, canvas);
    const sources = entry.tileServices.map((service) => service.attribution.replace(/<[^>]*>/g, "").replace(/&copy;/g, "©")).join(" · ");
    return `© ${new Date().getUTCFullYear()} Esri e seus licenciadores · ${sources}`;
  }
  if (entry.daily) {
    const time = Date.parse(`${options.date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(options.date) || !Number.isFinite(time) ||
        new Date(time).toISOString().slice(0, 10) !== options.date) throw new Error("Informe a data diária NASA.");
    await drawTiles(context, canvas, view, dailyTileUrl(entry.layerId, options.date));
    requireRasterContent(context, canvas);
    return `NASA EOSDIS GIBS · ${options.date} UTC`;
  }
  if (entry.temporal) {
    const timestamp = Date.parse(`${options.goes}:00Z`);
    if (!Number.isFinite(timestamp) || timestamp % 600000 !== 0 ||
        new Date(timestamp).toISOString().slice(0, 16) !== options.goes) {
      throw new Error("Informe um quadro GOES válido, em intervalos de 10 minutos UTC.");
    }
    const time = new Date(timestamp).toISOString().replace(".000Z", "Z");
    const url = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${entry.layerId}/default/${time}/GoogleMapsCompatible_Level${entry.maxNativeZoom}/{z}/{y}/{x}.png`;
    await drawTiles(context, canvas, view, url);
    requireRasterContent(context, canvas);
    return `NASA EOSDIS GIBS / NOAA GOES-19 · ${time}`;
  }
  if (entry.wind) return drawWind(context, canvas, view, entry.wind);
  if (entry.category === "vector") {
    const data = await json(entry.path);
    let colors = null;
    if (entry.id === "ucs") {
      const metadata = await json("data/live/territorios_focos.json");
      colors = new Map(metadata.ucs.map((item) => [String(item.id), ucSpheres.find((sphere) => sphere.name === item.esfera)?.color]));
    }
    drawFeatures(context, view, data, (feature) => colors ? colors.get(String(feature.properties.area_id)) : entry.color, true);
    await drawStates(context, view);
    return "Limites territoriais disponibilizados pelo POLO.";
  }
  throw new Error("Produto não suportado.");
}

const product = document.getElementById("product");
if (product) {
  const date = document.getElementById("date");
  const goes = document.getElementById("goes");
  const canvas = document.getElementById("preview");
  const generate = document.getElementById("generate");
  const download = document.getElementById("download");
  const status = document.getElementById("status");
  const credit = document.getElementById("credit");
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  date.value = yesterday;
  goes.value = `${yesterday}T18:20`;
  for (const entry of definitions) product.add(new Option(entry.name, entry.id));
  for (const input of [product, date, goes]) input.addEventListener("change", () => { download.disabled = true; });
  generate.addEventListener("click", async () => {
    generate.disabled = true;
    download.disabled = true;
    for (const input of [product, date, goes]) input.disabled = true;
    status.textContent = "Gerando miniatura…";
    credit.textContent = "";
    try {
      credit.textContent = await renderThumbnail(canvas, product.value, { date: date.value, goes: goes.value });
      canvas.toDataURL("image/png");
      download.disabled = false;
      status.textContent = "Prévia pronta. Confira a imagem, a data e os créditos antes de baixar.";
    } catch (error) {
      console.error("Erro ao gerar miniatura:", error);
      status.textContent = `Não foi possível gerar a miniatura: ${error.message}`;
    } finally {
      generate.disabled = false;
      for (const input of [product, date, goes]) input.disabled = false;
    }
  });
  download.addEventListener("click", () => {
    const filename = `catalog-${product.value}.png`;
    canvas.toBlob((blob) => {
      if (!blob) {
        status.textContent = "Não foi possível gerar o arquivo PNG.";
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.download = filename;
      link.href = url;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }, "image/png");
  });
}
