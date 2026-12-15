// 외국인 선수 시장 · 스카우팅 · 보유 한도
// 외국인 시장은 국내 FA 시장과 분리된 후보 풀(state.market.foreignPool)로 운영된다.
// 스카우팅 단계가 낮을수록 보이는 능력치에 오차가 크다(구단별로 다른 오차, 결정적 해시로 재현 가능).
import { humanGM } from '../core/control.js';
import { clamp } from '../core/rng.js';
import { generateAgedPlayer } from '../core/game-state.js';
import { calcOvr } from './player.js';
import { rulesOf, roundMoney } from './contracts.js';
import { ruleValue } from '../data/league-rules.js';
import { analysisMult } from '../core/club.js';

export const ASIA_NATIONS = ['일본', '대만', '호주'];
const LEAGUES = { 미국: 'AAA', 도미니카공화국: 'AAA', 베네수엘라: 'AAA', 쿠바: 'AAA', 푸에르토리코: 'AAA', 캐나다: 'AAA', 파나마: 'AAA', 일본: 'NPB 2군', 대만: 'CPBL', 호주: 'ABL' };
export const SCOUT_SD = [9, 6, 3, 0]; // 스카우팅 단계별 능력치 오차 표준편차

/** 외국인 후보 1명 생성 (시장 전용, 소속 없음) */
export function generateForeignCandidate(state, rng, { pos, asia = false, used } = {}) {
  const quality = asia ? rng.normal(1, 3) : rng.normal(5, 3.5);
  const p = generateAgedPlayer(rng, { pos, quality, foreign: true, used, age: rng.int(asia ? 22 : 25, asia ? 30 : 34) });
  if (asia) { p.nationality = rng.pick(ASIA_NATIONS); p.asia = true; }
  p.teamId = null;
  p.squad = '2군';
  p.scoutSeed = rng.int(1, 2147483646); // 스카우팅 오차용 고정 시드 (선수 id는 생성 시각을 포함해 재현성이 없음)
  p.adaptability = Math.round(clamp(rng.normal(asia ? 62 : 55, 13), 20, 95));
  p.serviceYears = 0; p.faService = 0;
  p.lastLeague = makeLeagueLine(rng, p);
  const r = rulesOf(state).foreign;
  const cap = asia ? r.asiaMaxUsd : ruleValue(r.newForeignMaxUsd);
  const usd = asia ? 80000 + Math.max(0, p.ovr - 45) * 6000 : 350000 + Math.max(0, p.ovr - 52) * 45000;
  p.askUsd = Math.round(clamp(usd * clamp(rng.normal(1, 0.1), 0.8, 1.25), asia ? 50000 : 250000, cap) / 10000) * 10000;
  p.wantYears = p.age <= 29 && p.ovr >= 62 ? 2 : 1;
  p.ovr = calcOvr(p);
  return p;
}

/** 직전 리그 성적(가상): 능력치에서 파생된 요약 기록 */
function makeLeagueLine(rng, p) {
  const league = LEAGUES[p.nationality] || 'AAA';
  if (p.isPitcher) {
    const era = clamp(5.6 - (p.ovr - 50) * 0.09 + rng.normal(0, 0.45), 1.6, 7.5);
    const ip = p.pos === 'SP' ? rng.int(90, 160) : rng.int(35, 70);
    return { league, season: null, era: Math.round(era * 100) / 100, ip, so: Math.round(ip * clamp(0.7 + (p.pitch.stuff - 50) * 0.012, 0.4, 1.4)) };
  }
  const avg = clamp(0.255 + (p.bat.contact - 55) * 0.0025 + rng.normal(0, 0.015), 0.19, 0.36);
  const hr = Math.round(clamp(12 + (p.bat.power - 55) * 0.8 + rng.normal(0, 4), 0, 45));
  return { league, season: null, avg: Math.round(avg * 1000) / 1000, hr, ops: Math.round((avg * 2.6 + hr * 0.004 + 0.05) * 1000) / 1000 };
}

/** 오프시즌 외국인 후보 풀 생성: 선발 투수 위주 + 타자 + 아시아쿼터 */
export function buildForeignPool(state, rng) {
  const used = new Set(Object.values(state.players).map(p => p.name));
  const pool = [];
  const plan = [...Array(9).fill('SP'), 'RP', 'RP', 'RP', '1B', '3B', 'LF', 'RF', 'CF', 'SS', '1B', 'RF'];
  for (const pos of plan) pool.push(generateForeignCandidate(state, rng, { pos, used }));
  for (const pos of ['SP', 'RP', 'RP', 'SS', 'CF', '2B']) pool.push(generateForeignCandidate(state, rng, { pos, asia: true, used }));
  const season = state.year;
  for (const p of pool) { p.lastLeague.season = season; state.players[p.id] = p; }
  return pool.map(p => p.id);
}

function hashNoise(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  // [-1, 1] 근사 정규: 균등 3개 합
  const u = k => (((h >>> k) & 1023) / 1023);
  return (u(0) + u(10) + u(20) - 1.5) / 0.5;
}

/** 스카우팅 단계: 사용자 구단은 직접 올린 단계, AI 구단은 재정 규모에 따른 기본 단계. KBO 경력 선수는 모두에게 공개(3) */
export function scoutLevel(state, p, teamId) {
  if (p.kboExperience) return 3;
  if (humanGM(state, teamId)) return state.market?.scouting?.[p.id] || 0;
  const t = state.teams.find(x => x.id === teamId);
  return t?.wealth === 'HIGH' ? 2 : 1;
}

/** 구단이 인식하는 능력(OVR 추정치와 범위) */
export function scoutedOvr(state, p, teamId) {
  const lv = scoutLevel(state, p, teamId);
  const sd = SCOUT_SD[lv] * analysisMult(state.teams.find(t => t.id === teamId), state); // v0.5: 데이터 분석 시설·팀장
  const est = Math.round(p.ovr + hashNoise(`${p.scoutSeed ?? p.id}|${teamId}`) * sd);
  return { level: lv, est, lo: est - Math.round(sd * 1.3), hi: est + Math.round(sd * 1.3), exact: sd === 0 };
}
/** 개별 능력치 추정 (스카우팅 화면) */
export function scoutedRating(state, p, teamId, key, value) {
  const sd = SCOUT_SD[scoutLevel(state, p, teamId)] * analysisMult(state.teams.find(t => t.id === teamId), state);
  return Math.round(clamp(value + hashNoise(`${p.scoutSeed ?? p.id}|${teamId}|${key}`) * sd, 20, 99));
}

/** 외국인 보유 현황 */
export function foreignSlots(state, teamId) {
  const r = rulesOf(state).foreign;
  const t = state.teams.find(x => x.id === teamId);
  const ps = t.roster.map(id => state.players[id]).filter(p => p && p.foreign && !p.retired);
  const asia = ps.filter(p => p.asia).length, regular = ps.length - asia;
  return { regular, asia, maxRegular: r.maxForeign, maxAsia: r.maxAsia, openRegular: r.maxForeign - regular, openAsia: r.maxAsia - asia };
}

export function canAddForeign(state, teamId, p) {
  const s = foreignSlots(state, teamId);
  return p.asia ? s.openAsia > 0 : s.openRegular > 0;
}

/** 달러 → 만원 */
export function usdToManwon(state, usd) { return roundMoney(usd * ruleValue(rulesOf(state).foreign.usdToManwon)); }

/** 외국인 계약 금액 검증 (아시아쿼터 상한·재계약 인상 상한, 신규 외국인 상한) */
export function validateForeignOffer(state, p, usd, { renewalFrom = null } = {}) {
  const r = rulesOf(state).foreign;
  const errors = [];
  if (p.asia) {
    if (renewalFrom != null) { if (usd > renewalFrom + r.asiaRaiseUsd) errors.push(`아시아쿼터 재계약 인상 상한(연 ${r.asiaRaiseUsd.toLocaleString()}달러)을 넘습니다.`); }
    else if (usd > r.asiaMaxUsd) errors.push(`아시아쿼터 신규 계약 상한(${r.asiaMaxUsd.toLocaleString()}달러)을 넘습니다.`);
  } else if (renewalFrom == null && usd > ruleValue(r.newForeignMaxUsd)) errors.push(`신규 외국인 계약 상한(${ruleValue(r.newForeignMaxUsd).toLocaleString()}달러, 게임 기본 규칙)을 넘습니다.`);
  return errors;
}

/** 첫 시즌 적응 패널티: 적응력이 낮을수록 시즌 초반 컨디션 목표치가 낮고, 시즌이 진행되며 사라진다 */
export function adaptationPenalty(state, p) {
  if (!p.adapt || p.adapt.year !== state.year || state.phase !== 'regular') return 0;
  const prog = (state.dayIndex || 0) / Math.max(1, state.schedule?.length || 144);
  return Math.max(0, p.adapt.pen * (1 - prog * 1.6));
}
