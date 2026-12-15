// UI 공용 도우미 (게임 로직 없음): 이스케이프·토스트·칩·링크·능력치 표시·표·패널·빈 상태·잠재력 평가 표시
import { estimate, gradeOf } from '../engines/scouting.js';
import { icon } from './icons.js';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ESC[c]);
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function toast(msg, ms = 2600) {
  const el = globalThis.document?.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('err', /오류|실패|할 수 없|없습니다/.test(msg));
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), ms);
}

export const teamChip = (t, short = true) => t ? `<span class="chip" style="--c1:${esc(t.colors[0])};--c2:${esc(t.colors[1])}">${esc(short ? t.short : t.name)}</span>` : '';
export const teamLink = (t, short = true) => t ? `<a href="#/team/${esc(t.id)}" class="plain">${teamChip(t, short)}</a>` : '';
export const playerLink = (p, extra = '') => p ? `<a href="#/player/${esc(p.id)}" class="plink">${esc(p.name)}${extra}</a>` : '-';
export const ratingCls = v => (v >= 80 ? 'r-elite' : v >= 70 ? 'r-hi' : v >= 55 ? 'r-mid' : v >= 40 ? 'r-lo' : 'r-xlo');
export const bar = (v, max = 99) => {
  const pct = Math.max(0, Math.min(100, (v / max) * 100));
  const cls = v >= 80 ? 'elite' : v >= 70 ? 'hi' : v >= 55 ? 'mid' : v >= 40 ? 'lo' : 'xlo';
  return `<span class="bar ${cls}" role="img" aria-label="${Math.round(v)}점"><i style="width:${pct}%"></i><b>${Math.round(v)}</b></span>`;
};
export const r = v => `<span class="${ratingCls(v)}">${Math.round(v)}</span>`;
export const money = man => (!Number.isFinite(man) ? "-" : man === 0 ? "0" : Math.abs(man) >= 10000 ? `${(man / 10000).toFixed(man % 10000 ? 1 : 0)}억` : `${Math.round(man).toLocaleString()}만`);

export function table(headers, rows, cls = '') {
  return `<div class="tbl-wrap"><table class="tbl ${cls}"><thead><tr>${headers.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

/**
 * 정렬 가능한 표. cols: [{ key, label, cls?, sort?: 'num'|'text', opt?(모바일에서 숨김) }]
 * rows: [{ cells: {key: html}, sort: {key: value}, me? }]
 * sort: { key, dir } 현재 정렬(화면 상태). 머리글 버튼은 data-sort 로 화면에서 처리한다.
 */
export function sortTable(cols, rows, sort = null, cls = '') {
  const th = c => {
    const aria = sort && sort.key === c.key ? ` aria-sort="${sort.dir > 0 ? 'ascending' : 'descending'}"` : '';
    const label = c.sort ? `<button class="sort" data-sort="${esc(c.key)}" aria-label="${esc(c.label.replace(/<[^>]+>/g, ''))} 기준 정렬">${c.label}</button>` : c.label;
    return `<th scope="col" class="${c.opt ? 'col-opt' : ''} ${c.cls || ''}"${aria}>${label}</th>`;
  };
  return `<div class="tbl-wrap"><table class="tbl ${cls}"><thead><tr>${cols.map(th).join('')}</tr></thead><tbody>${rows.map(r => `<tr class="${r.me ? 'me' : ''}">${cols.map(c => `<td class="${c.opt ? 'col-opt' : ''} ${c.cls || ''}">${r.cells[c.key] ?? ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
export function applySort(rows, sort) {
  if (!sort) return rows;
  return rows.slice().sort((a, b) => {
    const x = a.sort[sort.key], y = b.sort[sort.key];
    if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
    return (typeof x === 'string' ? x.localeCompare(y, 'ko') : x - y) * sort.dir;
  });
}

/** 접을 수 있는 패널. id 는 접힘 상태 저장 키 */
export function panel(id, title, body, { more = null, folded = false, cls = '' } = {}) {
  return `<section class="panel ${folded ? 'folded' : ''} ${cls}" data-panel="${esc(id)}">
    <header><h3 id="ph-${esc(id)}">${title}</h3>${more ? `<a class="more" href="${esc(more[0])}">${esc(more[1])}</a>` : ''}
      <button class="fold" data-fold="${esc(id)}" aria-expanded="${!folded}" aria-controls="pb-${esc(id)}" aria-label="${folded ? '펼치기' : '접기'}">${icon('down')}</button></header>
    <div class="pbody" id="pb-${esc(id)}">${body}</div></section>`;
}
export const empty = (title, hint = '') => `<div class="empty"><b>${esc(title)}</b>${hint}</div>`;

/** 잠재력 평가(스카우트 추정). 실제 숨겨진 값 대신 우리 구단 스카우트가 본 등급과 범위 — 우리 선수는 더 정확(3단계), 타 구단은 2단계 */
export function potEval(s, p) {
  if (!p || p.retired) return null;
  const me = s.teams.find(t => t.id === s.userTeamId);
  const own = p.teamId === s.userTeamId;
  const est = estimate(s, me, p, own ? 3 : 2);
  if (!est) return null;
  const pad = Math.max(1, Math.round(est.uncertainty));
  const lo = Math.max(est.ovr, est.potential - pad), hi = Math.min(99, est.potential + pad);
  return { grade: gradeOf(est.potential), est: est.potential, lo, hi, own };
}
export const potCell = (s, p) => {
  const e = potEval(s, p);
  if (!e) return '-';
  return `<span class="${ratingCls(e.est)}" title="스카우트 추정 ${e.lo}~${e.hi}"><span class="grade">${e.grade}</span> <small>${e.lo}~${e.hi}</small></span>`;
};
export const potSortValue = (s, p) => potEval(s, p)?.est ?? 0;
