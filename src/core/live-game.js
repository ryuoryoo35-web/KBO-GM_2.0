// v0.6 경기 중 작전 지휘(사용자 구단 경기)
// 방식: 오늘 경기의 경기 전 계획(선발·라인업·불펜)과 난수 시드를 고정해 두고, 사용자가 지시할 때마다 경기를 처음부터 다시 계산한다.
// 같은 시드·같은 지시면 같은 결과이므로(결정적) 이전 장면은 그대로 재현되고, 새 지시는 그 시점부터만 영향을 준다.
// 결정 지점 = 사용자 구단의 매 타석 직전(공격·수비 모두). 지시가 없고 멈출 조건이 아니면 감독 AI가 판단한다.
import { createRng } from './rng.js';
import { simulateGame, makeWeather } from '../engines/match.js';
import { gamePlan, pickStarter } from '../engines/ai.js';
import { getStadium } from '../data/stadiums.js';
import { monthOf } from './calendar.js';
import { h01 } from '../engines/tactics.js';
import { gameImportance } from './season.js';

const findTeam = (state, id) => state.teams.find(t => t.id === id);

/** 오늘 사용자 구단 경기(정규시즌·포스트시즌) */
export function userGameToday(state) {
  const me = state.userTeamId;
  if (state.phase === 'regular') {
    const day = state.schedule[state.dayIndex];
    const g = day?.games.find(x => !x.played && (x.home === me || x.away === me));
    return g ? { game: g, date: day.date, maxInnings: 11 } : null;
  }
  if (state.phase === 'postseason') {
    const ps = state.postseason;
    if (!ps || ps.champion) return null;
    const s = ps.series[ps.round];
    if (s.high !== me && s.low !== me) return null;
    const n = s.games.length;
    const highHome = s.need === 4 ? [0, 1, 5, 6].includes(n) : s.need === 3 ? [0, 1, 4].includes(n) : true;
    const game = { id: `${state.year}-PS${ps.round}-${n}`, home: highHome ? s.high : s.low, away: highHome ? s.low : s.high };
    return { game, date: state.schedule[state.schedule.length - 1].date, maxInnings: 15, postseason: true };
  }
  return null;
}

const planOut = p => ({ lineup: p.lineup, bench: p.bench, sp: p.sp, bullpen: p.bullpen, closer: p.closer, setup: p.setup, long: p.long, lefty: p.lefty, tactics: p.tactics, mgr: p.mgr });
const planIn = (state, teamId, p) => ({ ...p, team: findTeam(state, teamId), lineup: p.lineup.map(l => ({ ...l })), bench: p.bench.slice(), bullpen: p.bullpen.slice() });

/** 지휘 시작: 선발·라인업을 확정(로테이션 진행)하고 시드 고정 */
export function liveStart(state, { mode = 'key', importance = null } = {}) {
  if (state.live && !state.live.box) return state.live;
  const g = userGameToday(state);
  if (!g) throw new Error('오늘은 지휘할 우리 구단 경기가 없습니다.');
  const { game } = g;
  const home = findTeam(state, game.home), away = findTeam(state, game.away);
  const dayNo = state.dayNo || 0;
  const spH = pickStarter(home, state.players, dayNo), spA = pickStarter(away, state.players, dayNo);
  const imp = importance ?? (g.postseason ? 1 : gameImportance(state, game));
  const planH = gamePlan(home, state.players, spH, state.players[spA]?.throws, dayNo, { state, importance: imp });
  const planA = gamePlan(away, state.players, spA, state.players[spH]?.throws, dayNo, { state, importance: imp });
  state.live = {
    gameId: game.id, date: g.date, maxInnings: g.maxInnings, postseason: !!g.postseason, importance: imp,
    side: game.home === state.userTeamId ? 'home' : 'away', home: game.home, away: game.away,
    seed: Math.floor(h01(state.seed, state.rngState, game.id) * 4294967295) >>> 0,
    plans: { home: planOut(planH), away: planOut(planA) }, orders: {}, after: 0, mode, pending: null, box: null
  };
  return liveRun(state);
}

/** 현재 지시로 경기 계산: 멈추면 상황, 끝나면 박스스코어 */
export function liveRun(state) {
  const L = state.live;
  if (!L) throw new Error('지휘 중인 경기가 없습니다.');
  if (L.box) return { done: true, box: L.box };
  const rng = createRng(L.seed);
  const home = findTeam(state, L.home);
  const stadium = getStadium(home.stadium);
  const weather = makeWeather(rng, stadium, monthOf(L.date));
  try {
    const box = simulateGame({
      home: planIn(state, L.home, L.plans.home), away: planIn(state, L.away, L.plans.away), players: state.players, rng, stadium, weather,
      maxInnings: L.maxInnings, log: true, trace: true, importance: L.importance,
      control: { side: L.side, orders: L.orders, after: L.after, mode: L.mode }
    });
    box.id = L.gameId; box.date = L.date; box.stadium = stadium.name; box.commanded = Object.keys(L.orders).length;
    L.box = box; L.pending = null; L.situation = null;
    return { done: true, box };
  } catch (e) {
    if (!e || !e.pause) throw e;
    L.pending = e.seq; L.situation = e.situation;
    return { done: false, situation: e.situation, seq: e.seq };
  }
}

/** 지시 입력(현재 결정 지점). order: { auto } | 공격 { play, ph, pr:[{base,id}], run } | 수비 { pitcher, ibb, align, defsub:[{pos,id}], swap:[[a,b]] } */
export function liveOrder(state, order, { mode = null } = {}) {
  const L = state.live;
  if (!L || L.box) throw new Error('지휘 중인 경기가 없습니다.');
  if (!L.pending) liveRun(state);
  if (!L.pending) return { done: true, box: L.box };
  L.orders[L.pending] = sanitize(order);
  L.after = L.pending;
  if (mode) L.mode = mode;
  return liveRun(state);
}
/** 남은 경기를 감독 AI에게(mode: 'key' = 위기 상황에서만 다시 멈춤, 'none' = 끝까지) */
export function liveAuto(state, mode = 'none') {
  return liveOrder(state, { auto: true }, { mode });
}
export function liveCancel(state) {
  if (state.live && !state.live.box && Object.keys(state.live.orders).length) throw new Error('이미 지시를 내린 경기는 취소할 수 없습니다. 남은 경기를 AI에게 맡기세요.');
  state.live = null;
}
function sanitize(o) {
  const out = {};
  if (o.auto) return { auto: true };
  for (const k of ['play', 'ph', 'pitcher', 'run']) if (o[k]) out[k] = String(o[k]);
  if (o.ibb) out.ibb = true;
  if (Array.isArray(o.pr)) out.pr = o.pr.filter(x => x && x.id && x.base).map(x => ({ base: Number(x.base), id: String(x.id) }));
  if (o.align) out.align = Object.fromEntries(Object.entries(o.align).filter(([k, v]) => ['infield', 'outfield', 'shift'].includes(k) && v != null && v !== ''));
  if (out.align && 'shift' in out.align) out.align.shift = out.align.shift === true || out.align.shift === 'true';
  if (Array.isArray(o.defsub)) out.defsub = o.defsub.filter(x => x && x.id && x.pos);
  if (Array.isArray(o.swap)) out.swap = o.swap.filter(x => Array.isArray(x) && x.length === 2);
  if (!Object.keys(out).length) out.play = 'swing';
  return out;
}
/** simDay/simPostseasonGame 이 쓰는 완료된 경기(없으면 null) */
export function takeLiveBox(state, gameId) {
  const L = state.live;
  if (!L || L.gameId !== gameId) return null;
  if (!L.box) { L.mode = 'none'; L.after = Math.max(L.after, L.pending || 0); liveRun(state); }
  const box = L.box;
  state.live = null;
  return box;
}
