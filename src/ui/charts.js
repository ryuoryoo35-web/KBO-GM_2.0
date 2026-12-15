// SVG 그래프(외부 라이브러리 없음). 모든 그래프는 같은 값의 표를 함께 제공한다(접근성·검증).
import { esc, table } from './dom.js';

const W = 640;
const niceStep = range => { const raw = range / 4 || 1; const mag = 10 ** Math.floor(Math.log10(raw)); const n = raw / mag; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag; };

/**
 * 선 그래프
 * series: [{ name, values: number|null[] }]  (x 는 labels 와 같은 순서)
 * opts: { labels, fmt, height, ref: { value, label }, invert(작을수록 위), min, max, title }
 */
export function lineChart(series, opts = {}) {
  const { labels = [], fmt = v => String(v), height = 220, ref = null, invert = false, title = '' } = opts;
  const vals = series.flatMap(s => s.values).filter(v => v != null && Number.isFinite(v));
  if (!vals.length || labels.length < 1) return '<p class="empty"><b>그래프로 표시할 기록이 아직 없습니다.</b>시즌이 진행되면 표시됩니다.</p>';
  let lo = opts.min ?? Math.min(...vals, ref?.value ?? Infinity), hi = opts.max ?? Math.max(...vals, ref?.value ?? -Infinity);
  if (lo === hi) { lo -= 1; hi += 1; }
  const step = opts.step || niceStep(hi - lo);
  if (opts.min == null) lo = Math.floor(lo / step) * step;
  if (opts.max == null) hi = Math.ceil(hi / step) * step;
  const L = 46, R = 12, T = 12, B = 26, H = height;
  const x = i => L + (labels.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (labels.length - 1));
  const y = v => { const t = (v - lo) / (hi - lo); return invert ? T + t * (H - T - B) : H - B - t * (H - T - B); };
  const grid = [];
  for (let v = lo; v <= hi + 1e-9; v += step) grid.push(`<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmt(v))}</text>`);
  const every = Math.ceil(labels.length / 10);
  const xl = labels.map((l, i) => (i % every === 0 || (i === labels.length - 1 && i % every >= every / 2) ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(l)}</text>` : '')).join('');
  const lines = series.map((s, si) => {
    const cls = `s${(si % 4) + 1}`;
    const pts = s.values.map((v, i) => (v == null || !Number.isFinite(v) ? null : [x(i), y(v)]));
    let d = '', pen = false;
    for (const p of pts) { if (!p) { pen = false; continue; } d += `${pen ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`; pen = true; }
    const dots = pts.map((p, i) => (p ? `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3" class="${cls}"><title>${esc(s.name)} ${esc(labels[i])}: ${esc(fmt(s.values[i]))}</title></circle>` : '')).join('');
    return `<path d="${d}" class="line ${cls}"/>${dots}`;
  }).join('');
  const refLine = ref ? `<line x1="${L}" x2="${W - R}" y1="${y(ref.value)}" y2="${y(ref.value)}" class="ref"/>` : '';
  const legend = `<div class="legend">${series.map((s, i) => `<span><i class="s${(i % 4) + 1}"></i>${esc(s.name)}</span>`).join('')}${ref ? `<span><i class="ref"></i>${esc(ref.label)}</span>` : ''}</div>`;
  const data = table(['', ...labels.map(esc)], [...series.map(s => [esc(s.name), ...s.values.map(v => (v == null ? '-' : esc(fmt(v))))]), ...(ref ? [[esc(ref.label), ...labels.map(() => esc(fmt(ref.value)))]] : [])], 'compact num-tbl');
  return `<figure class="chart-fig" style="margin:0">${legend}<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title || series.map(s => s.name).join(', '))} 그래프"><g class="grid">${grid.join('')}</g>${refLine}${lines}${xl}</svg>
    <details class="chart-data"><summary>표로 보기</summary>${data}</details></figure>`;
}

/**
 * 세로 막대 그래프 (양수·음수 구분 가능)
 * items: [{ label, value }]
 */
export function barChart(items, opts = {}) {
  const { fmt = v => String(v), height = 200, signed = false, title = '' } = opts;
  if (!items.length) return '<p class="empty"><b>표시할 자료가 없습니다.</b></p>';
  const vals = items.map(i => i.value);
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  if (lo === hi) hi = 1;
  const L = 50, R = 8, T = 10, B = 26, H = height;
  const bw = (W - L - R) / items.length;
  const y = v => H - B - ((v - lo) / (hi - lo)) * (H - T - B);
  const step = niceStep(hi - lo);
  const grid = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) grid.push(`<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmt(v))}</text>`);
  const every = Math.ceil(items.length / 14);
  const bars = items.map((it, i) => {
    const y0 = y(0), y1 = y(it.value);
    const cls = signed ? (it.value >= 0 ? 'bar-pos' : 'bar-neg') : `s${((it.series ?? 0) % 4) + 1}`;
    return `<rect x="${(L + i * bw + bw * 0.15).toFixed(1)}" y="${Math.min(y0, y1).toFixed(1)}" width="${(bw * 0.7).toFixed(1)}" height="${Math.max(1, Math.abs(y1 - y0)).toFixed(1)}" class="${cls}"><title>${esc(it.label)}: ${esc(fmt(it.value))}</title></rect>${i % every === 0 ? `<text x="${(L + i * bw + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(it.label)}</text>` : ''}`;
  }).join('');
  const data = table(items.map(i => esc(i.label)), [items.map(i => esc(fmt(i.value)))], 'compact num-tbl');
  return `<figure class="chart-fig" style="margin:0"><svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)} 막대 그래프"><g class="grid">${grid.join('')}</g>${bars}</svg>
    <details class="chart-data"><summary>표로 보기</summary>${data}</details></figure>`;
}

/** 가로 막대(순위·비교). items: [{ label(html), value, note?, alt? }] */
export function hbars(items, { fmt = v => String(v), max = null } = {}) {
  if (!items.length) return '<p class="empty"><b>표시할 자료가 없습니다.</b></p>';
  const m = max ?? Math.max(...items.map(i => Math.abs(i.value)), 1e-9);
  return `<div class="hbar" role="list">${items.map(i => `<span role="listitem">${i.label}</span><span class="track" aria-hidden="true"><i class="${i.alt ? 'alt' : ''}" style="width:${Math.max(0, Math.min(100, (Math.abs(i.value) / m) * 100)).toFixed(1)}%"></i></span><b>${esc(fmt(i.value))}${i.note ? ` <small class="muted">${esc(i.note)}</small>` : ''}</b>`).join('')}</div>`;
}
