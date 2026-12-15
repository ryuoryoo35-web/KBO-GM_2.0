// 2군(퓨처스) 간소화 경기 시뮬레이션
// - 1군 경기 엔진(match.js)보다 단순한 타석 단위 모델: 타자 능력(컨택·파워·선구·삼진 억제) vs 투수 능력(구위·제구·무브먼트)으로
//   삼진·볼넷·안타 종류·아웃 확률을 정하고, 주자 진루는 단순 규칙으로 처리한다.
// - 2군 기록은 1군 기록(seasonStats·career)과 분리해 state.farm.stats / p.farmCareer 에 저장한다.
// - 난수는 별도 스트림(state.farmRngState) → 1군 경기 결과 재현성에 영향 없음.
import { createRng, clamp } from '../core/rng.js';
import { battingValue, pitchingValue } from './player.js';
import { rollInjury, applyInjury } from './injury.js';
import { ruleValue, DEFAULT_RULES } from '../data/league-rules.js';

export const emptyFarmBat = () => ({ g: 0, pa: 0, ab: 0, h: 0, d2: 0, d3: 0, hr: 0, bb: 0, so: 0, r: 0, rbi: 0 });
export const emptyFarmPit = () => ({ g: 0, gs: 0, w: 0, l: 0, sv: 0, outs: 0, h: 0, er: 0, bb: 0, so: 0, hr: 0 });

export function farmRng(state) {
  const r = createRng(1);
  r.state = state.farmRngState ?? ((state.seed ^ 0x7f4a7c15) >>> 0);
  return r;
}
export function emptyFarm(state) {
  return { year: state.year, standings: Object.fromEntries(state.teams.map(t => [t.id, { w: 0, l: 0, t: 0, rs: 0, ra: 0 }])), results: [], stats: {}, games: 0 };
}
export function ensureFarm(state) {
  if (!state.farm || state.farm.year !== state.year) state.farm = emptyFarm(state);
  return state.farm;
}

/** 2군 경기 출전 가능 선수: 2군 등록 선수 + 육성 선수 + 재활 막바지(재활 단계, 10일 이하) 선수 */
export function farmPlayers(state, team) {
  const ids = [...team.roster, ...(team.devRoster || [])];
  return ids.map(id => state.players[id]).filter(p => p && !p.retired && p.squad !== '1군' && (!p.injury || (p.injury.phase === '재활' && p.injury.days <= 10)));
}

/** 2군 라인업: 집중 육성 선수·젊은 유망주 우선, 나머지는 능력순 */
function farmLineup(state, team, rng) {
  const ps = farmPlayers(state, team);
  const prio = p => (p.focusDev ? 30 : 0) + (p.age <= 24 ? 6 : 0) + (p.conversion ? 4 : 0) + rng.next() * 6;
  const hitters = ps.filter(p => !p.isPitcher).sort((a, b) => (battingValue(b) + prio(b)) - (battingValue(a) + prio(a))).slice(0, 9);
  const pitchers = ps.filter(p => p.isPitcher);
  const dayNo = state.dayNo || 0;
  const rested = pitchers.filter(p => dayNo - (p.farmLastStart ?? -99) >= 5 && (p.fatigue || 0) < 50);
  const sps = rested.filter(p => p.pos === 'SP' || (p.conversion?.to === 'SP'));
  const sp = (sps.length ? sps : rested.length ? rested : pitchers).slice().sort((a, b) => (pitchingValue(b, 'SP') + prio(b)) - (pitchingValue(a, 'SP') + prio(a)))[0];
  const pen = pitchers.filter(p => p !== sp && (p.fatigue || 0) < 45).sort((a, b) => (pitchingValue(b, 'RP') + prio(b)) - (pitchingValue(a, 'RP') + prio(a))).slice(0, 4);
  return { hitters, sp, pen };
}

/** 한 타석 결과 */
function plateAppearance(rng, b, pit) {
  const t = pit.pitch;
  const pv = (t.stuff * 0.45 + t.movement * 0.25 + (55 + (t.velocity - 145) * 1.6) * 0.3);
  const ctl = t.control;
  const kP = clamp(0.19 + (pv - 50) * 0.003 - (b.bat.avoidK - 50) * 0.0028, 0.06, 0.38);
  const bbP = clamp(0.085 - (ctl - 50) * 0.0016 + (b.bat.eye - 50) * 0.0014, 0.03, 0.18);
  const r = rng.next();
  if (r < kP) return 'K';
  if (r < kP + bbP) return 'BB';
  const contact = clamp(0.305 + (b.bat.contact - 50) * 0.003 - (pv - 50) * 0.0022, 0.18, 0.45); // 인플레이 타구 안타 확률
  if (rng.next() >= contact) return 'OUT';
  const hrP = clamp(0.085 + (b.bat.power - 50) * 0.0035 - (t.movement - 50) * 0.0012, 0.01, 0.25);
  const r2 = rng.next();
  if (r2 < hrP) return 'HR';
  if (r2 < hrP + 0.02 + Math.max(0, b.bat.speed - 60) * 0.0008) return '3B';
  if (r2 < hrP + 0.2 + (b.bat.gap - 50) * 0.002) return '2B';
  return '1B';
}

const statOf = (farm, id, teamId) => (farm.stats[id] ||= { teamId, bat: emptyFarmBat(), pit: emptyFarmPit() });

/** 한 팀의 반 이닝 공격 (9이닝 고정, 연장 없음 → 동점 무승부) */
function halfInning(rng, lineup, idx, pitcherOf, farm, offTeam, defTeam) {
  let outs = 0, runs = 0;
  const bases = [null, null, null];
  while (outs < 3) {
    const b = lineup[idx.i % lineup.length]; idx.i += 1;
    const pit = pitcherOf();
    const bs = statOf(farm, b.id, offTeam).bat, ps = statOf(farm, pit.id, defTeam).pit;
    bs.pa += 1;
    const res = plateAppearance(rng, b, pit);
    const score = runner => { if (!runner) return; runs += 1; statOf(farm, runner.id, offTeam).bat.r += 1; bs.rbi += 1; ps.er += 1; };
    if (res === 'K') { bs.ab += 1; bs.so += 1; ps.so += 1; ps.outs += 1; outs += 1; continue; }
    if (res === 'OUT') {
      bs.ab += 1; ps.outs += 1; outs += 1;
      if (outs < 3 && bases[2] && rng.chance(0.35)) { score(bases[2]); bases[2] = null; } // 희생 플라이·땅볼 득점
      continue;
    }
    if (res === 'BB') {
      bs.bb += 1; ps.bb += 1;
      if (bases[0]) { if (bases[1]) { if (bases[2]) score(bases[2]); bases[2] = bases[1]; } bases[1] = bases[0]; }
      bases[0] = b; continue;
    }
    bs.ab += 1; bs.h += 1; ps.h += 1;
    if (res === 'HR') { bs.hr += 1; ps.hr += 1; for (let k = 2; k >= 0; k--) { score(bases[k]); bases[k] = null; } score(b); continue; }
    if (res === '3B') { bs.d3 += 1; for (let k = 2; k >= 0; k--) { score(bases[k]); bases[k] = null; } bases[2] = b; continue; }
    if (res === '2B') { bs.d2 += 1; score(bases[2]); score(bases[1]); bases[2] = bases[0]; bases[1] = b; bases[0] = null; continue; }
    // 단타: 2·3루 주자 득점(2루 주자는 확률), 1루 주자 2루(또는 3루)
    score(bases[2]); bases[2] = null;
    if (bases[1]) { if (rng.chance(0.6)) score(bases[1]); else bases[2] = bases[1]; bases[1] = null; }
    if (bases[0]) { if (!bases[2] && rng.chance(0.3)) bases[2] = bases[0]; else bases[1] = bases[0]; }
    bases[0] = b;
  }
  return runs;
}

/** 2군 경기 1경기 */
export function playFarmGame(state, rng, homeTeam, awayTeam, date) {
  const farm = ensureFarm(state);
  const H = farmLineup(state, homeTeam, rng), A = farmLineup(state, awayTeam, rng);
  if (H.hitters.length < 9 || A.hitters.length < 9 || !H.sp || !A.sp) return null;
  for (const p of [...H.hitters, ...A.hitters, H.sp, A.sp, ...H.pen, ...A.pen]) statOf(farm, p.id, p.teamId).teamId = p.teamId;
  const outsBefore = {};
  for (const p of [H.sp, A.sp, ...H.pen, ...A.pen]) outsBefore[p.id] = statOf(farm, p.id, p.teamId).pit.outs;
  const gameOuts = p => statOf(farm, p.id, p.teamId).pit.outs - outsBefore[p.id];
  const makePitcherOf = side => {
    let cur = side.sp;
    const pen = side.pen.slice();
    const used = [side.sp];
    const limit = 15 + Math.round((side.sp.pitch.stamina - 50) * 0.15);
    const get = () => {
      if (pen.length && gameOuts(cur) >= (cur === side.sp ? limit : 6)) { cur = pen.shift(); used.push(cur); }
      return cur;
    };
    return { get, used };
  };
  const hp = makePitcherOf(H), ap = makePitcherOf(A);
  const hi = { i: 0 }, ai = { i: 0 };
  let hs = 0, as = 0;
  for (let inn = 1; inn <= 9; inn++) {
    as += halfInning(rng, A.hitters, ai, hp.get, farm, awayTeam.id, homeTeam.id);
    if (inn === 9 && hs > as) break;
    hs += halfInning(rng, H.hitters, hi, ap.get, farm, homeTeam.id, awayTeam.id);
  }
  for (const b of [...H.hitters, ...A.hitters]) statOf(farm, b.id, b.teamId).bat.g += 1;
  const dayNo = state.dayNo || 0;
  const finishPitchers = (used, sp, won, lost, side) => {
    for (const p of used) {
      const ps = statOf(farm, p.id, p.teamId).pit;
      ps.g += 1;
      const outs = gameOuts(p);
      p.fatigue = Math.min(100, (p.fatigue || 0) + (p === sp ? outs * 2.2 : 10 + outs * 2));
    }
    statOf(farm, sp.id, sp.teamId).pit.gs += 1;
    sp.farmLastStart = dayNo;
    if (won) statOf(farm, sp.id, sp.teamId).pit.w += 1;
    if (lost) statOf(farm, sp.id, sp.teamId).pit.l += 1;
  };
  finishPitchers(hp.used, H.sp, hs > as, hs < as, 'home');
  finishPitchers(ap.used, A.sp, as > hs, as < hs, 'away');
  for (const b of [...H.hitters, ...A.hitters]) b.fatigue = Math.min(100, (b.fatigue || 0) + 4);
  // 포지션 전환 중인 선수는 2군 경기 출전으로 새 포지션 경험을 쌓는다
  for (const b of [...H.hitters, ...A.hitters, H.sp, A.sp]) if (b.conversion && !b.conversion.done) b.conversion.games = (b.conversion.games || 0) + 1;
  const st = farm.standings;
  const rec = (id, rs, ra) => { const r = st[id] ||= { w: 0, l: 0, t: 0, rs: 0, ra: 0 }; r.rs += rs; r.ra += ra; if (rs > ra) r.w++; else if (rs < ra) r.l++; else r.t++; };
  rec(homeTeam.id, hs, as); rec(awayTeam.id, as, hs);
  farm.games += 1;
  const sum = { date, home: homeTeam.id, away: awayTeam.id, hs, as, hsp: H.sp.id, asp: A.sp.id };
  farm.results.push(sum);
  if (farm.results.length > 400) farm.results.splice(0, farm.results.length - 400);
  // 2군 경기 부상(1군보다 낮은 빈도, 훈련 강도 반영)
  for (const p of [...H.hitters, ...A.hitters, H.sp, A.sp]) {
    const inj = rollInjury(rng, p, { workload: p.isPitcher ? 1.5 : 0.6, dayNo });
    if (inj) applyInjury(p, inj, { year: state.year, dayNo, date });
  }
  return sum;
}

/** 하루 2군 일정: 1군 경기일 중 일부(설정 비율)에 10개 구단이 짝을 지어 경기 */
export function farmDay(state, date) {
  const farm = ensureFarm(state);
  const rng = farmRng(state);
  const ratio = ruleValue((state.rules?.development || DEFAULT_RULES.development).farmGameRatio);
  const out = [];
  if (rng.chance(ratio)) {
    const ids = state.teams.map(t => t.id).sort(() => rng.next() - 0.5);
    for (let i = 0; i + 1 < ids.length; i += 2) {
      const r = playFarmGame(state, rng, state.teams.find(t => t.id === ids[i]), state.teams.find(t => t.id === ids[i + 1]), date);
      if (r) out.push(r);
    }
  }
  state.farmRngState = rng.state;
  farm.lastDate = date;
  return out;
}

/** 시즌 종료: 2군 기록을 선수별 2군 통산 기록(farmCareer)에 저장 */
export function closeFarmSeason(state) {
  const farm = state.farm;
  if (!farm || farm.closed) return;
  for (const [id, s] of Object.entries(farm.stats)) {
    const p = state.players[id];
    if (!p) continue;
    (p.farmCareer ||= []).push(p.isPitcher ? { year: farm.year, teamId: s.teamId, pit: s.pit } : { year: farm.year, teamId: s.teamId, bat: s.bat });
    if (p.farmCareer.length > 12) p.farmCareer.splice(0, p.farmCareer.length - 12);
  }
  (state.farmHistory ||= []).push({ year: farm.year, standings: farm.standings, games: farm.games });
  farm.closed = true;
}

/** 2군 출장 비중(0~1): 성장 계산용 */
export function farmShare(state, p) {
  const s = state.farm?.stats?.[p.id];
  if (!s) return 0;
  const games = state.farm.games ? state.farm.games / (state.teams.length / 2) : 100;
  return p.isPitcher ? Math.min(1, s.pit.outs / (games * 3 * (p.pos === 'SP' ? 0.9 : 0.4))) : Math.min(1, s.bat.pa / (games * 3.8));
}
