const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
let timeZone = browserZone;
const listeners = new Set();
const formatters = new Map();

export function getTimeZone() {
  return timeZone;
}

export function setTimeZone(zone) {
  new Intl.DateTimeFormat("pt-BR", { timeZone: zone });
  if (zone === timeZone) return;
  timeZone = zone;
  for (const listener of listeners) listener();
}

export function onTimeZoneChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function formatDateTime(value, options = {
  day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "shortOffset",
}) {
  const key = JSON.stringify([timeZone, options]);
  if (!formatters.has(key)) formatters.set(key, new Intl.DateTimeFormat("pt-BR", { ...options, timeZone }));
  return formatters.get(key).format(new Date(value));
}

export function wallTimeToInstant(date, hour, zone) {
  const desired = Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00Z`);
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  let instant = desired;
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(instant)).map(({ type, value }) => [type, value]));
    const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    if (shown === desired) return instant;
    instant += desired - shown;
  }
  throw new RangeError("Horário de origem inválido ou inexistente.");
}

export function initTimeZone(select, clock) {
  const zones = typeof Intl.supportedValuesOf === "function"
    ? Intl.supportedValuesOf("timeZone")
    : ["America/Belem", "America/Manaus", "America/Rio_Branco", "America/Sao_Paulo", "Europe/Lisbon"];
  for (const zone of [...new Set([browserZone, "UTC", ...zones])]) {
    const option = document.createElement("option");
    option.value = zone;
    option.textContent = zone.replaceAll("_", " ");
    select.append(option);
  }
  select.value = timeZone;
  const updateClock = () => {
    clock.textContent = formatDateTime(Date.now(), { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  };
  select.addEventListener("change", () => setTimeZone(select.value));
  onTimeZoneChange(updateClock);
  updateClock();
  setInterval(updateClock, 1000);
}
