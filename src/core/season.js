// 시즌 진행: 일정 생성, 하루 경기 진행, 기록 누적, 순위, 포스트시즌, 시상, 다음 시즌 전환
import { createRng, clamp } from './rng.js';
import { assignDates, monthOf } from './calendar.js';
import { simulateGame, makeWeather } from '../engines/match.js';
import { gamePlan, pickStarter, autoAssignSquads, buildDepth } from '../engines/ai.js';
import { emptyBatStats, emptyPitStats, generatePlayer, calcOvr } from '../engines/player.js';
import { rollInjury, healDay, applyInjury, daysLeft } from '../engines/injury.js';
import { developPlayer, shouldRetire } from '../engines/development.js';
import { getStadium } from '../data/stadiums.js';
import { frontDaily, closeSeasonFront, openOffseason, finishOffseason, ensureContracts, refreshInSeasonForeignPool } from './front-office.js';
import { seasonSplits } from '../engines/trade.js';
import { adaptationPenalty } from '../engines/foreign.js';
import { syncLegacySalary } from '../engines/contracts.js';
import { addInto, avg, obp, slg, ops, era, whip, winPct } from './stats.js';
import { youthBeforeDay, youthDaily, youthOffseason, youthSeasonStart } from './youth.js';
import { farmShare } from '../engines/farm.js';
import { clubDay, clubPostseasonGame, closeClubSeason, openClubYear, clubSeasonStart, injuryMult, healMult } from './club.js';
import { devContext, snapshot, recordGrowth } from '../engines/training.js';
import { ruleValue, DEFAULT_RULES } from '../data/league-rules.js';
import { staffWeekly, staffSeasonEnd, staffOffseason, staffSeasonStart } from './coaching.js';
import { recordPlayingTime, clubhouseDaily } from './clubhouse.js';
import { aiTacticsReview, accumulateTactics } from './manager-ai.js';
import { takeLiveBox } from './live-game.js';
import { enrichSeason, historyOffseason, ensureHistory } from './league-history.js';

export const SEASON_GAMES = 144;
export const FARM_GROWTH_WEIGHT = 0.25;
const findTeam = (state, id) => state.teams.find(t => t.id === id);

// ---------------- 일정 ----------------
/** 라운드로빈(원형 방식) 한 사이클: 9라운드 × 5경기 */
function roundRobin(ids) {
  const n = ids.length, arr = ids.slice(), rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs = [];
    for (let i = 0; i < n / 2; i++) {
      const a = arr[i], b = arr[n - 1 - i];
      pairs.push(r % 2 === 0 ? [a, b] : [b, a]);
    }
    rounds.push(pairs);
    arr.splice(1, 0, arr.pop());
  }
  return rounds;
}

/**
 * 144경기 일정: 팀 간 16경기(홈 8 · 원정 8).
 * 3연전 사이클 4번(12경기) + 2연전 사이클 2번(4경기). 사이클마다 홈·원정을 바꾼다.
 */
export function buildSchedule(teamIds, year, rng) {
  const base = roundRobin(teamIds);
  const days = [];
  const cycles = [3, 3, 3, 3, 2, 2];
  cycles.forEach((len, c) => {
    const order = base.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    for (const ri of order) {
      const pairs = base[ri].map(([h, a]) => (c % 2 === 0 ? [h, a] : [a, h]));
      for (let g = 0; g < len; g++) days.push(pairs);
    }
  });
  const dates = assignDates(year, days.length);
  return days.map((pairs, d) => ({
    day: d, date: dates[d],
    games: pairs.map(([home, away], i) => ({ id: `${year}-${String(d).padStart(3, '0')}-${i}`, home, away, played: false }))
  }));
}

// ---------------- 기록 ----------------
function statLine(state, pid, teamId) {
  let s = state.seasonStats[pid];
  if (!s) s = state.seasonStats[pid] = { teamId, bat: emptyBatStats(), pit: emptyPitStats() };
  s.teamId = teamId;
  return s;
}

/** 박스스코어 → 시즌 기록 누적 (경기 기록과 시즌 기록이 항상 일치하도록 이 함수 하나로만 누적) */
export function applyBoxToStats(state, box, statsTarget = state.seasonStats) {
  for (const side of [box.home, box.away]) {
    for (const b of side.batters) {
      const s = statsTarget === state.seasonStats ? statLine(state, b.id, side.teamId) : (statsTarget[b.id] ||= { teamId: side.teamId, bat: emptyBatStats(), pit: emptyPitStats() });
      const { id, pos, order, ...nums } = b;
      addInto(s.bat, nums);
      s.bat.g += 1;
      s.posG ||= {};
      s.posG[pos] = (s.posG[pos] || 0) + 1;
    }
    for (const p of side.pitchers) {
      const s = statsTarget === state.seasonStats ? statLine(state, p.id, side.teamId) : (statsTarget[p.id] ||= { teamId: side.teamId, bat: emptyBatStats(), pit: emptyPitStats() });
      const { id, ent, ...nums } = p;
      addInto(s.pit, nums);
      s.pit.g += 1;
      if (p.gs && side.pitchers.length === 1) { s.pit.cg += 1; if (p.r === 0) s.pit.sho += 1; }
    }
  }
}

function applyTeamResult(team, side, oppRuns) {
  const r = team.record;
  const rs = side.runs, ra = oppRuns;
  r.rs += rs; r.ra += ra;
  r.h = (r.h || 0) + side.hits; r.e = (r.e || 0) + side.errors; r.lob = (r.lob || 0) + side.lob;
  const res = rs > ra ? 'W' : rs < ra ? 'L' : 'T';
  if (res === 'W') { r.w += 1; r.streak = r.streak > 0 ? r.streak + 1 : 1; }
  else if (res === 'L') { r.l += 1; r.streak = r.streak < 0 ? r.streak - 1 : -1; }
  else r.t += 1;
  r.last10 = [res, ...r.last10].slice(0, 10);
}

/** 경기 후: 투수 등판 이력·피로, 야수 피로, 부상 판정 */
function postGame(state, box, rng, date) {
  const dayNo = state.dayNo || 0;
  for (const side of [box.home, box.away]) {
    const team = findTeam(state, side.teamId);
    let rosterChanged = false;
    const facility = injuryMult(team, state); // v0.5: 웨이트·의료 시설, 트레이너 팀장
    const hurt = (p, ctx) => {
      const inj = rollInjury(rng, p, { ...ctx, dayNo, facility });
      if (!inj) return;
      applyInjury(p, inj, { year: state.year, dayNo, date });
      rosterChanged = true;
      news(state, date, `[${team.short}] ${p.name}, ${inj.name}으로 약 ${inj.days}일 결장 예상`, team.id);
    };
    for (const pl of side.pitchers) {
      const p = state.players[pl.id];
      p.usage = [...(p.usage || []), { d: dayNo, n: pl.pitches, gs: !!pl.gs }].slice(-10);
      p.fatigue = Math.min(100, (p.fatigue || 0) + (pl.gs ? pl.pitches * 0.6 : 8 + pl.pitches * 0.5));
      hurt(p, { workload: pl.gs ? 2.5 : 1, pitches: pl.pitches });
    }
    for (const b of side.batters) {
      const p = state.players[b.id];
      // v0.6 최근 성적(감독 라인업 판단): 경기 가중 출루·장타 지표의 지수 평균
      if (b.pa > 0) { const v = (0.7 * (b.bb + b.hbp) + 0.9 * (b.h - b.d2 - b.d3 - b.hr) + 1.25 * b.d2 + 1.6 * b.d3 + 2 * b.hr) / b.pa - 0.32; p.form = Math.round(clamp((p.form || 0) * 0.88 + v * 0.12, -0.2, 0.2) * 1000) / 1000; }
      p.recentGames = [...(p.recentGames || []), dayNo].slice(-7);
      p.fatigue = Math.min(100, (p.fatigue || 0) + (b.pos === 'C' ? 13 : b.pos === 'DH' ? 3 : 6));
      hurt(p, { workload: b.pos === 'C' ? 1.2 : 1, gamesLast7: p.recentGames.filter(d => dayNo - d < 7).length });
    }
    if (rosterChanged) autoAssignSquads(team, state.players);
  }
}

/** 하루 경과: 피로 회복, 컨디션 변화, 재활 진행 */
export function dailyRecovery(state, rng) {
  const healed = [];
  const dayNo = state.dayNo || 0;
  const heal = Object.fromEntries(state.teams.map(t => [t.id, healMult(t, state)])); // v0.5: 의료 시설·트레이너
  for (const p of Object.values(state.players)) {
    if (p.retired) continue;
    const rec = ((p.recovery ?? 55) - 55) * 0.05;
    if (p.isPitcher && p.fatigue) p.fatigue = Math.max(0, p.fatigue - (p.pos === 'SP' ? 9 + (p.pitch.stamina - 50) * 0.04 : 11) - rec);
    else if (p.fatigue) p.fatigue = Math.max(0, p.fatigue - 7 - rec);
    // 외국인 선수 첫 시즌 적응: 컨디션 회귀 목표치가 적응력에 따라 낮아졌다가 시즌 중 회복된다
    const target = p.adapt ? 100 - adaptationPenalty(state, p) : 100;
    if (rng) p.condition = Math.round(clamp((p.condition ?? 100) + rng.normal(0, 2.5) + (target - (p.condition ?? 100)) * 0.2, 80, 112));
    if (p.injury) p.seasonInjDays = (p.seasonInjDays || 0) + 1;
    if (healDay(p, dayNo, heal[p.teamId] ?? 1)) healed.push(p);
  }
  const teams = new Set(healed.map(p => p.teamId));
  for (const id of teams) { const t = findTeam(state, id); if (t) autoAssignSquads(t, state.players); }
  state.dayNo = dayNo + 1;
}

/** 경기 중요도 0~1: 포스트시즌 1, 시즌 막판 5위 경쟁 0.5 */
export function gameImportance(state, game) {
  if (state.phase === 'postseason') return 1;
  const left = state.schedule.length - state.dayIndex;
  if (left > 20) return 0;
  const st = standings(state);
  const fifth = st[4];
  const near = id => { const r = st.find(x => x.team.id === id); return Math.abs(((r.w - fifth.w) - (r.l - fifth.l)) / 2) <= 2; };
  return near(game.home) || near(game.away) ? 0.5 : 0.2;
}

export function news(state, date, text, teamId = null) {
  state.news.unshift({ date, text, teamId });
  if (state.news.length > 200) state.news.length = 200;
}

/** 한 경기 진행 (정규시즌·포스트시즌 공용) */
export function playGame(state, game, rng, { date, maxInnings = 11, keepLog = false, trace = keepLog } = {}) {
  const home = findTeam(state, game.home), away = findTeam(state, game.away);
  const dayNo = state.dayNo || 0;
  const spH = pickStarter(home, state.players, dayNo), spA = pickStarter(away, state.players, dayNo);
  const importance = gameImportance(state, game);
  const planH = gamePlan(home, state.players, spH, state.players[spA]?.throws, dayNo, { state, importance });
  const planA = gamePlan(away, state.players, spA, state.players[spH]?.throws, dayNo, { state, importance });
  const stadium = getStadium(home.stadium);
  const weather = makeWeather(rng, stadium, monthOf(date));
  const box = simulateGame({ home: planH, away: planA, players: state.players, rng, stadium, weather, maxInnings, log: keepLog, trace, importance });
  box.id = game.id; box.date = date; box.stadium = stadium.name;
  return box;
}

function gameSummary(box) {
  const pick = (side, key) => side.pitchers.find(p => p[key])?.id || null;
  const all = [...box.home.pitchers, ...box.away.pitchers];
  return {
    id: box.id, date: box.date, home: box.home.teamId, away: box.away.teamId, hs: box.home.runs, as: box.away.runs, innings: box.innings,
    wp: all.find(p => p.w)?.id || null, lp: all.find(p => p.l)?.id || null, sv: all.find(p => p.sv)?.id || null,
    hsp: box.home.pitchers[0].id, asp: box.away.pitchers[0].id, _p: pick
  };
}

/** 정규시즌 하루 진행. 반환: 그날 경기 결과 */
export function simDay(state) {
  if (state.phase !== 'regular') return null;
  const day = state.schedule[state.dayIndex];
  if (!day) return null;
  youthBeforeDay(state); // v0.4: 드래프트 일자(사용자 진행이 아니면 자동 지명)
  const rng = createRng(1);
  rng.state = state.rngState || state.seed;
  const results = [];
  const boxesToday = [];
  for (const g of day.games) {
    if (g.played) continue;
    const keepLog = g.home === state.userTeamId || g.away === state.userTeamId;
    // v0.6: 사용자가 직접 지휘한 경기는 그 결과를 그대로 쓴다(지휘 중이면 남은 부분은 감독 AI)
    const box = (keepLog && takeLiveBox(state, g.id)) || playGame(state, g, rng, { date: day.date, keepLog });
    applyBoxToStats(state, box);
    applyTeamResult(findTeam(state, g.home), box.home, box.away.runs);
    applyTeamResult(findTeam(state, g.away), box.away, box.home.runs);
    postGame(state, box, rng, day.date);
    recordPlayingTime(state, box, state.dayNo || 0);
    accumulateTactics(state, box);
    g.played = true;
    const sum = gameSummary(box); delete sum._p;
    state.results[g.id] = sum;
    if (!keepLog) { box.log = []; delete box.pas; }
    state.boxes[g.id] = box;
    boxesToday.push(box);
    results.push(sum);
  }
  pruneLogs(state);
  dailyRecovery(state, rng);
  frontDaily(state);
  clubDay(state, day, boxesToday); // v0.5: 관중·입장권·상품·운영비·스폰서·중계권·팬 만족도
  clubhouseDaily(state); // v0.6: 선수단 분위기·감독과 선수 관계
  if (state.dayIndex % 7 === 6) staffWeekly(state); // v0.6: 감독 경질 압박(기대 대비 성적)
  if (state.dayIndex % 30 === 29) aiTacticsReview(state); // v0.6: AI 감독 전술 조정
  youthDaily(state); // v0.4: 2군 경기 · 전환 훈련 · AI 스카우팅
  state.dayIndex += 1;
  state.rngState = rng.state;
  if (state.dayIndex >= state.schedule.length) endRegularSeason(state);
  return { date: day.date, results };
}

function pruneLogs(state) {
  // 중계 로그는 내 팀 최근 30경기만 보관 (저장 용량 관리)
  const mine = Object.values(state.boxes).filter(b => b.log && b.log.length).sort((a, b) => (a.date < b.date ? 1 : -1));
  for (const b of mine.slice(30)) { b.log = []; delete b.pas; }
}

// ---------------- 순위 ----------------
export function standings(state) {
  const rows = state.teams.map(t => ({ team: t, ...t.record, pct: winPct(t.record.w, t.record.l), g: t.record.w + t.record.l + t.record.t }));
  rows.sort((a, b) => b.pct - a.pct || (b.rs - b.ra) - (a.rs - a.ra) || b.w - a.w);
  const top = rows[0];
  for (const r of rows) r.gb = ((top.w - r.w) + (r.l - top.l)) / 2;
  rows.forEach((r, i) => (r.rank = i + 1));
  return rows;
}

// ---------------- 포스트시즌 (KBO 방식) ----------------
// 와일드카드(4위 vs 5위, 4위 1승 안고 시작·최대 2경기) → 준PO(5전3선승) → PO(5전3선승) → 한국시리즈(7전4선승)
function endRegularSeason(state) {
  const st = standings(state);
  const seeds = st.slice(0, 5).map(r => r.team.id);
  state.phase = 'postseason';
  state.postseason = {
    seeds,
    round: 0,
    series: [
      { name: '와일드카드 결정전', high: seeds[3], low: seeds[4], need: 2, highWins: 1, lowWins: 0, games: [], done: false },
      { name: '준플레이오프', high: seeds[2], low: null, need: 3, highWins: 0, lowWins: 0, games: [], done: false },
      { name: '플레이오프', high: seeds[1], low: null, need: 3, highWins: 0, lowWins: 0, games: [], done: false },
      { name: '한국시리즈', high: seeds[0], low: null, need: 4, highWins: 0, lowWins: 0, games: [], done: false }
    ],
    champion: null
  };
  news(state, state.schedule[state.schedule.length - 1].date, `정규시즌 종료! 1위 ${findTeam(state, seeds[0]).name}`);
}

/** 포스트시즌 한 경기 진행 */
export function simPostseasonGame(state) {
  const ps = state.postseason;
  if (!ps || ps.champion) return null;
  const s = ps.series[ps.round];
  const rng = createRng(1);
  rng.state = state.rngState || state.seed;
  const n = s.games.length;
  // 홈: 2-2-1(5전) / 2-3-2(7전) 단순화 → 상위 시드가 1·2·5·6·7차전 홈
  const highHome = s.need === 4 ? [0, 1, 5, 6].includes(n) : s.need === 3 ? [0, 1, 4].includes(n) : true;
  const game = { id: `${state.year}-PS${ps.round}-${n}`, home: highHome ? s.high : s.low, away: highHome ? s.low : s.high };
  const lastDate = state.schedule[state.schedule.length - 1].date;
  const date = lastDate; // 포스트시즌 날짜는 표시용으로 정규시즌 종료일 이후 순번 사용
  const keepLog = game.home === state.userTeamId || game.away === state.userTeamId;
  const box = (keepLog && takeLiveBox(state, game.id)) || playGame(state, game, rng, { date, maxInnings: 15, keepLog });
  box.postseason = s.name; box.gameNo = n + 1;
  postGame(state, box, rng, date);
  recordPlayingTime(state, box, state.dayNo || 0);
  accumulateTactics(state, box);
  dailyRecovery(state, rng);
  clubPostseasonGame(state, box); // v0.5: 포스트시즌 입장 수입(배당 풀)·상품·운영비
  state.boxes[game.id] = box;
  const winner = box.home.runs > box.away.runs ? game.home : box.home.runs < box.away.runs ? game.away : null;
  if (winner === s.high) s.highWins += 1; else if (winner === s.low) s.lowWins += 1;
  s.games.push({ id: game.id, home: game.home, away: game.away, hs: box.home.runs, as: box.away.runs, winner });
  state.rngState = rng.state;
  let msg = `${s.name} ${n + 1}차전: ${findTeam(state, game.away).short} ${box.away.runs} : ${box.home.runs} ${findTeam(state, game.home).short}`;
  if (s.highWins >= s.need || s.lowWins >= s.need) {
    s.done = true;
    const w = s.highWins >= s.need ? s.high : s.low;
    msg += ` — ${findTeam(state, w).name} 시리즈 승리`;
    if (ps.round === 3) {
      ps.champion = w;
      news(state, date, `🏆 ${state.year} 한국시리즈 우승: ${findTeam(state, w).name}`);
      finalizeSeason(state);
    } else {
      ps.round += 1;
      ps.series[ps.round].low = w;
    }
  }
  news(state, date, msg);
  return { box, msg };
}

// ---------------- 시상 ----------------
const MIN_PA_RATIO = 3.1, MIN_IP_RATIO = 1.0; // 규정타석 = 팀경기×3.1, 규정이닝 = 팀경기×1

export function leaders(state, { minGames = null } = {}) {
  const teamG = Math.max(1, ...state.teams.map(t => t.record.w + t.record.l + t.record.t));
  const g = minGames ?? teamG;
  const entries = Object.entries(state.seasonStats).map(([id, s]) => ({ id, p: state.players[id], ...s }));
  const hitters = entries.filter(e => e.bat.pa > 0);
  const qualH = hitters.filter(e => e.bat.pa >= g * MIN_PA_RATIO);
  const pitchers = entries.filter(e => e.pit.bf > 0);
  const qualP = pitchers.filter(e => e.pit.outs >= g * MIN_IP_RATIO * 3);
  const top = (arr, f, asc = false) => arr.slice().sort((a, b) => (asc ? f(a) - f(b) : f(b) - f(a))).slice(0, 10);
  return {
    teamGames: teamG,
    avg: top(qualH, e => avg(e.bat)), hr: top(hitters, e => e.bat.hr), rbi: top(hitters, e => e.bat.rbi), h: top(hitters, e => e.bat.h),
    r: top(hitters, e => e.bat.r), sb: top(hitters, e => e.bat.sb), obp: top(qualH, e => obp(e.bat)), slg: top(qualH, e => slg(e.bat)), ops: top(qualH, e => ops(e.bat)),
    era: top(qualP, e => era(e.pit), true), w: top(pitchers, e => e.pit.w), so: top(pitchers, e => e.pit.so), sv: top(pitchers, e => e.pit.sv), hld: top(pitchers, e => e.pit.hld)
  };
}

/** 간이 가치 점수(득점 기여 추정): 타자 = 리그 대비 출루·장타 생산 + 포지션 보정, 투수 = 리그 평균자책 대비 실점 억제 */
export function valueScore(state, id, lg) {
  const s = state.seasonStats[id];
  if (!s) return 0;
  const p = state.players[id];
  let v = 0;
  if (s.bat.pa > 0 && !p.isPitcher) {
    const woba = (0.69 * (s.bat.bb - s.bat.ibb) + 0.72 * s.bat.hbp + 0.88 * (s.bat.h - s.bat.d2 - s.bat.d3 - s.bat.hr) + 1.25 * s.bat.d2 + 1.58 * s.bat.d3 + 2.03 * s.bat.hr) / Math.max(1, s.bat.ab + s.bat.bb - s.bat.ibb + s.bat.sf + s.bat.hbp);
    v += ((woba - lg.woba) / 1.2) * s.bat.pa + (s.bat.pa / 600) * ({ C: 9, SS: 7, '2B': 3, CF: 3, '3B': 2, LF: -6, RF: -6, '1B': -11, DH: -15 }[p.pos] ?? 0) + (s.bat.pa / 600) * 20;
  }
  if (s.pit.outs > 0) v += ((lg.era - era(s.pit)) / 9) * (s.pit.outs / 3) + (s.pit.outs / 3 / 200) * 18;
  return v / 10;
}

export function leagueContext(state) {
  const t = { ab: 0, bb: 0, ibb: 0, hbp: 0, h: 0, d2: 0, d3: 0, hr: 0, sf: 0 }, pit = { er: 0, outs: 0 };
  for (const s of Object.values(state.seasonStats)) { addInto(t, { ab: s.bat.ab, bb: s.bat.bb, ibb: s.bat.ibb, hbp: s.bat.hbp, h: s.bat.h, d2: s.bat.d2, d3: s.bat.d3, hr: s.bat.hr, sf: s.bat.sf }); pit.er += s.pit.er; pit.outs += s.pit.outs; }
  const woba = (0.69 * (t.bb - t.ibb) + 0.72 * t.hbp + 0.88 * (t.h - t.d2 - t.d3 - t.hr) + 1.25 * t.d2 + 1.58 * t.d3 + 2.03 * t.hr) / Math.max(1, t.ab + t.bb - t.ibb + t.sf + t.hbp);
  return { woba, era: era(pit) };
}

/** 시즌 중 가장 많이 출전한 포지션 */
export function mainPosition(s) {
  const e = Object.entries(s.posG || {});
  return e.length ? e.sort((a, b) => b[1] - a[1])[0][0] : null;
}

export function computeAwards(state) {
  const lg = leagueContext(state);
  const L = leaders(state);
  const ids = Object.keys(state.seasonStats).filter(id => state.players[id]);
  const val = id => valueScore(state, id, lg);
  const mvp = ids.slice().sort((a, b) => val(b) - val(a))[0] || null;
  const rookies = ids.filter(id => state.players[id].rookieYear === state.year);
  const roy = rookies.sort((a, b) => val(b) - val(a))[0] || null;
  const gg = {};
  const slots = [['P', 1], ['C', 1], ['1B', 1], ['2B', 1], ['3B', 1], ['SS', 1], ['OF', 3], ['DH', 1]];
  const teamG = L.teamGames;
  for (const [pos, n] of slots) {
    const pool = ids.filter(id => {
      const p = state.players[id], s = state.seasonStats[id];
      if (pos === 'P') return p.isPitcher && s.pit.outs >= teamG * 3 * 0.8;
      if (p.isPitcher || s.bat.pa < teamG * 2.5) return false;
      const main = mainPosition(s) || p.pos;
      return pos === 'OF' ? ['LF', 'CF', 'RF'].includes(main) : main === pos;
    });
    gg[pos] = pool.sort((a, b) => val(b) - val(a)).slice(0, n);
  }
  const t1 = k => L[k][0]?.id || null;
  return {
    mvp, roy, goldenGlove: gg,
    titles: { avg: t1('avg'), hr: t1('hr'), rbi: t1('rbi'), h: t1('h'), r: t1('r'), sb: t1('sb'), obp: t1('obp'), slg: t1('slg'), era: t1('era'), w: t1('w'), so: t1('so'), sv: t1('sv'), hld: t1('hld') }
  };
}

// ---------------- 시즌 마감 · 다음 시즌 ----------------
function finalizeSeason(state) {
  const st = standings(state);
  const awards = computeAwards(state);
  const giveAward = (id, name) => { const p = id && state.players[id]; if (p) (p.awards ||= []).push({ year: state.year, name }); };
  giveAward(awards.mvp, 'MVP'); giveAward(awards.roy, '신인왕');
  for (const [pos, list] of Object.entries(awards.goldenGlove)) for (const id of list) giveAward(id, `골든글러브(${pos})`);
  // 선수 커리어에 시즌 기록 보존 (은퇴 후에도 유지)
  // 시즌 중 이적한 선수는 구단별 구간으로 나누어 저장(이전 구단 기록은 이전 구단에 남는다)
  for (const id of Object.keys(state.seasonStats)) {
    const p = state.players[id];
    if (!p) continue;
    for (const part of seasonSplits(state, id)) p.career.push({ year: state.year, teamId: part.teamId, bat: part.bat, pit: part.pit });
  }
  ensureHistory(state);
  state.history.seasons.push({
    year: state.year,
    champion: state.postseason?.champion || null,
    standings: st.map(r => ({ teamId: r.team.id, w: r.w, l: r.l, t: r.t, rs: r.rs, ra: r.ra })),
    postseason: state.postseason?.series.map(s => ({ name: s.name, high: s.high, low: s.low, highWins: s.highWins, lowWins: s.lowWins })),
    awards
  });
  enrichSeason(state, state.history.seasons.at(-1)); // v0.7: 정규시즌 1위·우승 감독·준우승·수상자 이름
  closeSeasonFront(state, awards);
  staffSeasonEnd(state); // v0.6: 감독 평가·명성·경질 압박·포스트시즌 보너스·지도자 경력
  closeClubSeason(state); // v0.5: 중계권·포스트시즌 배당, 스폰서 보너스, 구단주 평가, 팬·인기도, 시즌 재정 기록
  state.phase = 'offseason';
  // v0.3: 성장·노화·은퇴를 오프시즌 시작 시점에 처리한 뒤(경기 난수 스트림 그대로 사용) 이적 시장을 연다
  offseasonDevelopment(state);
  youthOffseason(state); // v0.4: 신인 계약 마감·입단, 육성 선수, 아마추어 학년 진행, AI 육성 계획
  staffOffseason(state); // v0.6: 지도자 나이·능력·은퇴·은퇴 선수 전향, AI 감독 교체
  historyOffseason(state); // v0.7: 명예의 전당 투표 · 은퇴 선수/만료 계약 압축
  openClubYear(state); // v0.5: 새 회계 연도 예산·스폰서·코치 계약·AI 재정 결정 (FA 시장 전에 예산 확정)
  openOffseason(state);
}

/** 오프시즌 성장·노화·은퇴 (v0.2.1까지 startNextSeason 앞부분에 있던 처리) */
export function offseasonDevelopment(state) {
  if (state.offseason?.devDone || state.devDoneYear === state.year) return;
  const rng = createRng(1);
  rng.state = state.rngState || state.seed;
  const teamG = SEASON_GAMES;
  for (const team of state.teams) {
    const retiredNow = [];
    for (const id of [...team.roster, ...(team.devRoster || [])]) {
      const p = state.players[id];
      const s = state.seasonStats[id];
      const first = s ? Math.min(1, p.isPitcher ? s.pit.outs / (teamG * 3 * (p.pos === 'SP' ? 1 : 0.45)) : s.bat.pa / (teamG * 3.6)) : 0;
      // v0.4: 2군 출장도 성장 기회로 반영(1군 출장보다 낮은 가치, FARM_GROWTH_WEIGHT)
      const playing = Math.min(1, first + FARM_GROWTH_WEIGHT * farmShare(state, p));
      const ctx = devContext(state, team, p, playing);
      const before = { ovr: p.ovr, pot: p.potential, r: snapshot(p), squad: team.devRoster?.includes(id) ? '육성' : p.squad };
      p.lastDev = developPlayer(rng, p, ctx);
      p.lastDev.year = state.year;
      recordGrowth(state, p, before, ctx);
      p.seasonInjDays = 0; p.usage = []; p.recentGames = [];
      p.serviceYears += s && (s.bat.g + s.pit.g) > 0 ? 1 : 0;
      p.injury = p.injury && p.injury.days > 100 ? { ...p.injury, days: p.injury.days - 100, phase: '재활' } : null;
      p.fatigue = 0;
      const ct = p.contractId && state.contracts?.[p.contractId];
      if (shouldRetire(rng, p, { playing, yearsLeft: ct && ct.status === 'active' ? Math.max(0, ct.endYear - state.year) : 0 })) retiredNow.push(p);
    }
    for (const p of retiredNow) {
      p.retired = true; p.retiredYear = state.year;
      delete p.devHistory; delete p.lastDev;
      team.roster = team.roster.filter(id => id !== p.id);
      if (team.devRoster) team.devRoster = team.devRoster.filter(id => id !== p.id);
      state.history.retired.push({ id: p.id, name: p.name, year: state.year, teamId: team.id, age: p.age });
      news(state, `${state.year}-11-30`, `[${team.short}] ${p.name}(${p.age}세) 현역 은퇴`, team.id);
    }
  }
  state.devDoneYear = state.year;
  state.rngState = rng.state;
}

/** 다음 시즌 시작: 성장·노화·은퇴·신인 입단·일정 재생성 */
export function startNextSeason(state) {
  if (state.phase !== 'offseason') throw new Error('오프시즌에만 다음 시즌을 시작할 수 있습니다.');
  // 이전 버전 세이브(오프시즌 처리 전 저장)도 같은 순서로 처리
  offseasonDevelopment(state);
  youthOffseason(state);
  staffOffseason(state);
  historyOffseason(state);
  openClubYear(state);
  if (state.contracts && !state.offseason) openOffseason(state);
  if (state.offseason && !state.offseason.done) finishOffseason(state);
  const rng = createRng(1);
  rng.state = state.rngState || state.seed;
  const used = new Set(Object.values(state.players).map(p => p.name));
  // v0.4부터 신인은 드래프트로 입단한다. 아래 자동 보충은 로스터가 비상 최소 인원보다 적을 때만 쓰는 안전장치
  // (드래프트 이전 버전 세이브 호환·극단적 상황 대비). 하위 팀일수록 보충 선수 기량 보정이 크다.
  const order = state.teams.slice().sort((a, b) => winPct(b.record.w, b.record.l) - winPct(a.record.w, a.record.l)).map(t => t.id);
  const rookieQuality = id => -0.5 + (order.indexOf(id) / Math.max(1, order.length - 1)) * 3.5;
  const minRoster = state.amateurs ? ruleValue((state.rules?.development || DEFAULT_RULES.development).emergencyRosterMin) : 53;
  for (const team of state.teams) {
    const need = minRoster - team.roster.length;
    for (let i = 0; i < need; i++) {
      const roster = team.roster.map(id => state.players[id]);
      const pc = roster.filter(p => p.isPitcher).length;
      const pos = pc < 26 ? (roster.filter(p => p.pos === 'SP').length < 10 ? 'SP' : 'RP') : rng.pick(['C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF']);
      const p = generatePlayer(rng, { pos, age: rng.int(19, 23), quality: rookieQuality(team.id), used });
      p.teamId = team.id; p.rookieYear = state.year + 1; p.serviceYears = 0;
      state.players[p.id] = p;
      team.roster.push(p.id);
    }
    team.record = { w: 0, l: 0, t: 0, rs: 0, ra: 0, streak: 0, last10: [] };
    team.depth = null;
    autoAssignSquads(team, state.players);
  }
  state.year += 1;
  state.dayNo = (state.dayNo || 0) + 120; // 비시즌
  state.phase = 'regular';
  state.dayIndex = 0;
  state.seasonStats = {};
  state.results = {};
  state.boxes = {};
  state.postseason = null;
  state.schedule = buildSchedule(state.teams.map(t => t.id), state.year, rng);
  state.rngState = rng.state;
  state.stints = {};
  if (state.contracts) {
    ensureContracts(state);
    refreshInSeasonForeignPool(state);
    for (const p of Object.values(state.players)) if (p.teamId && !p.retired) syncLegacySalary(state, p);
    if (state.market) { state.market.foreignReplacements = {}; state.market.proposals = []; state.market.pendingTrade = null; state.market.rejected = {}; }
    state.offseason = null;
  }
  youthSeasonStart(state);
  clubSeasonStart(state); // v0.5
  staffSeasonStart(state); // v0.6: 사용자 구단 코칭스태프 공석 임시 선임
  news(state, state.schedule[0].date, `${state.year} 시즌이 시작됩니다.`);
}

/** 사용자의 다음 경기 */
export function nextUserGame(state) {
  for (let d = state.dayIndex; d < state.schedule.length; d++) {
    const g = state.schedule[d].games.find(x => x.home === state.userTeamId || x.away === state.userTeamId);
    if (g) return { ...g, date: state.schedule[d].date, day: d };
  }
  return null;
}

export { calcOvr, buildDepth };

/**
 * 팀 시즌 기록: 선수별 시즌 기록(소속 팀 기준)을 합산하고 비율 기록을 계산.
 * 잔루·실책·안타는 경기 결과에서 누적된 team.record 값을 사용.
 */
export function teamStats(state) {
  const out = {};
  for (const t of state.teams) out[t.id] = { teamId: t.id, bat: emptyBatStats(), pit: emptyPitStats() };
  for (const id of Object.keys(state.seasonStats)) {
    for (const s of seasonSplits(state, id)) {
      const o = out[s.teamId];
      if (!o) continue;
      const { g: _g, ...b } = s.bat; addInto(o.bat, b);
      const { g: _pg, ...p } = s.pit; addInto(o.pit, p);
    }
  }
  for (const t of state.teams) {
    const o = out[t.id], r = t.record;
    Object.assign(o, {
      g: r.w + r.l + r.t, runs: r.rs, ra: r.ra, lob: r.lob || 0, e: r.e || 0,
      avg: avg(o.bat), obp: obp(o.bat), slg: slg(o.bat), ops: ops(o.bat), era: era(o.pit), whip: whip(o.pit)
    });
  }
  return out;
}
