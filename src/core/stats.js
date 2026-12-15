// 야구 기록 계산 (공식 기록 규칙 기준)
export const avg = s => (s.ab > 0 ? s.h / s.ab : 0);
export const obp = s => {
  const d = s.ab + s.bb + s.hbp + s.sf;
  return d > 0 ? (s.h + s.bb + s.hbp) / d : 0;
};
export const totalBases = s => (s.h - s.d2 - s.d3 - s.hr) + 2 * s.d2 + 3 * s.d3 + 4 * s.hr;
export const slg = s => (s.ab > 0 ? totalBases(s) / s.ab : 0);
export const ops = s => obp(s) + slg(s);
/** 타석 = 타수 + 볼넷 + 몸에맞는공 + 희생플라이 + 희생번트 (타격방해 미구현) */
export const paFromParts = s => s.ab + s.bb + s.hbp + s.sf + s.sh;

export const era = s => (s.outs > 0 ? (s.er * 27) / s.outs : s.er > 0 ? Infinity : 0);
export const whip = s => (s.outs > 0 ? ((s.bb + s.h) * 3) / s.outs : 0);
export const k9 = s => (s.outs > 0 ? (s.so * 27) / s.outs : 0);
export const bb9 = s => (s.outs > 0 ? (s.bb * 27) / s.outs : 0);
/** 이닝 표기: 아웃 수 → "6.2" (6과 2/3이닝) */
export const ipString = outs => `${Math.floor(outs / 3)}${outs % 3 ? '.' + (outs % 3) : ''}`;
export const winPct = (w, l) => (w + l > 0 ? w / (w + l) : 0);

export const fmt3 = v => (Number.isFinite(v) ? v.toFixed(3).replace(/^0/, '') : '-');
export const fmt2 = v => (Number.isFinite(v) ? v.toFixed(2) : '-');

export function addInto(target, src) {
  for (const k of Object.keys(src)) target[k] = (target[k] || 0) + (src[k] || 0);
  return target;
}
