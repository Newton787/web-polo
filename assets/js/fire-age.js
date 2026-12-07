export const FIRE_AGE_BANDS = [
  { key: "6h", maxHours: 6 },
  { key: "12h", maxHours: 12 },
  { key: "24h", maxHours: 24 },
  { key: "3d", maxHours: 72 },
  { key: "7d", maxHours: 168 },
  { key: "15d", maxHours: 360 },
  { key: "30d", maxHours: 720 },
  { key: "90d", maxHours: 2160 },
];

export function fireAgeBand(timestamp, endTimestamp) {
  const age = endTimestamp - timestamp;
  if (!Number.isFinite(age) || age < 0 || age >= 2160 * 60 * 60 * 1000) {
    throw new RangeError("Horário de foco fora da janela de 90 dias.");
  }
  return FIRE_AGE_BANDS.find((band) => age < band.maxHours * 60 * 60 * 1000).key;
}
