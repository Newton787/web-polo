export const FIRE_AGE_BANDS = [
  { key: "6h", maxHours: 6, label: "Menos de 6h" },
  { key: "12h", maxHours: 12, label: "6h a menos de 12h" },
  { key: "24h", maxHours: 24, label: "12h a menos de 24h" },
  { key: "3d", maxHours: 72, label: "1d a menos de 3d" },
  { key: "7d", maxHours: 168, label: "3d a menos de 7d" },
  { key: "15d", maxHours: 360, label: "7d a menos de 15d" },
  { key: "30d", maxHours: 720, label: "15d a menos de 30d" },
  { key: "90d", maxHours: 2160, label: "30d a menos de 90d" },
];

export function fireAgeBand(timestamp, endTimestamp) {
  const age = endTimestamp - timestamp;
  if (!Number.isFinite(age) || age < 0 || age >= 2160 * 60 * 60 * 1000) {
    throw new RangeError("Horário de foco fora da janela de 90 dias.");
  }
  return FIRE_AGE_BANDS.find((band) => age < band.maxHours * 60 * 60 * 1000).key;
}
