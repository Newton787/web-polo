export const HEX_SIDE_M = 2500;
const SQRT3 = Math.sqrt(3);

export function hexCenter(q, r) {
  return [SQRT3 * HEX_SIDE_M * (q + r / 2), 1.5 * HEX_SIDE_M * r];
}

export function hexVertices(q, r) {
  const [x, y] = hexCenter(q, r);
  return Array.from({ length: 6 }, (_, index) => {
    const angle = (30 + index * 60) * Math.PI / 180;
    return [x + HEX_SIDE_M * Math.cos(angle), y + HEX_SIDE_M * Math.sin(angle)];
  });
}

function roundEven(value) {
  const lower = Math.floor(value);
  const fraction = value - lower;
  if (fraction === 0.5) return lower % 2 === 0 ? lower : lower + 1;
  return Math.round(value);
}

export function hexAt(x, y) {
  const q = (SQRT3 / 3 * x - y / 3) / HEX_SIDE_M;
  const r = (2 * y / 3) / HEX_SIDE_M;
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
  if (mean === null) return "#bb91d8";
  if (mean === 0 && current > 0) return "#bb91d8";
  if (percent < -50) return "#3a83a8";
  if (percent < 0) return "#8ac0d1";
  if (percent === 0 || percent === null) return "#a7b3a5";
  if (percent <= 100) return "#e2a04b";
  return "#df654d";
}
