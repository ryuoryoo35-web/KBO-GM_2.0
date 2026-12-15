// 아마추어 스카우팅 · 평가
// - 구단마다 스카우트 3명(타격·투수·수비·잠재력·신체·부상 평가 능력, 정확도, 담당 지역)이 있다.
// - 보고서는 '참값 + 오차'로 만들어진다. 오차 방향은 (구단·선수·항목)마다 고정된 결정적 값이고,
//   크기는 조사 단계가 오를수록, 스카우트 능력이 좋을수록 줄어든다 → 다시 봐도 결과가 흔들리지 않고, 더 조사하면 참값에 가까워진다.
// - 돈(스카우팅 예산)은 정확도와 발견 범위만 높인다. 선수 재능 자체는 바꾸지 않는다.
import { clamp } from '../core/rng.js';
import { ruleValue, DEFAULT_RULES } from '../data/league-rules.js';
import { FAMILY_NAMES, GIVEN_NAMES } from '../data/names.js';
import { REGIONS, AMATEUR_TYPES, DEV_TYPES } from '../data/amateur.js';
import { hashNormal, hash01, ratingOf, entryType, eligibility, HIT_POT_KEYS, PIT_POT_KEYS } from './amateur.js';
import { charge } from './contracts.js';
import { scoutMult, discoveryMult } from '../core/club.js';
import { stableKey } from './player.js';

export const SCOUT_LEVELS = ['미발견', '기본 정보', '관찰', '집중 관찰', '정밀 분석'];
// 단계별 오차 표준편차(능력치 단위): cur 현재 능력, pot 잠재 능력
export const LEVEL_SD = [null, { cur: 8, pot: 12 }, { cur: 5.5, pot: 8.5 }, { cur: 3.5, pot: 6 }, { cur: 2, pot: 3.8 }];
export const SCOUT_ACTIONS = {
  observe: { label: '선수 관찰', max: 2 },
  focus: { label: '집중 스카우팅', max: 3 },
  analysis: { label: '추가 분석(정밀)', max: 4, need: 3 },
  final: { label: '드래프트 직전 최종 평가', max: 3 },
  region: { label: '지역 스카우팅' }
};
const devRules = state => state.rules?.development || DEFAULT_RULES.development;
export const scoutCost = (state, action) => ruleValue(devRules(state).scoutCosts)[action];

function makeScout(rng, i) {
  const r = (m = 50) => Math.round(clamp(rng.normal(m, 11), 20, 80));
  return { id: `S${i}`, name: rng.pick(FAMILY_NAMES) + rng.pick(GIVEN_NAMES), hitting: r(), pitching: r(), fielding: r(), potential: r(), physical: r(), injury: r(), accuracy: r(), region: rng.pick(REGIONS) };
}

/** 구단 스카우트·스카우팅 데이터 초기화 (재정 수준에 따라 평균 능력 약간 차이) */
export function initTeamScouting(state, team, rng) {
  if (!team.scouts) {
    team.scouts = [0, 1, 2].map(i => makeScout(rng, `${team.id}-${i + 1}`));
    const bump = team.wealth === 'HIGH' ? 4 : team.wealth === 'LOW' ? -4 : 0;
    for (const s of team.scouts) for (const k of ['hitting', 'pitching', 'fielding', 'potential', 'physical', 'injury', 'accuracy']) s[k] = clamp(s[k] + bump, 20, 80);
  }
  resetScoutingYear(state, team);
}
export function resetScoutingYear(state, team) {
  const year = state.year;
  if (team.scouting?.year === year) return team.scouting;
  const keep = team.scouting?.reports || {};
  // 지난해 보고서는 아직 아마추어로 남은 선수만 한 단계 낮춰 유지(정보가 오래됨)
  const reports = {};
  for (const [id, r] of Object.entries(keep)) if (state.amateurs?.[id]) reports[id] = { ...r, level: Math.max(1, r.level - 1) };
  // v0.5: 구단 예산 배분의 스카우트 예산이 있으면 그 금액을 쓴다
  const clubBudget = team.club?.budgets?.[year]?.scouting;
  team.scouting = { year, budget: clubBudget ?? ruleValue(devRules(state).scoutBudgetByWealth)[team.wealth || 'MID'], spent: 0, reports, regions: {}, log: [] };
  return team.scouting;
}

/** 평가 영역별 스카우트 능력: 가장 잘하는 스카우트의 해당 능력과 정확도를 합산 (20~80) */
export function scoutSkill(team, domain) {
  const best = Math.max(...(team.scouts || []).map(s => s[domain] * 0.65 + s.accuracy * 0.35));
  return Number.isFinite(best) ? best : 50;
}
/** 오차 배율: 능력 20 → 1.35, 50 → 1.0, 80 → 0.65 */
export const skillFactor = skill => clamp(1.35 - (skill - 20) / 60 * 0.7, 0.6, 1.4);

const domainOf = (p, k) => (k === 'potential' ? 'potential' : k === 'injury' ? 'injury' : ['speed', 'velocity'].includes(k) ? 'physical' : p.isPitcher ? 'pitching' : ['range', 'glove', 'arm'].includes(k) ? 'fielding' : 'hitting');

export const reportOf = (team, id) => team.scouting?.reports?.[id] || null;
export const levelOf = (team, id) => reportOf(team, id)?.level || 0;

/** 표시할 핵심 능력치 */
export const keyList = p => (p.isPitcher ? ['velocity', 'stuff', 'movement', 'control', 'stamina'] : ['contact', 'power', 'eye', 'speed', 'range', 'glove', 'arm']);
const trueRating = (p, k) => (k === 'velocity' ? p.pitch.velocity : ratingOf(p, k));
const truePot = (p, k) => (k === 'velocity' ? (p.potVelo ?? p.pitch.velocity) : (p.potRatings?.[k] ?? Math.max(trueRating(p, k), trueRating(p, k) + (p.potential - p.ovr))));

/**
 * teamKey 구단의 추정치. level: 조사 단계(1~4). 반환값은 모두 '추정'이며 참값이 아니다.
 * teamKey 'LEAGUE' 는 리그 전체 평판(예상 지명 순위 계산용)
 */
export function estimate(state, team, p, level = null) {
  const teamKey = team?.id || 'LEAGUE';
  const lv = level ?? (team ? levelOf(team, p.id) : 2);
  if (!lv) return null;
  const base = LEVEL_SD[lv];
  // 유형별 평가 불확실성: 얼리드래프트(대학 기록이 짧음)는 잠재력 오차가 크다 (AMATEUR_TYPES[].scoutSd)
  const tSd = p.amateur ? (AMATEUR_TYPES[p.amateur.amateurCareerType]?.scoutSd ?? 1) : 1;
  const sd = tSd === 1 ? base : { cur: base.cur * (1 + (tSd - 1) * 0.4), pot: base.pot * tSd };
  // v0.5: 스카우트 시설·스카우트 팀장이 오차를 줄인다
  const fac = team ? scoutMult(team, state) : 1;
  const f = k => (team ? skillFactor(scoutSkill(team, domainOf(p, k))) * fac : 1);
  const z = k => hashNormal(stableKey(p), teamKey, k); // v0.9: id(생성 시각 포함) 대신 결정적 키
  const unit = k => (k === 'velocity' ? 0.35 : 1);
  const cur = {}, pot = {};
  for (const k of keyList(p)) {
    cur[k] = Math.round(clamp(trueRating(p, k) + z(k) * sd.cur * f(k) * unit(k), k === 'velocity' ? 120 : 1, k === 'velocity' ? 165 : 99));
    pot[k] = Math.round(clamp(Math.max(cur[k], truePot(p, k) + z(`${k}:pot`) * sd.pot * f('potential') * unit(k)), k === 'velocity' ? 120 : 1, k === 'velocity' ? 165 : 99));
  }
  const ovr = Math.round(clamp(p.ovr + z('ovr') * sd.cur * f(p.isPitcher ? 'stuff' : 'contact') * 0.8, 15, 99));
  const potential = Math.round(clamp(Math.max(ovr, p.potential + z('pot') * sd.pot * f('potential')), 20, 99));
  const injuryRisk = lv >= 2 ? Math.round(clamp(p.injuryProne + (p.injuryHistory?.length || 0) * 6 - (p.durability - 55) * 0.4 + z('inj') * (lv >= 4 ? 4 : 10) * f('injury'), 1, 99)) : null;
  // 성장 가능성: 성장 속도·성장 유형을 얼마나 읽어내는가 (단계가 낮으면 '불확실')
  const growthTrue = (p.growth?.rate ?? 1) * 50 + Math.max(0, p.potential - p.ovr) * 0.8;
  const growth = lv >= 2 ? Math.round(clamp(growthTrue + z('growth') * (lv >= 4 ? 4 : lv === 3 ? 7 : 11) * f('potential'), 1, 99)) : null;
  const devTypeSeen = lv >= 4 || (lv >= 3 && hash01(p.scoutSeed, teamKey, 'dt') < 0.6) ? p.devType : null;
  return { level: lv, ovr, potential, cur, pot, injuryRisk, growth, devType: devTypeSeen, uncertainty: sd.pot * f('potential') };
}

/**
 * v0.9: 구단이 "아는" 잠재력 — AI 판단(트레이드·방출·육성·FA)과 화면 정렬에 숨은 실제 잠재력 대신 쓴다.
 * estimate() 의 잠재력 계산과 같은 식·같은 해시 오차(구단별로 고정, 난수 소모 없음):
 * 자기 구단 선수는 3단계(가까이서 지켜봄), 다른 구단·FA 선수는 그 구단의 조사 단계(최소 2단계) 정확도.
 * 현재 능력(OVR)은 경기 기록으로 드러나므로 그대로 쓴다.
 */
export function perceivedPotential(state, teamId, p) {
  if (p.potential == null) return p.ovr;
  const team = teamId ? state.teams.find(t => t.id === teamId) : null;
  const lv = team && p.teamId === teamId ? Math.max(3, levelOf(team, p.id)) : Math.max(2, team ? levelOf(team, p.id) : 2);
  const tSd = p.amateur ? (AMATEUR_TYPES[p.amateur.amateurCareerType]?.scoutSd ?? 1) : 1;
  const sd = LEVEL_SD[lv].pot * tSd * (team ? skillFactor(scoutSkill(team, 'potential')) * scoutMult(team, state) : 1);
  return Math.round(clamp(Math.max(p.ovr, p.potential + hashNormal(stableKey(p), team?.id || 'LEAGUE', 'pot') * sd), 20, 99));
}

export const gradeOf = v => (v >= 75 ? 'S' : v >= 68 ? 'A' : v >= 61 ? 'B' : v >= 54 ? 'C' : 'D');
const KEY_KO = { velocity: '구속', stuff: '구위', movement: '무브먼트', control: '제구', stamina: '체력', contact: '컨택', power: '파워', eye: '선구안', speed: '주력', range: '수비 범위', glove: '포구', arm: '송구', avoidK: '삼진 억제', gap: '갭 파워' };
export { KEY_KO };

/** 프로 적응 가능성 (성격·나이·아마추어 수준 기반 추정) */
function adaptability(p) {
  const pers = { 성실: 8, 리더: 6, 침착: 6, 승부욕: 3, 평범: 0, 자유분방: -3, 예민: -6, 까다로움: -5 }[p.personality] ?? 0;
  const lvl = { high_school: -4, college: 4, independent: 2, international: 0 }[p.amateur?.level] ?? 0;
  return clamp(55 + pers + lvl + (p.age - 19) * 1.5, 20, 85);
}

/** 스카우팅 보고서 (화면 표시·AI 판단 공용) */
export function scoutingReport(state, team, p) {
  const est = estimate(state, team, p);
  if (!est) return { level: 0, public: publicInfo(state, p) };
  const keys = keyList(p).filter(k => k !== 'velocity');
  const sorted = keys.slice().sort((a, b) => est.cur[b] - est.cur[a]);
  const potSorted = keys.slice().sort((a, b) => (est.pot[b] - est.cur[b]) - (est.pot[a] - est.cur[a]));
  const strengths = est.level >= 2 ? sorted.slice(0, 2).map(k => KEY_KO[k]) : [];
  if (p.isPitcher && est.level >= 2 && est.cur.velocity >= 148) strengths.unshift(`빠른 공(추정 ${est.cur.velocity}km/h)`);
  const weaknesses = est.level >= 2 ? sorted.slice(-2).reverse().map(k => KEY_KO[k]) : [];
  const posApt = est.level >= 3 ? positionAptitude(p) : null;
  const adapt = est.level >= 3 ? Math.round(adaptability(p) + hashNormal(p.scoutSeed, team?.id, 'adp') * 6) : null;
  const overall = Math.round(est.ovr * 0.4 + est.potential * 0.6);
  return {
    level: est.level, est, strengths, weaknesses, growthUpside: potSorted.slice(0, 2).map(k => KEY_KO[k]),
    injury: est.injuryRisk == null ? '정보 부족' : est.injuryRisk >= 65 ? '높음' : est.injuryRisk >= 45 ? '보통' : '낮음',
    posApt, adaptability: adapt, overall, grade: gradeOf(overall),
    growthLabel: est.growth == null ? '불확실' : est.growth >= 66 ? '매우 높음' : est.growth >= 56 ? '높음' : est.growth >= 46 ? '보통' : '낮음',
    expectedPick: expectedPick(state, p),
    confidence: Math.round(clamp(100 - est.uncertainty * 6, 5, 95))
  };
}
function positionAptitude(p) {
  if (p.isPitcher) return `선발 ${p.pitch.aptSP >= 60 ? '적합' : '보통'} · 구원 ${p.pitch.aptRP >= 60 ? '적합' : '보통'}`;
  return Object.entries(p.field.positions).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k}(${v >= 0.9 ? '상' : v >= 0.7 ? '중' : '하'})`).join(' · ');
}

/** 누구나 아는 공개 정보 */
export function publicInfo(state, p) {
  const a = p.amateur || {};
  return { name: p.name, age: p.age, pos: p.pos, school: a.schoolName, region: a.region, type: entryType(state, p), bats: p.bats, throws: p.throws, heightCm: p.heightCm, weightKg: p.weightKg };
}

/** 예상 지명 순위: 리그 평판(중립 추정치) 기준 참가자 중 순위 */
export function expectedPick(state, p) {
  const cache = state._consensus;
  if (!cache || cache.year !== state.year || cache.n !== Object.keys(state.amateurs || {}).length) {
    const pool = Object.values(state.amateurs || {}).filter(x => eligibility(state, x).ok);
    const val = x => { const e = estimate(state, null, x, 2); return e.ovr * 0.35 + e.potential * 0.65 - Math.max(0, x.age - 21) * 0.8; };
    const ranked = pool.map(x => [x.id, val(x)]).sort((a, b) => b[1] - a[1]);
    Object.defineProperty(state, '_consensus', { value: { year: state.year, n: Object.keys(state.amateurs || {}).length, rank: Object.fromEntries(ranked.map(([id], i) => [id, i + 1])) }, enumerable: false, configurable: true, writable: true });
  }
  return state._consensus.rank[p.id] || null;
}

// ---------------- 스카우팅 활동 ----------------

function spend(state, team, action, note) {
  const sc = team.scouting;
  const cost = scoutCost(state, action);
  if (sc.spent + cost > sc.budget) throw new Error(`스카우팅 예산이 부족합니다 (남은 예산 ${(sc.budget - sc.spent).toLocaleString()}만원, 필요 ${cost.toLocaleString()}만원).`);
  sc.spent += cost;
  charge(state, team.id, 'scouting', cost, note, { year: state.year });
  sc.log.unshift({ date: state.schedule?.[state.dayIndex]?.date || `${state.year} 오프시즌`, action, note, cost });
  if (sc.log.length > 60) sc.log.length = 60;
  return cost;
}
const discover = (team, id, level = 1) => { const r = team.scouting.reports; r[id] = { level: Math.max(level, r[id]?.level || 0) }; return r[id]; };

/** 개별 선수 조사 (observe/focus/analysis/final) */
export function scoutAmateur(state, teamId, aid, action = 'observe') {
  const team = state.teams.find(t => t.id === teamId);
  const p = state.amateurs?.[aid];
  if (!p) throw new Error('아마추어 선수를 찾을 수 없습니다.');
  const def = SCOUT_ACTIONS[action];
  if (!def || action === 'region') throw new Error('알 수 없는 스카우팅 활동입니다.');
  resetScoutingYear(state, team);
  const cur = levelOf(team, aid);
  if (def.need && cur < def.need) throw new Error(`${def.label}은(는) ${SCOUT_LEVELS[def.need]} 단계 이후 가능합니다.`);
  if (action === 'final') {
    const d = state.draft;
    if (!d || d.year !== state.year || d.status !== 'upcoming' || daysToDraft(state) > 21) throw new Error('최종 평가는 드래프트 3주 전부터 할 수 있습니다.');
    if (!eligibility(state, p).ok) throw new Error('드래프트 참가 선수만 최종 평가할 수 있습니다.');
  }
  if (cur >= def.max) throw new Error(`이미 ${SCOUT_LEVELS[cur]} 단계입니다. 더 높은 단계 조사가 필요합니다.`);
  spend(state, team, action, `${p.name} ${def.label}`);
  const r = discover(team, aid, cur + 1);
  return r.level;
}

/** 지역 스카우팅: 해당 지역 선수 발견 확률 ↑ (주목도가 낮은 숨은 선수 발견). 발견 수는 운·스카우트 능력에 따라 다름 */
export function scoutRegion(state, teamId, region, rng) {
  const team = state.teams.find(t => t.id === teamId);
  if (!REGIONS.includes(region)) throw new Error('알 수 없는 지역입니다.');
  resetScoutingYear(state, team);
  spend(state, team, 'region', `${region} 지역 스카우팅`);
  team.scouting.regions[region] = (team.scouting.regions[region] || 0) + 1;
  const local = team.scouts.some(s => s.region === region) ? 1.25 : 1;
  const skill = skillFactor(scoutSkill(team, 'potential'));
  const found = [];
  const cands = Object.values(state.amateurs).filter(p => p.amateur.region === region && p.amateur.status === 'active' && !levelOf(team, p.id));
  for (const p of cands) {
    const elig = eligibility(state, p).ok || (p.amateur.level === 'high_school' && p.amateur.grade === 2) || (p.amateur.level === 'college' && p.amateur.grade >= 2) || p.amateur.level === 'junior_college';
    const pr = clamp((0.25 + p.amateur.visibility * 0.5) * local / skill * (elig ? 1 : 0.4) * discoveryMult(team, state), 0.02, 0.9);
    const roll = rng ? rng.next() : hash01(p.scoutSeed, teamId, region, team.scouting.regions[region]);
    if (roll < pr) { discover(team, p.id, 1); found.push(p.id); }
  }
  return found;
}

/** 자동 발견: 주목도가 높은 선수는 모든 구단이 기본 정보를 안다 (시즌 시작 시) */
export function autoDiscover(state, team) {
  resetScoutingYear(state, team);
  for (const p of Object.values(state.amateurs || {})) {
    if (p.amateur.status !== 'active') continue;
    const v = p.amateur.visibility;
    const local = team.scouts.some(s => s.region === p.amateur.region) ? 0.12 : 0;
    if (v >= 0.55 || hash01(p.scoutSeed, team.id, state.year, 'auto') < v * 0.6 + local) discover(team, p.id, v >= 0.8 ? 2 : 1);
  }
}

export function daysToDraft(state) {
  const d = state.draft;
  if (!d || state.phase !== 'regular') return 999;
  const idx = state.schedule.findIndex(x => x.date >= d.date);
  return idx < 0 ? 999 : Math.max(0, idx - state.dayIndex);
}

/**
 * AI 주간 스카우팅: 시즌 초 지역 스카우팅 → 상위 후보 관찰 → 집중 → 정밀 분석 순서로 예산을 나눠 쓴다.
 * 예산이 많을수록 정확도·발견 범위가 넓어지지만 선수 재능을 바꾸지는 않는다.
 */
export function aiScoutingWeek(state, team, rng, valueFn) {
  resetScoutingYear(state, team);
  const sc = team.scouting;
  const left = () => sc.budget - sc.spent;
  const weeksLeft = Math.max(1, Math.ceil(daysToDraft(state) / 6));
  let allowance = left() / weeksLeft * (0.8 + rng.next() * 0.4);
  const tryDo = fn => { try { const before = sc.spent; fn(); allowance -= sc.spent - before; return true; } catch { return false; } };
  // 지역 스카우팅: 시즌 전반에 1~3회
  if (Object.keys(sc.regions).length < 3 && rng.chance(0.5) && allowance >= scoutCost(state, 'region')) tryDo(() => scoutRegion(state, team.id, rng.pick(REGIONS), rng));
  const pool = Object.values(state.amateurs).filter(p => levelOf(team, p.id) && eligibility(state, p).ok);
  const ranked = pool.map(p => ({ p, v: valueFn(p) })).sort((a, b) => b.v - a.v);
  for (const { p } of ranked.slice(0, 40)) {
    if (allowance <= 0) break;
    const lv = levelOf(team, p.id);
    const rank = ranked.findIndex(x => x.p === p);
    const action = lv < 2 ? 'observe' : lv < 3 && rank < 20 ? 'focus' : lv === 3 && rank < 6 ? 'analysis' : null;
    if (action && allowance >= scoutCost(state, action)) tryDo(() => scoutAmateur(state, team.id, p.id, action));
  }
}
export { DEV_TYPES, AMATEUR_TYPES, HIT_POT_KEYS, PIT_POT_KEYS };
