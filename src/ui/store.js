// UI ↔ 게임 로직 연결: 현재 게임 상태, 진행 명령(하루·다음 경기·다음 이벤트·기간·날짜·자동), 자동 저장, 세션 알림
// 진행은 기존 simDay / simPostseasonGame / advanceOffseasonDay 를 하루(한 경기)씩 호출하고, 하루가 끝날 때마다 정지 조건만 검사한다.
import { createNewGame } from '../core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../core/season.js';
import { advanceOffseasonDay, finishOffseason } from '../core/front-office.js';
import { isDraftDue } from '../engines/draft.js';
import { saveGame, loadGame } from '../storage/save.js';
import { careerTotals } from '../core/league-history.js';
import { addInto } from '../core/stats.js';
import { prefs } from './prefs.js';
import { classifyNews } from './notify.js';
import { setRevisionSource } from './cache.js';

export const store = {
  state: null,
  busy: false,
  rev: 0,
  listeners: new Set(),
  progressListeners: new Set(),
  lastSaved: null,
  notice: null,
  saveError: null,
  advanceError: null,
  progress: null,        // { mode, label, done, total, paused }
  stopRequested: false,
  lastStop: null,        // 마지막 진행이 멈춘 이유
  events: [],            // 이번 실행 중 생긴 알림(경기 시작·종료·복귀·기록 달성) — 세이브에 넣지 않음
  unread: 0
};
setRevisionSource(() => store.rev);

export function onChange(fn) { store.listeners.add(fn); return () => store.listeners.delete(fn); }
export function onProgress(fn) { store.progressListeners.add(fn); return () => store.progressListeners.delete(fn); }
export function emit() { store.rev++; for (const fn of store.listeners) fn(store.state); }
/** 게임 상태는 그대로 두고 화면만 다시 그림(검색어·필터 등 화면 상태 변경) */
export function refresh() { for (const fn of store.listeners) fn(store.state); }
function progress(p) { store.progress = p; for (const fn of store.progressListeners) fn(p); }

export function newGame(userTeamId) {
  store.state = createNewGame({ userTeamId });
  store.events = []; store.unread = 0; store.lastStop = null;
  autosave(true);
  emit();
}

export async function loadSlot(slot) {
  const res = await loadGame(slot);
  if (!res.state) throw new Error('빈 슬롯입니다.');
  store.state = res.state;
  store.events = []; store.unread = 0; store.advanceError = null; store.lastStop = null;
  emit();
  return res;
}

export function setState(s) { store.state = s; store.events = []; store.unread = 0; store.advanceError = null; autosave(true); emit(); }

let saveTimer = null;
export function autosave(immediate = false) {
  const s = store.state;
  if (!s || s.settings?.autosave === false || store.advanceError) return;
  clearTimeout(saveTimer);
  const run = async () => {
    try { await saveGame('auto', store.state); store.lastSaved = new Date(); store.saveError = null; }
    catch (e) { store.saveError = e.message; console.error(e); }
  };
  if (immediate) return run();
  saveTimer = setTimeout(run, 400);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const userIn = (s, g) => g.home === s.userTeamId || g.away === s.userTeamId;

/** 오늘(다음에 진행할 날) 우리 경기가 있는가 */
export function userPlaysNext(s) {
  if (s.phase === 'regular') return !!s.schedule[s.dayIndex]?.games.some(g => userIn(s, g));
  if (s.phase === 'postseason') { const se = s.postseason?.series[s.postseason.round]; return !!se && !s.postseason.champion && (se.high === s.userTeamId || se.low === s.userTeamId); }
  return false;
}
/** 진행할 날의 날짜 라벨 */
export function nextDateOf(s) {
  if (s.phase === 'regular') return s.schedule[s.dayIndex]?.date || null;
  return null;
}

function pushEvent(type, level, text, link = null, date = null) {
  const s = store.state;
  const d = date || (s.phase === 'regular' ? s.schedule[Math.max(0, s.dayIndex - 1)]?.date : s.phase === 'postseason' ? '포스트시즌' : `${s.year} 오프시즌`);
  const ok = prefs().alerts[type] !== false;
  store.events.unshift({ type, level, text, link, date: d, at: Date.now() });
  if (store.events.length > 150) store.events.length = 150;
  if (ok && level !== 'lo') store.unread++;
}

// ---- 기록 달성 감지(우리 구단, 통산 = 지난 시즌까지 + 올 시즌) ----
const MILESTONES = [['bat', 'hr', '홈런', [100, 150, 200, 250, 300, 350, 400, 450, 500]], ['bat', 'h', '안타', [500, 1000, 1500, 2000, 2500, 3000]], ['bat', 'rbi', '타점', [500, 1000, 1500]],
  ['bat', 'sb', '도루', [100, 200, 300, 400]], ['pit', 'w', '승', [50, 100, 150, 200]], ['pit', 'sv', '세이브', [100, 200, 300, 400]], ['pit', 'hld', '홀드', [100, 150, 200]], ['pit', 'so', '탈삼진', [500, 1000, 1500, 2000, 2500]]];
function milestoneTotals(s) {
  const t = s.teams.find(x => x.id === s.userTeamId);
  const out = {};
  for (const id of t.roster) {
    const p = s.players[id];
    const c = careerTotals(p);
    const cur = s.seasonStats?.[id];
    if (cur && !(p.career || []).some(x => x.year === s.year)) { if (cur.bat) addInto(c.bat, cur.bat); if (cur.pit) addInto(c.pit, cur.pit); }
    out[id] = c;
  }
  return out;
}

/** 하루 진행 전 상태 사진(정지 조건·알림 비교용, 작은 값만) */
function snapshot(s) {
  const t = s.teams.find(x => x.id === s.userTeamId);
  return {
    newsHead: s.news[0] || null,
    injured: new Set(t.roster.filter(id => s.players[id]?.injury).map(id => id)),
    proposals: (s.market?.proposals || []).filter(x => x.status === 'open').length,
    renewals: (s.market?.renewals || []).filter(id => s.market.negotiations?.[id]?.status === 'open').length,
    phase: s.phase,
    marketOpen: !!s.market?.open
  };
}
function newsSince(s, head) {
  const out = [];
  for (const n of s.news) { if (n === head) break; out.push(n); }
  return out;
}

/** 하루가 끝난 뒤: 새 사건 → 세션 알림 · 정지 사유 */
function afterDay(s, before, ms, res) {
  const stops = [];
  const st = prefs().stops;
  const t = s.teams.find(x => x.id === s.userTeamId);
  // 우리 경기 결과
  for (const r of res?.results || (res?.box ? [{ id: res.box.id, home: res.box.home.teamId, away: res.box.away.teamId, hs: res.box.home.runs, as: res.box.away.runs }] : [])) {
    if (!r || !userIn(s, r)) continue;
    const home = r.home === s.userTeamId;
    const my = home ? r.hs : r.as, op = home ? r.as : r.hs;
    const opp = s.teams.find(x => x.id === (home ? r.away : r.home));
    pushEvent('gameEnd', 'mid', `경기 종료: ${my > op ? '승리' : my < op ? '패배' : '무승부'} ${my}:${op} ${home ? 'vs' : '@'} ${opp?.short || ''}`, r.id ? `#/game/${r.id}` : null);
  }
  // 뉴스 분류
  for (const n of newsSince(s, before.newsHead).reverse()) {
    const c = classifyNews(n, s.userTeamId);
    if (c.mine && c.type === 'injury' && st.injury) stops.push(`부상: ${n.text}`);
    if (c.mine && c.type === 'owner' && st.owner) stops.push(`구단주: ${n.text}`);
    if (c.mine && c.type === 'fa' && st.fa) stops.push(n.text);
    if (c.type === 'tradeOffer' && c.mine && /제안/.test(n.text) && st.tradeOffer) stops.push(n.text);
    if (st.opportunity && /오프시즌 개장|외국인 후보/.test(n.text)) stops.push(n.text);
  }
  // 복귀
  for (const id of before.injured) {
    const p = s.players[id];
    if (p && !p.injury && t.roster.includes(id)) pushEvent('recovery', 'mid', `${p.name} 부상 복귀`, `#/player/${id}`);
  }
  // 트레이드 제안·연봉 협상
  const props = (s.market?.proposals || []).filter(x => x.status === 'open').length;
  if (props > before.proposals && st.tradeOffer && !stops.some(x => /제안/.test(x))) stops.push(`트레이드 제안 ${props - before.proposals}건 도착`);
  const ren = (s.market?.renewals || []).filter(id => s.market.negotiations?.[id]?.status === 'open').length;
  if (ren > before.renewals && st.expiring) stops.push(`연봉 협상 대기 ${ren}명`);
  // 드래프트
  if (s.phase === 'regular' && isDraftDue(s)) stops.push('신인 드래프트 일자');
  // 기록 달성
  if (ms) {
    const now = milestoneTotals(s);
    for (const [id, c] of Object.entries(now)) {
      const b = ms[id];
      if (!b) continue;
      for (const [side, k, label, marks] of MILESTONES) {
        for (const m of marks) if ((b[side][k] || 0) < m && (c[side][k] || 0) >= m) pushEvent('milestone', 'mid', `${s.players[id].name} 통산 ${m}${label} 달성`, `#/player/${id}`);
      }
    }
  }
  return stops;
}

/**
 * 진행
 * mode: day | nextGame | week | month | date | event | auto | end | off1 | off7 | offEnd
 * - 정지 조건(설정)은 week·month·date·event·auto 에 적용. day·nextGame·end 는 드래프트에서만 멈춘다.
 * - 오류가 나면 즉시 멈추고 자동 저장하지 않는다(마지막 자동 저장은 진행 전 상태). 사용자는 다시 불러오기로 되돌릴 수 있다.
 */
export async function run(mode, { target = null } = {}) {
  const s = store.state;
  if (!s || store.busy) return { done: 0, stop: store.busy ? '이미 진행 중입니다.' : null };
  store.busy = true; store.stopRequested = false; store.lastStop = null; store.advanceError = null;
  const useStops = ['week', 'month', 'date', 'event', 'auto'].includes(mode);
  const limit = { day: 1, week: 7, month: 30, off1: 1, off7: 7 }[mode] ?? Infinity;
  const label = { day: '하루', nextGame: '다음 우리 경기까지', week: '일주일', month: '30일', date: '지정 날짜까지', event: '다음 주요 이벤트까지', auto: '자동 진행', end: '끝까지', off1: '오프시즌 하루', off7: '오프시즌 일주일', offEnd: '시장 마감까지' }[mode] || mode;
  const out = [];
  let done = 0, stop = null, sawUserGame = false;
  const total = Number.isFinite(limit) ? limit : (s.phase === 'regular' ? s.schedule.length - s.dayIndex : null);
  progress({ mode, label, done: 0, total, paused: false });
  try {
    if (mode === 'offEnd' && s.phase === 'offseason') { finishOffseason(s); done = 1; }
    while (done < limit) {
      if (store.stopRequested) { stop = '일시 정지했습니다.'; break; }
      if (s.phase === 'regular' && isDraftDue(s)) { stop = '신인 드래프트 일자입니다. 드래프트를 진행하세요.'; store.notice = 'draft'; break; }
      if (s.phase === 'offseason') {
        if (!['off1', 'off7', 'event', 'auto', 'offEnd'].includes(mode) || !s.offseason || s.offseason.done) break;
      } else if (s.phase !== 'regular' && s.phase !== 'postseason') break;
      if (s.phase === 'regular' && !s.schedule[s.dayIndex]) break;
      if (mode === 'date' && s.phase === 'regular' && target && s.schedule[s.dayIndex].date >= target) { stop = `${target} 도착`; break; }
      if (mode === 'nextGame' && sawUserGame) break;
      const mine = userPlaysNext(s);
      if (useStops && prefs().stops.userGame && mine && done > 0) { stop = '오늘 우리 구단 경기가 있습니다.'; break; }
      if (mine) { sawUserGame = true; pushEvent('gameStart', 'lo', '우리 경기 시작'); }
      const before = snapshot(s);
      const ms = mine ? milestoneTotals(s) : null;
      let r = null;
      if (s.phase === 'regular') r = simDay(s);
      else if (s.phase === 'postseason') r = simPostseasonGame(s);
      else advanceOffseasonDay(s);
      if (r) out.push(r);
      done++;
      const stops = afterDay(s, before, ms, r);
      if (useStops && stops.length) { stop = stops[0] + (stops.length > 1 ? ` 외 ${stops.length - 1}건` : ''); break; }
      if (before.phase !== s.phase && mode !== 'end') { stop = s.phase === 'postseason' ? '정규시즌이 끝났습니다. 포스트시즌이 시작됩니다.' : s.phase === 'offseason' ? '시즌이 끝났습니다.' : null; break; }
      progress({ mode, label, done, total, paused: false, date: s.phase === 'regular' ? s.schedule[s.dayIndex]?.date : null });
      if (mode === 'auto') { await sleep(prefs().autoDelay); if (done % 7 === 0) autosave(); }
      else if (done % 5 === 0) await sleep(0);
    }
  } catch (e) {
    console.error(e);
    store.advanceError = `진행 중 오류가 발생해 멈췄습니다: ${e.message}. 이 상태는 자동 저장하지 않았습니다. 설정 › 저장·불러오기에서 자동 저장(진행 전 상태)을 다시 불러오세요.`;
    stop = store.advanceError;
  } finally {
    store.busy = false;
    store.stopRequested = false;
    progress(null);
  }
  store.lastStop = stop ? { text: stop, at: Date.now(), mode } : null;
  autosave();
  emit();
  return { done, stop, results: out };
}
export function requestPause() { if (store.busy) store.stopRequested = true; }

// ---- 이전 화면 코드와의 호환(기존 이름 유지) ----
export async function advance(n = 1) {
  const r = await run(n === 1 ? 'day' : n === 7 ? 'week' : n === 30 ? 'month' : 'end');
  return r.results || [];
}
export async function advanceToEnd() { const r = await run('end'); return r.results || []; }

export function nextSeason() {
  startNextSeason(store.state);
  autosave(true);
  emit();
}

/** 화면 명령 실행: 상태 변경 → 자동 저장 → 화면 갱신. 오류는 호출한 화면에서 표시 */
export function act(fn) {
  const r = fn(store.state);
  autosave();
  emit();
  return r;
}

/** 오프시즌 시장 n일 진행 (끝까지 진행하면 시장 마감) */
export function advanceOffseason(n = 1) {
  const s = store.state;
  if (!s || s.phase !== 'offseason' || store.busy) return;
  if (n === Infinity) finishOffseason(s);
  else for (let i = 0; i < n && s.offseason && !s.offseason.done; i++) advanceOffseasonDay(s);
  autosave();
  emit();
}
