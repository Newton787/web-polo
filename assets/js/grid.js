export const HEX_SIDE_M = 2500;
const SQRT3 = Math.sqrt(3);

export const ANOMALY_LEGEND = [
  { color: "#3a83a8", label: "Abaixo de -50%" },
  { color: "#8ac0d1", label: "-50% a menos de 0%" },
  { color: "#a7b3a5", label: "Na média ou percentual indisponível" },
  { color: "#e2a04b", label: "Acima de 0% a 100%" },
  { color: "#df654d", label: "Acima de 100%" },
  { color: "#bb91d8", label: "Sem média histórica ou sem base percentual" },
];

export const DISTRIBUTION_LEGEND = [
  { color: "#e2a04b", label: "Excesso destacado" },
  { color: "#94a3b8", label: "Demais células" },
];

export function hexCenter(q, r, side = HEX_SIDE_M) {
  return [SQRT3 * side * (q + r / 2), 1.5 * side * r];
}

export function hexVertices(q, r, side = HEX_SIDE_M) {
  const [x, y] = hexCenter(q, r, side);
  return Array.from({ length: 6 }, (_, index) => {
    const angle = (30 + index * 60) * Math.PI / 180;
    return [x + side * Math.cos(angle), y + side * Math.sin(angle)];
  });
}

function roundEven(value) {
  const lower = Math.floor(value);
  const fraction = value - lower;
  if (fraction === 0.5) return lower % 2 === 0 ? lower : lower + 1;
  return Math.round(value);
}

export function hexAt(x, y, side = HEX_SIDE_M) {
  const q = (SQRT3 / 3 * x - y / 3) / side;
  const r = (2 * y / 3) / side;
  const s = -q - r;
  let rq = roundEven(q);
  let rr = roundEven(r);
  const rs = roundEven(s);
  const dq = Math.abs(rq - q);
  const dr = Math.abs(rr - r);
  const ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return [rq, rr];
}

export function anomalyColor(values) {
  const [current, mean, , percent] = values;
  if (mean === null || (mean === 0 && current > 0)) return ANOMALY_LEGEND[5].color;
  if (percent < -50) return ANOMALY_LEGEND[0].color;
  if (percent < 0) return ANOMALY_LEGEND[1].color;
  if (percent === 0 || percent === null) return ANOMALY_LEGEND[2].color;
  if (percent <= 100) return ANOMALY_LEGEND[3].color;
  return ANOMALY_LEGEND[4].color;
}
