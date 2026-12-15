// 앱 셸: 사이드바(10개 그룹 메뉴) · 상단 바(시즌·순위·성적·자금·알림·진행) · 위치 표시 · 해시 라우터 · 모바일 하단 메뉴
import { store, onChange, onProgress, run, requestPause, nextSeason, userPlaysNext, emit } from './store.js';
import { esc, teamChip, money, toast } from './dom.js';
import { icon } from './icons.js';
import { MENU, locate } from './nav.js';
import { prefs, setPref, applyTheme, effectiveTheme } from './prefs.js';
import { buildAlerts } from './notify.js';
import { financeWarnings } from './club.js';
import { cStandings } from './cache.js';
import { userTeam, getTeam } from '../core/game-state.js';
import { dateLabel } from '../core/calendar.js';
import { nextUserGame } from '../core/season.js';
import { isDraftDue } from '../engines/draft.js';
import { fmt3 } from '../core/stats.js';
import * as start from './start.js';
import * as dashboard from './dashboard.js';
import * as home from './home.js';
import * as roster from './roster.js';
import * as players from './players.js';
import * as match from './match.js';
import * as league from './league.js';
import * as analysis from './analysis.js';
import * as teams from './teams.js';
import * as history from './history.js';
import * as saves from './saves.js';
import * as settings from './settings.js';
import * as front from './front.js';
import * as draft from './draft.js';
import * as farm from './farm.js';
import * as club from './club.js';
import * as manager from './manager.js';

export const ROUTES = {
  dashboard: { mod: dashboard },
  news: { mod: home, view: 'news' },
  alerts: { mod: home, view: 'alerts' },
  pregame: { mod: match, view: 'pregame' },
  offers: { mod: front, view: 'offers' },
  roster: { mod: roster },
  player: { mod: roster, view: 'player' },
  search: { mod: players, view: 'search' },
  compare: { mod: players, view: 'compare' },
  injuries: { mod: players, view: 'injuries' },
  depth: { mod: players, view: 'depth' },
  schedule: { mod: match, view: 'schedule' },
  results: { mod: match, view: 'results' },
  game: { mod: match, view: 'game' },
  standings: { mod: league, view: 'standings' },
  postseason: { mod: league, view: 'postseason' },
  stats: { mod: league, view: 'stats' },
  analysis: { mod: analysis },
  teams: { mod: teams, view: 'list' },
  team: { mod: teams, view: 'team' },
  front: { mod: front },
  club: { mod: club },
  manager: { mod: manager },
  draft: { mod: draft },
  dev: { mod: farm },
  history: { mod: history },
  settings: { mod: settings },
  saves: { mod: saves }
};

function parseHash() {
  const path = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [name, ...params] = path.split('/');
  return { name: ROUTES[name] ? name : 'dashboard', params: params.map(decodeURIComponent), path: ROUTES[name] ? path : 'dashboard' };
}

export function currentDateLabel(s) {
  if (s.phase === 'regular') { const d = s.schedule[s.dayIndex]; return d ? dateLabel(d.date) : '시즌 종료'; }
  if (s.phase === 'postseason') return '포스트시즌';
  return s.offseason && !s.offseason.done ? `오프시즌 ${s.market?.day ?? 0}일차` : '오프시즌';
}

// ---------------- 사이드바 ----------------
function sidebar(s, loc) {
  const t = userTeam(s);
  const openKeys = new Set([loc.group.key, ...(prefs().openGroups || [])]);
  const alertCount = store.unread;
  return `<aside class="side" id="side" aria-label="주 메뉴">
    <div class="side-head"><span class="logo">KBO GM <span>2.0</span></span></div>
    <a class="side-team" href="#/dashboard" style="--team:${esc(t.colors[0])}">${teamChip(t)} <b>${esc(t.name)}</b></a>
    <ul class="menu">${MENU.map(g => `<li class="menu-group ${openKeys.has(g.key) ? 'open' : ''} ${g.key === loc.group.key ? 'active' : ''}" data-group="${g.key}">
      <button type="button" aria-expanded="${openKeys.has(g.key)}" aria-controls="m-${g.key}">${icon(g.icon)}<span>${esc(g.label)}</span>${g.key === 'home' && alertCount ? `<span class="badge hi" aria-label="새 알림 ${alertCount}건">${alertCount}</span>` : ''}${icon('chev', 'chev')}</button>
      <ul class="menu-sub" id="m-${g.key}">${g.items.map(it => `<li><a href="#/${it.hash}" class="${loc.item === it ? 'on' : ''}" ${loc.item === it ? 'aria-current="page"' : ''}>${esc(it.label)}</a></li>`).join('')}</ul>
    </li>`).join('')}</ul>
  </aside><div class="scrim" id="scrim"></div>`;
}

// ---------------- 상단 바 ----------------
function lastResult(s, t) {
  const list = Object.values(s.results);
  for (let i = list.length - 1; i >= 0; i--) {
    const g = list[i];
    if (g.home !== t.id && g.away !== t.id) continue;
    const home = g.home === t.id;
    const my = home ? g.hs : g.as, op = home ? g.as : g.hs;
    return `<a href="#/game/${esc(g.id)}">${my > op ? '<span class="pos">승</span>' : my < op ? '<span class="neg">패</span>' : '무'} ${my}:${op} ${esc(getTeam(s, home ? g.away : g.home)?.short || '')}</a>`;
  }
  return '-';
}
function topStats(s) {
  const t = userTeam(s);
  const r = t.record;
  const me = cStandings(s).find(x => x.team.id === t.id);
  const ng = s.phase === 'regular' ? nextUserGame(s) : null;
  const opp = ng && getTeam(s, ng.home === t.id ? ng.away : ng.home);
  const cash = t.club?.cash;
  return `<div class="tb-stats">
    <div class="tb-stat"><span>${s.year} 시즌</span><b>${esc(currentDateLabel(s))}</b></div>
    <div class="tb-stat"><span>순위</span><b>${r.w + r.l + r.t ? `${me.rank}위` : '-'}</b></div>
    <div class="tb-stat"><span>성적</span><b>${r.w}승 ${r.l}패 ${r.t}무 <small class="muted">${fmt3(me.pct)}</small></b></div>
    <div class="tb-stat opt"><span>최근 경기</span><b>${lastResult(s, t)}</b></div>
    <div class="tb-stat opt"><span>다음 경기</span><b>${ng ? `<a href="#/pregame">${esc(dateLabel(ng.date).replace(/\s*\(.+\)$/, ''))} ${ng.home === t.id ? 'vs' : '@'} ${esc(opp.short)}</a>` : '-'}</b></div>
    ${cash != null ? `<div class="tb-stat opt"><span>보유 자금</span><b class="${cash < 0 ? 'neg' : ''}">${cash < 0 ? '-' : ''}${money(Math.abs(Math.round(cash)))}</b></div>` : ''}
  </div>`;
}

/** 진행 버튼(상황별). 실제 진행은 store.run */
export function advanceControls(s, { compact = false } = {}) {
  if (store.busy) {
    const p = store.progress;
    return `<div class="advbar" role="group" aria-label="진행"><span class="adv-status" id="advStatus">${esc(p?.label || '진행')} 중… <b>${p ? `${p.done}${p.total ? `/${p.total}` : ''}` : ''}</b>${p?.date ? ` · ${esc(dateLabel(p.date))}` : ''}</span>
      <button class="btn primary" data-adv="pause">${icon('pause')}일시 정지</button></div>`;
  }
  if (s.phase === 'regular' && isDraftDue(s)) {
    return `<div class="advbar"><a class="btn primary" href="#/draft/${s.draft.status === 'live' ? 'live' : 'main'}">신인 드래프트 진행</a>${compact ? '' : '<button class="btn" data-adv="autoDraft">AI에게 위임</button>'}</div>`;
  }
  if (s.phase === 'regular') {
    const mine = userPlaysNext(s);
    return `<div class="advbar" role="group" aria-label="날짜 진행">
      <button class="btn primary" data-adv="day" title="${mine ? '오늘 우리 경기를 포함해 하루 진행' : '하루 진행'}">${icon('step')}하루</button>
      <button class="btn" data-adv="nextGame">${icon('ff')}다음 경기${compact ? '' : '까지'}</button>
      <button class="btn" data-adv="auto">${icon('play')}자동</button>
      <button class="btn ghost" data-adv="menu" aria-haspopup="dialog">${compact ? icon('more') + '<span class="sr-only">진행 옵션</span>' : '더보기'}</button></div>`;
  }
  if (s.phase === 'postseason') {
    return `<div class="advbar" role="group" aria-label="포스트시즌 진행"><button class="btn primary" data-adv="day">${icon('step')}다음 경기</button><button class="btn" data-adv="auto">${icon('play')}자동</button><button class="btn ghost" data-adv="end">우승팀 결정까지</button></div>`;
  }
  if (s.offseason && !s.offseason.done) {
    return `<div class="advbar" role="group" aria-label="오프시즌 진행"><button class="btn primary" data-adv="off1">${icon('step')}오프시즌 하루</button><button class="btn" data-adv="off7">일주일</button><button class="btn" data-adv="event">다음 이벤트까지</button><button class="btn ghost" data-adv="offEnd">시장 마감까지</button></div>`;
  }
  return `<div class="advbar"><button class="btn primary" data-adv="next">${s.year + 1} 시즌 시작</button></div>`;
}

function topbar(s) {
  const unread = store.unread;
  const theme = effectiveTheme();
  return `<header class="topbar">
    <button class="icon-btn tb-menu" id="menuBtn" aria-label="메뉴 열기" aria-controls="side" aria-expanded="false">${icon('menu')}</button>
    ${topStats(s)}
    <div class="tb-actions">
      <div class="hide-m" id="advTop">${advanceControls(s)}</div>
      <a class="icon-btn" href="#/alerts" aria-label="알림${unread ? ` (새 알림 ${unread}건)` : ''}">${icon('bell')}${unread ? `<span class="badge hi">${unread > 99 ? '99+' : unread}</span>` : ''}</a>
      <button class="icon-btn" id="themeBtn" aria-label="${theme === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환'}">${icon(theme === 'dark' ? 'sun' : 'moon')}</button>
    </div>
  </header>`;
}

function pageHead(s, loc, name) {
  const crumbs = `<nav class="crumbs" aria-label="현재 위치"><a href="#/${loc.group.items[0].hash}">${esc(loc.group.label)}</a> › <span aria-current="page">${esc(loc.title)}</span></nav>`;
  const stop = store.lastStop && Date.now() - store.lastStop.at < 15000 ? `<div class="notice ${store.advanceError ? 'neg' : 'info'}" role="status"><div><b>진행이 멈췄습니다.</b> ${esc(store.lastStop.text)}</div></div>` : '';
  return `<div class="page-head"><div>${crumbs}<h1 id="pageTitle">${esc(loc.title)}</h1></div></div>${stop ? `<div class="main" style="padding-bottom:0">${stop}</div>` : ''}`;
}

function bottomNav(loc) {
  const items = [['dashboard', '홈', 'home', 'home'], ['schedule', '경기', 'ball', 'game'], ['roster', '선수단', 'users', 'squad']];
  return `<nav class="bottom-nav" aria-label="빠른 메뉴">${items.map(([h, l, ic, g]) => `<a href="#/${h}" class="${loc.group.key === g ? 'on' : ''}">${icon(ic)}${l}</a>`).join('')}
    <button type="button" data-adv="${store.busy ? 'pause' : 'menu'}" id="bnAdv">${icon(store.busy ? 'pause' : 'play')}<span class="bn-lab">${store.busy ? '일시 정지' : '진행'}</span></button>
    <button type="button" id="menuBtn2" aria-controls="side">${icon('menu')}전체 메뉴</button></nav>`;
}

/** 진행 옵션 대화상자 */
function advanceDialog(s) {
  const st = prefs().stops;
  const regular = s.phase === 'regular';
  const minD = regular ? s.schedule[s.dayIndex]?.date : '';
  const maxD = regular ? s.schedule[s.schedule.length - 1]?.date : '';
  return `<dialog class="modal" id="advDialog" aria-labelledby="advTitle">
    <header id="advTitle">날짜 진행</header>
    <div class="mbody stack">
      <div class="actions" style="display:${regular || s.phase === 'postseason' ? 'flex' : 'none'}">
        <button class="btn" data-adv="day">하루</button><button class="btn" data-adv="nextGame">다음 우리 경기까지</button>
        <button class="btn" data-adv="week">일주일</button><button class="btn" data-adv="month">30일</button>
        <button class="btn" data-adv="event">다음 주요 이벤트까지</button><button class="btn primary" data-adv="auto">자동 진행</button>
        <button class="btn ghost" data-adv="end">${regular ? '정규시즌 끝까지' : '우승팀 결정까지'}</button>
      </div>
      ${s.offseason && !s.offseason.done ? '<div class="actions"><button class="btn" data-adv="off1">오프시즌 하루</button><button class="btn" data-adv="off7">일주일</button><button class="btn" data-adv="event">다음 이벤트까지</button><button class="btn" data-adv="offEnd">시장 마감까지</button></div>' : ''}
      ${s.phase === 'offseason' && (!s.offseason || s.offseason.done) ? `<div class="actions"><button class="btn primary" data-adv="next">${s.year + 1} 시즌 시작</button></div>` : ''}
      ${regular ? `<form class="row wrap" id="dateForm"><label class="field"><span>지정 날짜까지 진행</span><input type="date" name="d" min="${esc(minD)}" max="${esc(maxD)}" value="${esc(minD)}" required></label><button class="btn" type="submit">이 날짜 전까지 진행</button></form>` : ''}
      <fieldset class="card flat"><legend class="small"><b>멈출 상황</b> (일주일·30일·날짜 지정·이벤트·자동 진행에 적용)</legend>
        <div class="grid2" style="gap:6px">${Object.entries({ userGame: '우리 구단 경기 시작 전', injury: '우리 선수 부상', fa: 'FA 소식(우리 구단)', tradeOffer: '트레이드 제안', expiring: '계약 만료·연봉 협상', draft: '신인 드래프트(항상)', owner: '구단주 지시', opportunity: '영입 시장 개장' }).map(([k, l]) => `<label class="check"><input type="checkbox" data-stop="${k}" ${st[k] ? 'checked' : ''} ${k === 'draft' ? 'disabled checked' : ''}> ${l}</label>`).join('')}</div>
        <p class="muted xs">드래프트 일자에는 항상 멈춥니다(드래프트를 마쳐야 경기를 진행할 수 있음).</p></fieldset>
    </div>
    <footer><button class="btn ghost" data-close>닫기</button></footer>
  </dialog>`;
}

// ---------------- 렌더 ----------------
let lastPath = null;
export function render() {
  const root = document.getElementById('app');
  const s = store.state;
  applyTheme();
  if (!s) {
    root.innerHTML = start.render();
    start.bind(root);
    return;
  }
  const { name, params, path } = parseHash();
  const route = ROUTES[name];
  const view = route.view || 'main';
  const loc = locate(path);
  let body;
  try {
    body = route.mod.render(s, view, params);
  } catch (e) {
    console.error(e);
    body = `<div class="notice neg" role="alert"><div><b>화면을 그리는 중 오류가 발생했습니다.</b><p>${esc(e.message)}</p><p class="small">게임 데이터는 바뀌지 않았습니다. 다른 메뉴로 이동하거나 <a href="#/saves">저장·불러오기</a>에서 최근 저장을 다시 불러오세요.</p></div></div>`;
  }
  if (name === 'alerts') store.unread = 0;
  root.innerHTML = `<div class="shell">${sidebar(s, loc)}<div class="content">${topbar(s)}${pageHead(s, loc, name)}
    <main class="main" id="main" tabindex="-1">${store.saveError ? `<div class="notice neg" role="alert"><div><b>자동 저장 실패</b> ${esc(store.saveError)} — 저장 공간을 확인하고 <a href="#/saves">저장 화면</a>에서 수동 저장하세요.</div></div>` : ''}${body}</main></div></div>
    ${bottomNav(loc)}${advanceDialog(s)}`;
  document.title = `${loc.title} · KBO GM 2.0`;
  bindShell(root, s);
  try { route.mod.bind && route.mod.bind(root, s, view, params); } catch (e) { console.error(e); toast(`화면 동작 연결 오류: ${e.message}`, 5000); }
  if (path !== lastPath) { lastPath = path; window.scrollTo(0, 0); document.body.classList.remove('menu-open'); }
}

async function doAdvance(mode, extra) {
  const s = store.state;
  if (mode === 'pause') { requestPause(); return; }
  if (mode === 'menu') { document.getElementById('advDialog')?.showModal(); return; }
  if (mode === 'next') { nextSeason(); toast(`${store.state.year} 시즌을 시작합니다.`); return; }
  if (mode === 'autoDraft') {
    const { userFinishDraftAuto } = await import('../core/youth.js');
    try { userFinishDraftAuto(s); emit(); toast('드래프트를 AI에게 맡겨 마쳤습니다.'); } catch (e) { toast(`오류: ${e.message}`, 5000); }
    return;
  }
  document.getElementById('advDialog')?.close();
  const before = s.phase;
  const r = await run(mode, extra);
  if (r.stop) toast(r.stop, 4500);
  else if (mode === 'day' && r.results?.[0]) {
    const x = r.results[0];
    const mine = x.results?.find(g => g.home === s.userTeamId || g.away === s.userTeamId);
    if (mine) toast(`경기 종료 — ${getTeam(s, mine.away).short} ${mine.as} : ${mine.hs} ${getTeam(s, mine.home).short}`);
    else if (before === 'postseason' && x.msg) toast(x.msg);
    else toast('하루를 진행했습니다.');
  } else if (r.done) toast(`${r.done}${s.phase === 'postseason' || before === 'postseason' ? '경기' : '일'} 진행했습니다.`);
}

function bindShell(root, s) {
  const body = document.body;
  const closeMenu = () => { body.classList.remove('menu-open'); root.querySelector('#menuBtn')?.setAttribute('aria-expanded', 'false'); };
  const openMenu = () => { body.classList.add('menu-open'); root.querySelector('#menuBtn')?.setAttribute('aria-expanded', 'true'); root.querySelector('#side .menu-sub a')?.focus(); };
  root.querySelector('#menuBtn')?.addEventListener('click', () => (body.classList.contains('menu-open') ? closeMenu() : openMenu()));
  root.querySelector('#menuBtn2')?.addEventListener('click', openMenu);
  root.querySelector('#scrim')?.addEventListener('click', closeMenu);
  root.querySelectorAll('#side a').forEach(a => a.addEventListener('click', closeMenu));
  root.querySelectorAll('.menu-group > button').forEach(b => b.addEventListener('click', () => {
    const li = b.parentElement;
    const open = !li.classList.contains('open');
    li.classList.toggle('open', open);
    b.setAttribute('aria-expanded', String(open));
    const set = new Set(prefs().openGroups || []);
    open ? set.add(li.dataset.group) : set.delete(li.dataset.group);
    setPref('openGroups', [...set]);
  }));
  root.querySelector('#themeBtn')?.addEventListener('click', () => { setPref('theme', effectiveTheme() === 'dark' ? 'light' : 'dark'); render(); });
  root.querySelector('#dateForm')?.addEventListener('submit', e => { e.preventDefault(); const d = new FormData(e.target).get('d'); if (d) doAdvance('date', { target: d }); });
  root.querySelectorAll('[data-stop]').forEach(c => c.addEventListener('change', () => { setPref('stops', { ...prefs().stops, [c.dataset.stop]: c.checked }); }));
  document.onkeydown = e => { if (e.key === 'Escape' && body.classList.contains('menu-open')) closeMenu(); };
}

/** 진행 중에는 화면 전체를 다시 그리지 않고 진행 표시만 바꾼다(긴 진행에서 반응 속도 유지) */
function paintProgress() {
  const s = store.state;
  if (!s) return;
  const el = document.getElementById('advTop');
  // 진행 중에는 일시 정지 버튼을 그대로 두고 상태 글자만 바꾼다(버튼을 매일 새로 만들면 누르는 도중 사라져 클릭이 빗나간다)
  const status = el?.querySelector('#advStatus');
  if (store.busy && status && store.progress) {
    const p = store.progress;
    status.innerHTML = `${esc(p.label || '진행')} 중… <b>${p.done}${p.total ? `/${p.total}` : ''}</b>${p.date ? ` · ${esc(dateLabel(p.date))}` : ''}`;
  } else if (el) el.innerHTML = advanceControls(s);
  const bn = document.getElementById('bnAdv');
  if (bn) {
    const lab = bn.querySelector('.bn-lab');
    if (store.busy && bn.dataset.adv === 'pause' && lab) lab.textContent = `일시 정지 ${store.progress?.done ?? ''}`;
    else { bn.dataset.adv = store.busy ? 'pause' : 'menu'; bn.innerHTML = `${icon(store.busy ? 'pause' : 'play')}<span class="bn-lab">${store.busy ? `일시 정지 ${store.progress?.done ?? ''}` : '진행'}</span>`; }
  }
  const tb = document.querySelector('.tb-stats');
  if (tb && store.busy) tb.outerHTML = topStats(s);
}

export function startApp() {
  applyTheme();
  try { globalThis.matchMedia?.('(prefers-color-scheme: light)').addEventListener('change', () => { if (prefs().theme === 'auto') render(); }); } catch { /* 무시 */ }
  window.addEventListener('hashchange', () => render());
  // 진행 버튼·대화상자 닫기는 #app 한 곳에서 위임 처리(다시 그려도 중복 연결되지 않음)
  document.getElementById('app').addEventListener('click', e => {
    const b = e.target.closest('[data-adv]');
    if (b && !b.disabled) { e.preventDefault(); doAdvance(b.dataset.adv); }
    if (e.target.closest('[data-close]')) e.target.closest('dialog')?.close();
  });
  onChange(() => render());
  onProgress(() => paintProgress());
  render();
}
export { buildAlerts };
