// 앱 셸: 상단바·내비게이션·해시 라우터
import { store, onChange } from './store.js';
import { esc, teamChip } from './dom.js';
import { userTeam } from '../core/game-state.js';
import { dateLabel } from '../core/calendar.js';
import * as start from './start.js';
import * as dashboard from './dashboard.js';
import * as roster from './roster.js';
import * as match from './match.js';
import * as league from './league.js';
import * as history from './history.js';
import * as saves from './saves.js';
import * as front from './front.js';
import * as draft from './draft.js';
import * as farm from './farm.js';
import * as club from './club.js';
import * as manager from './manager.js';

const ROUTES = {
  dashboard: { label: '홈', mod: dashboard },
  roster: { label: '로스터', mod: roster },
  player: { mod: roster, view: 'player' },
  schedule: { label: '일정', mod: match, view: 'schedule' },
  game: { mod: match, view: 'game' },
  standings: { label: '순위', mod: league, view: 'standings' },
  stats: { label: '기록', mod: league, view: 'stats' },
  front: { label: '프런트', mod: front },
  club: { label: '구단 운영', mod: club },
  manager: { label: '감독·전술', mod: manager },
  draft: { label: '드래프트', mod: draft },
  dev: { label: '육성', mod: farm },
  history: { label: '역대 기록', mod: history },
  saves: { label: '저장', mod: saves }
};
const NAV = ['dashboard', 'roster', 'front', 'club', 'manager', 'draft', 'dev', 'schedule', 'standings', 'stats', 'history', 'saves'];

function parseHash() {
  const [name, ...params] = (location.hash.replace(/^#\/?/, '') || 'dashboard').split('/');
  return { name: ROUTES[name] ? name : 'dashboard', params: params.map(decodeURIComponent) };
}

export function currentDateLabel(s) {
  if (s.phase === 'regular') { const d = s.schedule[s.dayIndex]; return d ? dateLabel(d.date) : '시즌 종료'; }
  if (s.phase === 'postseason') return '포스트시즌';
  return '오프시즌';
}

function header(s) {
  const t = userTeam(s);
  const r = t.record;
  return `<header class="topbar" style="--c1:${esc(t.colors[0])};--c2:${esc(t.colors[1])}">
    <div class="tb-team">${teamChip(t)} <strong>${esc(t.name)}</strong></div>
    <div class="tb-info"><span>${s.year} 시즌</span><span>${esc(currentDateLabel(s))}</span><span class="num">${r.w}승 ${r.l}패 ${r.t}무</span></div>
  </header>`;
}

function nav(active) {
  return `<nav class="nav">${NAV.map(k => `<a href="#/${k}" class="${k === active || (active === 'player' && k === 'roster') || (active === 'game' && k === 'schedule') ? 'on' : ''}">${ROUTES[k].label}</a>`).join('')}</nav>`;
}

export function render() {
  const root = document.getElementById('app');
  const s = store.state;
  if (!s) {
    root.innerHTML = start.render();
    start.bind(root);
    return;
  }
  const { name, params } = parseHash();
  const route = ROUTES[name];
  const view = route.view || 'main';
  let body;
  try {
    body = route.mod.render(s, view, params);
  } catch (e) {
    console.error(e);
    body = `<div class="card error">화면을 그리는 중 오류가 발생했습니다: ${esc(e.message)}</div>`;
  }
  root.innerHTML = `${header(s)}${nav(name)}<main class="main">${body}</main>`;
  route.mod.bind && route.mod.bind(root, s, view, params);
  if (store.saveError) {
    const w = document.createElement('div');
    w.className = 'card error';
    w.textContent = `자동 저장 실패: ${store.saveError}`;
    root.querySelector('.main').prepend(w);
  }
}

export function startApp() {
  window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
  onChange(() => render());
  render();
}
