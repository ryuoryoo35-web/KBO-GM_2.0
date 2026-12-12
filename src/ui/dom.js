// UI 공용 도우미 (로직 없음)
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ESC[c]);
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function toast(msg, ms = 2600) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), ms);
}

export const teamChip = (t, short = true) => t ? `<span class="chip" style="--c1:${esc(t.colors[0])};--c2:${esc(t.colors[1])}">${esc(short ? t.short : t.name)}</span>` : '';
export const playerLink = (p, extra = '') => p ? `<a href="#/player/${esc(p.id)}" class="plink">${esc(p.name)}${extra}</a>` : '-';
export const bar = (v, max = 99) => {
  const pct = Math.max(0, Math.min(100, (v / max) * 100));
  const cls = v >= 70 ? 'hi' : v >= 55 ? 'mid' : v >= 40 ? 'lo' : 'xlo';
  return `<span class="bar ${cls}"><i style="width:${pct}%"></i><b>${Math.round(v)}</b></span>`;
};
export const ratingCls = v => (v >= 70 ? 'r-hi' : v >= 55 ? 'r-mid' : v >= 40 ? 'r-lo' : 'r-xlo');
export const r = v => `<span class="${ratingCls(v)}">${Math.round(v)}</span>`;
export const money = man => (man >= 10000 ? `${(man / 10000).toFixed(man % 10000 ? 1 : 0)}억` : `${man.toLocaleString()}만`);

export function table(headers, rows, cls = '') {
  return `<div class="tbl-wrap"><table class="tbl ${cls}"><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
