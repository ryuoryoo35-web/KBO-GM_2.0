// v0.5 구단 재정 · 프런트 운영: 시즌 흐름 연결(일일 정산·포스트시즌·시즌 마감·새 회계 연도)과 사용자 조작·AI 재정 운영
// - 계산식은 engines/finance.js(순수 함수), 이 파일은 상태 변경과 일정 연결을 맡는다.
// - 난수를 쓰지 않는다(스폰서 제안·코치 후보는 구단·연도·순번 해시로 결정) → 경기·프런트 난수 스트림과 무관, 같은 진행이면 같은 결과.
// - 모든 구단(AI 포함)이 같은 규칙: 현금·신용 한도·구단주 승인 범위 안에서만 쓴다.
import { humanGM } from './control.js';
import { clamp } from './rng.js';
import { FINANCE_RULES, FACILITY_TYPES, FACILITY_KEYS, FACILITY_MAX, OWNER_TYPES, BUDGET_KEYS, BUDGET_KO, SPONSOR_NAMES, INCOME_CATS, EXPENSE_CATS } from '../data/finance-rules.js';
import { FAMILY_NAMES, GIVEN_NAMES } from '../data/names.js';
import { getStadium } from '../data/stadiums.js';
import { capFor } from '../data/league-rules.js';
import {
  int, fr, post, profitOf, sumObj, splitInt, facilityLevel, upgradeCost, maintenanceOf, facilityEffects, playerFame, starPower, isRival,
  computeAttendance, ticketRevenue, merchPerGame, merchMonthly, sponsorAppeal, broadcastShares, postseasonDistribution, travelCost,
  dailyTeamCosts, debtOf, creditLimit, monthlyInterest, budgetUsage, fiscalYear, spendingRoom, econIndex
} from '../engines/finance.js';
import { WEALTH_BUDGET, rulesOf, totalPayroll, financeSummary, roundMoney } from '../engines/contracts.js';
import { ROLE_DEFS } from '../data/manager-data.js';
import { marketFor, hirePerson, roleRating, setStaffSyncHook, aiFillVacancies, askSalary } from './coaching.js';

// v0.6: 직책은 data/manager-data.js ROLE_DEFS (배터리코치·2군 투수/타격코치 추가, 트레이너 팀장 → 재활·컨디셔닝 코치)
export const STAFF_ROLES = Object.fromEntries(Object.entries(ROLE_DEFS).map(([k, v]) => [k, { label: v.label, base: v.base }]));
export const STAFF_KEYS = Object.keys(STAFF_ROLES);
/** 보직 기준 연봉(설정값 staffSalary.base) */
const roleBase = (state, role) => fr(state, 'staffSalary.base')[role] ?? STAFF_ROLES[role].base;
const staffBaseSum = state => STAFF_KEYS.reduce((a, r) => a + roleBase(state, r), 0);
export const OWNER_GOAL_KO = {
  rank: '정규시즌 순위', postseason: '포스트시즌 진출', champion: '한국시리즈 우승', profit: '흑자 운영', payroll: '선수단 예산 준수',
  prospects: '유망주 1군 기용', attendance: '관중 증가', deficit: '적자 축소'
};
export const GM_STATUS_KO = { secure: '안정', watch: '주시', warning: '해임 경고', fired: '해임' };

const team = (state, id) => state.teams.find(t => t.id === id);
function h01(...parts) {
  let h = 2166136261;
  for (const ch of parts.join('|')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
const pickH = (arr, ...k) => arr[Math.floor(h01(...k) * arr.length) % arr.length];
const staffSalary = (role, rating, state = null) => roundMoney(roleBase(state, role) * Math.pow(2, (rating - 50) / fr(state, 'staffSalary.doublingPoints')));
const winPct = r => (r.w + r.l ? r.w / (r.w + r.l) : 0.5);

// ---------------- 초기화 ----------------
const OWNER_BY_STRATEGY = { contend: ['win_now', 'star'], balanced: ['stable', 'star'], rebuild: ['long_term', 'youth'], develop: ['youth', 'long_term'], frugal: ['stable', 'stable'] };
const STADIUM_LEVEL = { gocheok: 4, jamsil: 3, suwon: 3, munhak: 3, daejeon: 5, daegu: 4, gwangju: 4, sajik: 2, changwon: 4 };

function makeStaff(state, t, role, rating, year, { years = null } = {}) {
  return {
    id: `ST-${t.id}-${role}-${year}-${Math.floor(h01(t.id, role, year, rating) * 1e6)}`,
    role, name: pickH(FAMILY_NAMES, t.id, role, year, 'f') + pickH(GIVEN_NAMES, t.id, role, year, 'g'),
    rating: Math.round(rating), salary: staffSalary(role, rating, state), startYear: year,
    endYear: year + (years ?? 1 + Math.floor(h01(t.id, role, year, 'y') * 3)) - 1
  };
}

/** 구단 재정 데이터 생성 (새 게임 · v6 세이브 변환 공용). 기존 코치 능력치·시설 값과 같은 효과가 나도록 변환한다 */
export function initClub(state, t) {
  if (t.club) return t.club;
  const year = state.phase === 'offseason' ? state.year + 1 : state.year;
  const wealth = t.wealth || 'MID';
  const ownerType = pickH(OWNER_BY_STRATEGY[t.strategy] || ['stable'], t.id, 'owner');
  const lv = v => clamp(Math.round(1 + ((v ?? 50) - 30) / 10), 1, 5);
  const fac = t.facilities || {};
  const wl = wealth === 'HIGH' ? 4 : wealth === 'LOW' ? 2 : 3;
  const co = t.coaches || { hitting: 50, pitching: 50, fielding: 50, development: 50 };
  const ratings = { manager: 50, head: co.development, pitching: co.pitching, hitting: co.hitting, fielding: co.fielding, running: co.fielding, battery: co.fielding, farm: co.development, farmPitching: co.pitching, farmHitting: co.hitting, scout: 50, data: 50, trainer: 50 };
  t.club = {
    cash: fr(state, 'startCash')[wealth] ?? 1000000,
    market: fr(state, 'market')[t.city] ?? 1,
    popularity: t.legacy ?? 55,
    fanSatisfaction: 55,
    brand: t.legacy ?? 55,
    sponsorTrust: 60,
    marketingPower: 0,
    ticket: { price: fr(state, 'ticket.basePrice'), history: [] },
    budgets: {},
    loans: [], loanSeq: 0,
    sponsors: [], sponsorOffers: [], sponsorHistory: [],
    facilities: { stadium: STADIUM_LEVEL[t.stadium] ?? 3, indoor: lv(fac.training), outdoor: lv(fac.training), weight: lv(fac.training), medical: lv(fac.medical), farm: lv(fac.training), data: wl, scout: wl },
    facilityHistory: [],
    staff: STAFF_KEYS.map(role => makeStaff(state, t, role, ratings[role], year)),
    staffHistory: [],
    owner: { type: ownerType, trust: 60, goals: [], history: [], lowYears: 0, gmStatus: 'secure' },
    books: {}, ledger: [], history: [],
    season: null,
    openedYear: year, closedThrough: year - 1,
    lastCity: t.city
  };
  // 모기업 스폰서(주 스폰서)
  t.club.sponsors.push(parentSponsor(state, t, year));
  // 일반 스폰서: 시작 시점 기존 계약 2~3건
  const n = 2 + Math.floor(h01(t.id, 'spn') * 2);
  for (let i = 0; i < n; i++) {
    const o = makeSponsorOffer(state, t, year, `init${i}`);
    o.endYear = year + Math.floor(h01(t.id, 'spe', i) * 3);
    o.years = o.endYear - year + 1;
    t.club.sponsors.push({ ...o, startYear: year, status: 'active' });
  }
  t.club.budgets[year] = defaultBudget(state, t, year);
  t.club.owner.goals = makeOwnerGoals(state, t, year);
  syncStaffEffects(t);
  syncLegacyFacilities(t);
  startSeasonTracker(state, t);
  return t.club;
}
export function initClubs(state) {
  state.rules ||= {};
  state.rules.finance ||= JSON.parse(JSON.stringify(FINANCE_RULES));
  for (const t of state.teams) initClub(state, t);
  return state;
}

/** 코치진 능력 → 기존 성장 모델의 team.coaches (v0.4까지와 같은 경로로 성장에 반영) */
export function syncStaffEffects(t) {
  const st = {};
  for (const s of t.club.staff) st[s.role] = s.rating;
  for (const r of ['hitting', 'pitching', 'fielding', 'running', 'farm', 'head']) st[r] ??= 35;
  const mgr = ((st.manager ?? 50) - 50) * 0.1;
  t.coaches = {
    hitting: Math.round(clamp((st.hitting ?? 50) + mgr, 20, 80)),
    pitching: Math.round(clamp((st.pitching ?? 50) + mgr, 20, 80)),
    fielding: Math.round(clamp(((st.fielding ?? 50) * 2 + (st.running ?? 50)) / 3 + mgr, 20, 80)),
    development: Math.round(clamp(((st.farm ?? 50) + (st.head ?? 50)) / 2 + mgr, 20, 80))
  };
}
setStaffSyncHook(t => syncStaffEffects(t));
/** 시설 레벨 → v0.4 표시용 시설 수치(20~80) */
export function syncLegacyFacilities(t) {
  const f = t.club.facilities;
  t.facilities = { training: Math.round(clamp(50 + ((f.indoor + f.outdoor + f.weight) / 3 - 3) * 10, 20, 80)), medical: Math.round(clamp(50 + (f.medical - 3) * 10, 20, 80)) };
}
export const staffOf = (t, role) => t.club?.staff.find(s => s.role === role) || null;
const staffRating = (t, role) => staffOf(t, role)?.rating ?? (t?.club ? 35 : 50); // v0.6: 공석이면 '코치 없음' 수준
/** 트레이너 팀장 + 의료 시설: 부상 위험 배율 / 회복 속도 배율 */
export const injuryMult = (t, state = null) => (t?.club ? clamp(facilityEffects.injuryRisk(t, state) * (1 - (staffRating(t, 'trainer') - 50) * 0.003), 0.7, 1.3) : 1);
export const healMult = (t, state = null) => (t?.club ? clamp(facilityEffects.healSpeed(t, state) * (1 + (staffRating(t, 'trainer') - 50) * 0.003), 0.75, 1.3) : 1);
/** 데이터 분석 시설 + 데이터 팀장: 외국인·정밀 분석 오차 배율 */
export const analysisMult = (t, state = null) => (t?.club ? clamp(facilityEffects.analysisError(t, state) * (1 - (staffRating(t, 'data') - 50) * 0.004), 0.6, 1.4) : 1);
/** 스카우트 시설 + 스카우트 팀장: 아마추어 평가 오차 배율 / 지역 발견 배율 */
export const scoutMult = (t, state = null) => (t?.club ? clamp(facilityEffects.scoutError(t, state) * (1 - (staffRating(t, 'scout') - 50) * 0.004), 0.6, 1.4) : 1);
export const discoveryMult = (t, state = null) => (t?.club ? clamp(facilityEffects.discovery(t, state) * (1 + (staffRating(t, 'scout') - 50) * 0.004), 0.6, 1.5) : 1);

// ---------------- 예산 ----------------
const MEAN_SPLIT = (() => { const o = {}; for (const k of BUDGET_KEYS) o[k] = Object.values(OWNER_TYPES).reduce((a, x) => a + x.split[k], 0) / Object.keys(OWNER_TYPES).length; return o; })();
export const emphasis = (t, k) => OWNER_TYPES[t.club.owner.type].split[k] / MEAN_SPLIT[k];
export const staffPayroll = t => t.club.staff.reduce((a, s) => a + s.salary, 0) + fr(null, 'staff.assistants');
/** 직전 시즌 기준 예상 매출 */
export function expectedIncome(state, t) {
  const last = t.club.history.at(-1);
  if (last) return last.income;
  const tk = 72 * getStadium(t.stadium).capacity * 0.74 * t.club.ticket.price / 10000;
  return int(tk + sumObj(Object.fromEntries(t.club.sponsors.filter(s => s.status === 'active').map(s => [s.id, s.annual]))) + fr(state, 'league.mediaPool') / 10 + 700000);
}
/** 재정 건전성 배율(현금·부채) */
export function healthMult(state, t) {
  const inc = Math.max(1, expectedIncome(state, t));
  const r = (t.club.cash - debtOf(t)) / inc;
  return r < -0.2 ? 0.82 : r < 0 ? 0.9 : r < 0.1 ? 0.96 : r > 1.5 ? 1.18 : r > 0.9 ? 1.1 : r > 0.5 ? 1.05 : 1;
}
export const trustMult = t => clamp(0.85 + t.club.owner.trust / 100 * 0.25, 0.85, 1.1);
const OWNER_PLAYER = { win_now: 1.05, star: 1.04, stable: 0.95, youth: 0.96, long_term: 0.97 };
/** 구단주가 승인하는 선수단 예산(샐러리캡 × 재정 규모 계수 × 구단주 성향·신뢰·재정 건전성) */
export function ownerPlayerBudget(state, t, year, { first = false } = {}) {
  const base = capFor(rulesOf(state), year) * (WEALTH_BUDGET[t.wealth] ?? 1);
  if (first) return roundMoney(base);
  return roundMoney(base * (OWNER_PLAYER[t.club.owner.type] ?? 1) * trustMult(t) * healthMult(state, t));
}
/** 기본 예산안(AI 구단의 예산, 사용자 구단의 초기값) */
export function defaultBudget(state, t, year, { first = !t.club.history.length } = {}) {
  const w = t.wealth === 'HIGH' ? 1.15 : t.wealth === 'LOW' ? 0.88 : 1;
  const hm = healthMult(state, t);
  const tight = hm < 0.95, rich = hm > 1.02; // 현금 여유가 큰 구단은 시설·마케팅 투자를 늘린다
  const b = {
    // 이미 계약된 연봉은 줄일 수 없으므로 선수단 예산은 최소한 확정 연봉 총액(+1%)으로 잡는다
    player: Math.max(ownerPlayerBudget(state, t, year, { first }), roundMoney(totalPayroll(state, t.id, year) * 1.01)),
    // 코칭스태프 예산: 보직별 기준 연봉 합 × 재정 규모 × 구단주 성향(현재 인건비를 무조건 따라가지 않음 → 코치 수준이 예산에 맞춰 수렴)
    coaching: roundMoney(Math.max(first ? staffPayroll(t) * 1.02 : 0, staffBaseSum(state) * w * emphasis(t, 'coaching') + fr(state, 'staff.assistants'))),
    scouting: roundMoney(((rulesOf(state).development?.scoutBudgetByWealth?.value || { HIGH: 36000, MID: 30000, LOW: 25000 })[t.wealth || 'MID']) * emphasis(t, 'scouting')),
    development: roundMoney(fr(state, 'investment.developmentRef') * w * emphasis(t, 'development') * (tight ? 0.85 : 1)),
    marketing: roundMoney(fr(state, 'investment.marketingRef') * w * emphasis(t, 'marketing') * (tight ? 0.7 : rich ? 1.2 : 1)),
    // 현금이 목표 보유액(매출의 30%)을 크게 넘으면 초과분의 35%까지 시설 투자에 배정(AI·사용자 기본안 공통)
    facilities: roundMoney(tight || t.club.owner.trust < fr(state, 'owner.facilityBlockTrust') ? 0 : Math.max(fr(state, 'investment.facilitiesRef') * w * emphasis(t, 'facilities') * (rich ? 2.2 : 1), (t.club.cash - debtOf(t) - expectedIncome(state, t) * 0.6) * 0.35)),
    operations: roundMoney(estimateOperations(state, t))
  };
  return b;
}
/** 기타 운영비 예상(프런트 인건비·원정·숙박·식비·훈련·장비·의료·구장·시설 유지·기타·이자) */
export function estimateOperations(state, t) {
  const last = t.club.history.at(-1)?.operations;
  if (last) return last;
  return fr(state, 'staff.frontOffice')[t.wealth || 'MID'] + maintenanceOf(t, state) + 72 * fr(state, 'operations.stadiumPerHomeGame') + 520000;
}
export function budgetOf(t, year) { return t.club?.budgets?.[year] || null; }
/** 구단주 승인 한도(총예산): 예상 매출 + 보유 현금 일부 (신뢰도가 높을수록 여유) */
export function ownerCeiling(state, t, year) {
  const inc = expectedIncome(state, t);
  const reserveUse = Math.max(0, t.club.cash - inc * fr(state, 'owner.reserveRate')) * (0.2 + t.club.owner.trust / 100 * 0.3);
  // 구단주는 최소한 기본 예산안(구단 운영에 필요한 수준)은 승인한다
  const base = sumObj(defaultBudget(state, t, year));
  return roundMoney(Math.max(inc * (0.95 + t.club.owner.trust / 100 * 0.12) + reserveUse, base * 1.02));
}
/** 사용자 예산 변경: 항목별 금액. 구단주 승인 한도·최소 운영 조건을 검증 */
export function setBudget(state, teamId, alloc) {
  const t = team(state, teamId);
  const year = fiscalYear(state);
  const cur = t.club.budgets[year] || defaultBudget(state, t, year);
  const next = { ...cur };
  for (const k of BUDGET_KEYS) if (alloc[k] != null) {
    const v = roundMoney(Number(alloc[k]));
    if (!Number.isFinite(v) || v < 0) throw new Error(`${BUDGET_KO[k]} 금액이 올바르지 않습니다.`);
    next[k] = v;
  }
  const errors = [];
  const total = sumObj(next);
  const ceiling = ownerCeiling(state, t, year);
  if (total > ceiling) errors.push(`총예산 ${total.toLocaleString()}만원이 구단주 승인 한도 ${ceiling.toLocaleString()}만원을 넘습니다.`);
  const ownerMax = roundMoney(Math.max(ownerPlayerBudget(state, t, year) * 1.1, totalPayroll(state, t.id, year) * 1.01));
  if (next.player > ownerMax) errors.push(`선수단 예산은 구단주가 승인한 범위(${ownerMax.toLocaleString()}만원)를 넘을 수 없습니다.`);
  if (next.coaching < staffPayroll(t)) errors.push(`코칭스태프 예산이 현재 계약된 인건비(${staffPayroll(t).toLocaleString()}만원)보다 적습니다.`);
  if (next.facilities > 0 && (t.club.owner.trust < fr(state, 'owner.facilityBlockTrust'))) errors.push('구단주 신뢰도가 낮아 시설 투자 예산이 승인되지 않습니다.');
  const usedFac = t.club.books[year]?.out?.facilityInvest || 0;
  if (next.facilities < usedFac) errors.push('이미 집행한 시설 투자보다 적게 줄일 수 없습니다.');
  if (errors.length) return { ok: false, errors };
  t.club.budgets[year] = next;
  t.club.budgetUserSet = year;
  syncScoutingBudget(state, t);
  return { ok: true, budget: next, total, ceiling };
}
function syncScoutingBudget(state, t) {
  const b = budgetOf(t, state.year);
  if (b && t.scouting && t.scouting.year === state.year) t.scouting.budget = b.scouting;
}
/** 항목별 예산 대비 집행 현황 */
export function budgetStatus(state, t, year = fiscalYear(state)) {
  const b = budgetOf(t, year) || defaultBudget(state, t, year);
  const used = budgetUsage(state, t, year);
  const fs = financeSummary(state, t.id, year);
  used.player = fs.committed;
  const rows = BUDGET_KEYS.map(k => ({ key: k, label: BUDGET_KO[k], budget: b[k], used: int(used[k] || 0), over: Math.max(0, int((used[k] || 0) - b[k])) }));
  return { year, rows, total: sumObj(b), used: rows.reduce((a, r) => a + r.used, 0), overItems: rows.filter(r => r.over > 0) };
}

// ---------------- 부채 ----------------
export function takeLoan(state, teamId, amount, { emergency = false, note = '' } = {}) {
  const t = team(state, teamId);
  const c = t.club;
  const amt = roundMoney(amount);
  if (!(amt > 0)) throw new Error('대출 금액이 올바르지 않습니다.');
  const room = creditLimit(state, t) - debtOf(t);
  if (amt > room) throw new Error(`신용 한도를 넘습니다(남은 한도 ${Math.max(0, room).toLocaleString()}만원).`);
  const rate = emergency ? fr(state, 'debt.emergencyRate') : fr(state, 'debt.bankRate');
  const loan = { id: `L${++c.loanSeq}`, principal: amt, balance: amt, rate, takenYear: fiscalYear(state), termYears: emergency ? 1 : fr(state, 'debt.termYears'), emergency };
  c.loans.push(loan);
  post(state, t, 'loanIn', amt, note || `${emergency ? '긴급 단기 차입' : '은행 대출'} (연 ${(rate * 100).toFixed(1)}%)`);
  return loan;
}
export function repayLoan(state, teamId, loanId, amount = null) {
  const t = team(state, teamId);
  const loan = t.club.loans.find(l => l.id === loanId);
  if (!loan) throw new Error('대출을 찾을 수 없습니다.');
  const amt = int(Math.min(loan.balance, amount ?? loan.balance));
  if (!(amt > 0)) throw new Error('상환 금액이 올바르지 않습니다.');
  if (amt > t.club.cash) throw new Error('보유 현금이 부족합니다.');
  loan.balance -= amt;
  post(state, t, 'loanRepay', amt, `${loan.id} 대출 상환`);
  if (loan.balance <= 0) t.club.loans = t.club.loans.filter(l => l !== loan);
  return amt;
}
function payInterest(state, t, months = 1) {
  let s = 0;
  for (const l of t.club.loans) s += monthlyInterest(l) * months;
  if (s) post(state, t, 'interest', s, '', { log: false });
}
/** 현금 부족 대응: 신용 한도 안에서 긴급 차입, 한도가 없으면 현금 마이너스(지급 지연) 상태로 남는다 */
function cashCheck(state, t) {
  const c = t.club;
  if (c.cash >= 0) return;
  const need = roundMoney(-c.cash + 50000);
  const room = creditLimit(state, t) - debtOf(t);
  if (room > 10000) {
    takeLoan(state, t.id, Math.min(need, Math.floor(room / 100) * 100), { emergency: true, note: '현금 부족 — 긴급 단기 차입' });
    c.cashShortEvents = (c.cashShortEvents || 0) + 1;
  } else c.cashShortEvents = (c.cashShortEvents || 0) + 1;
}

// ---------------- 스폰서 ----------------
/**
 * 모기업 광고(지원) 계약: 매년 1년 단위 갱신. 금액은 기준액에서 직전 시즌 손익을 일부 상쇄하도록 조정된다
 * (흑자면 지원 축소, 적자면 일부 보전 — 게임 가정). 구단주 신뢰도가 낮으면 보전 폭이 줄어 방만 경영은 결국 불이익.
 */
function parentSponsor(state, t, year, prev = null) {
  const base = fr(state, 'parentSponsor')[t.wealth || 'MID'] * econIndex(state, year);
  const own = t.club?.owner;
  const last = t.club?.history?.at(-1);
  let annual = base;
  if (prev && last) {
    // 지난해 지원액에서 출발해, 직전 손익이 '목표 손익'(보유 현금이 매출의 30%로 수렴하도록 하는 값)과 다른 만큼의 60%를 조정한다.
    // 지원을 늘리는 쪽은 구단주 신뢰도에 비례(방만 경영은 보전받지 못함). 기준액의 10~160% 범위.
    const prevS = t.club.sponsors.filter(x => x.tier === 'parent' && x.endYear === year - 1).at(-1)?.annual ?? base;
    const P = k => fr(state, `parentSupport.${k}`);
    const netTarget = -P('cashDrainRate') * (t.club.cash - debtOf(t) - last.income * P('cashTargetRate'));
    let adj = -P('adjustRate') * (last.net - netTarget);
    if (adj > 0) adj *= clamp((own?.trust ?? 60) / 60, 0.3, 1.2);
    annual = clamp(prevS + adj, base * P('minRate'), base * P('maxRate'));
  }
  annual = roundMoney(annual);
  return { id: `SP-${t.id}-parent-${year}`, name: `${t.name.split(' ')[1] || t.name} 모기업`, tier: 'parent', annual, years: 1, startYear: year, endYear: year, perfBonus: roundMoney(annual * 0.03), champBonus: roundMoney(annual * 0.08), status: 'active' };
}
export function makeSponsorOffer(state, t, year, key) {
  const c = t.club;
  const appeal = c ? sponsorAppeal(state, t) : 1;
  const trust = c ? 0.8 + c.sponsorTrust / 100 * 0.4 : 1;
  const annual = roundMoney(fr(state, 'sponsor.baseAnnual') * econIndex(state, year) * appeal * trust * (0.65 + h01(t.id, year, key, 'a') * 0.7));
  const years = 1 + Math.floor(h01(t.id, year, key, 'y') * 3);
  return {
    id: `SP-${t.id}-${year}-${key}`, name: pickH(SPONSOR_NAMES, t.id, year, key, 'n'), tier: 'sub', annual, years, startYear: year, endYear: year + years - 1,
    total: annual * years, perfBonus: roundMoney(annual * (0.05 + h01(t.id, year, key, 'p') * 0.1)), champBonus: roundMoney(annual * (0.15 + h01(t.id, year, key, 'c') * 0.2)), status: 'offer'
  };
}
const activeSponsors = (t, year) => t.club.sponsors.filter(s => s.status === 'active' && s.startYear <= year && s.endYear >= year);
export const sponsorIncome = (t, year) => activeSponsors(t, year).reduce((a, s) => a + s.annual, 0);
/** 새 회계 연도 스폰서 제안 생성: 만료 계약 갱신 제안 + 빈 슬롯 신규 제안 */
function generateSponsorOffers(state, t, year) {
  const c = t.club;
  const slots = fr(state, 'sponsor.slots');
  const subs = activeSponsors(t, year).filter(s => s.tier === 'sub');
  const offers = [];
  for (const s of c.sponsors.filter(x => x.tier === 'sub' && x.status === 'active' && x.endYear === year - 1)) {
    // 갱신 제안: 기존 금액을 기준으로 구단 가치·신뢰 변화를 반영
    const o = makeSponsorOffer(state, t, year, `renew-${s.id}`);
    const annual = roundMoney(s.annual * clamp(o.annual / fr(state, 'sponsor.baseAnnual'), 0.75, 1.3));
    offers.push({ ...o, name: s.name, annual, total: annual * o.years, renewalOf: s.id });
  }
  const open = slots - subs.length;
  for (let i = 0; i < Math.max(0, open) * fr(state, 'sponsor.offersPerSlot'); i++) offers.push(makeSponsorOffer(state, t, year, `n${i}`));
  c.sponsorOffers = offers.filter((o, i, a) => a.findIndex(x => x.name === o.name) === i);
}
export function acceptSponsor(state, teamId, offerId) {
  const t = team(state, teamId);
  const c = t.club;
  const o = c.sponsorOffers.find(x => x.id === offerId);
  if (!o) throw new Error('스폰서 제안을 찾을 수 없습니다.');
  const year = fiscalYear(state);
  if (activeSponsors(t, year).filter(s => s.tier === 'sub').length >= fr(state, 'sponsor.slots')) throw new Error('스폰서 슬롯이 모두 찼습니다.');
  const s = { ...o, status: 'active', startYear: year, endYear: year + o.years - 1 };
  c.sponsors.push(s);
  c.sponsorOffers = c.sponsorOffers.filter(x => x.id !== offerId && x.name !== o.name);
  c.sponsorHistory.push({ year, event: o.renewalOf ? '재계약' : '신규 계약', name: s.name, annual: s.annual, years: s.years, endYear: s.endYear });
  return s;
}
export function declineSponsor(state, teamId, offerId) {
  const t = team(state, teamId);
  const o = t.club.sponsorOffers.find(x => x.id === offerId);
  if (!o) throw new Error('스폰서 제안을 찾을 수 없습니다.');
  t.club.sponsorOffers = t.club.sponsorOffers.filter(x => x.id !== offerId);
  t.club.sponsorHistory.push({ year: fiscalYear(state), event: '제안 거절', name: o.name, annual: o.annual, years: o.years });
}
function autoSponsors(state, t) {
  const c = t.club;
  const year = fiscalYear(state);
  const sorted = c.sponsorOffers.slice().sort((a, b) => (b.annual + b.perfBonus * 0.3) - (a.annual + a.perfBonus * 0.3));
  for (const o of sorted) {
    if (activeSponsors(t, year).filter(s => s.tier === 'sub').length >= fr(state, 'sponsor.slots')) break;
    if (!c.sponsorOffers.some(x => x.id === o.id)) continue;
    acceptSponsor(state, t.id, o.id);
  }
  c.sponsorOffers = [];
}

// ---------------- 시설 ----------------
export function facilityUpgradeCheck(state, t, key) {
  const c = t.club;
  const lv = c.facilities[key];
  const year = fiscalYear(state);
  if (!FACILITY_TYPES[key]) return { ok: false, reason: '알 수 없는 시설입니다.' };
  if (lv >= FACILITY_MAX) return { ok: false, reason: '최고 레벨입니다.' };
  const cost = upgradeCost(key, lv + 1, state);
  if (c.owner.trust < fr(state, 'owner.facilityBlockTrust')) return { ok: false, cost, reason: '구단주 신뢰도가 낮아 시설 투자가 보류되었습니다.' };
  if (c.cash < 0 || c.cash - cost < expectedIncome(state, t) * fr(state, 'owner.reserveRate')) return { ok: false, cost, reason: '보유 현금이 부족합니다(최소 보유 현금 유지).' };
  const b = budgetOf(t, year);
  const used = c.books[year]?.out?.facilityInvest || 0;
  if (b && used + cost > b.facilities) return { ok: false, cost, reason: `시설 투자 예산이 부족합니다(남은 예산 ${(b.facilities - used).toLocaleString()}만원).` };
  if ((c.facilityProjects || []).some(p => p.key === key)) return { ok: false, cost, reason: '이미 공사 중입니다.' };
  return { ok: true, cost };
}
/** 시설 업그레이드: 비용은 즉시 지출, 효과는 다음 시즌 개막부터(공사 기간) */
export function upgradeFacility(state, teamId, key) {
  const t = team(state, teamId);
  const chk = facilityUpgradeCheck(state, t, key);
  if (!chk.ok) throw new Error(chk.reason);
  const c = t.club;
  const to = c.facilities[key] + 1;
  post(state, t, 'facilityInvest', chk.cost, `${FACILITY_TYPES[key].label} ${to}단계 공사`);
  (c.facilityProjects ||= []).push({ key, to, startedYear: fiscalYear(state), cost: chk.cost });
  c.facilityHistory.push({ year: fiscalYear(state), key, from: to - 1, to, cost: chk.cost, event: '공사 착수' });
  return { key, to, cost: chk.cost };
}
function completeFacilityProjects(state, t) {
  const c = t.club;
  for (const p of c.facilityProjects || []) {
    c.facilities[p.key] = p.to;
    c.facilityHistory.push({ year: state.year, key: p.key, from: p.to - 1, to: p.to, cost: p.cost, event: '완공' });
  }
  c.facilityProjects = [];
  syncLegacyFacilities(t);
}

// ---------------- 코칭스태프 ----------------
/** 직책별 영입 후보(v0.6: FA 지도자 시장의 실제 인물). 인물 데이터가 없는 이전 상태면 v0.5 방식(해시 후보) */
export function staffCandidates(state, t, role) {
  if (state.people) return marketFor(state, t, role, { limit: 6 });
  const year = fiscalYear(state);
  const out = [];
  for (let i = 0; i < 3; i++) {
    const r = clamp(Math.round(30 + h01(t.id, role, year, i, 'r') * 36), 25, 78);
    const s = makeStaff(state, t, role, r, year, { years: 1 + Math.floor(h01(t.id, role, year, i, 'y') * 3) });
    s.id = `${s.id}-c${i}`;
    s.name = pickH(FAMILY_NAMES, t.id, role, year, i, 'f') + pickH(GIVEN_NAMES, t.id, role, year, i, 'g');
    out.push(s);
  }
  return out;
}
/** 코치 교체: 기존 계약 잔여 연봉은 해지 보상으로 지급 */
export function hireStaff(state, teamId, role, candidateId, opts = {}) {
  if (state.people) return hirePerson(state, teamId, role, candidateId, opts);
  const t = team(state, teamId);
  const c = t.club;
  const cand = staffCandidates(state, t, role).find(x => x.id === candidateId);
  if (!cand) throw new Error('후보를 찾을 수 없습니다.');
  const year = fiscalYear(state);
  const cur = staffOf(t, role);
  const b = budgetOf(t, year);
  const severance = cur ? roundMoney(cur.salary * Math.max(0, cur.endYear - year + (state.phase === 'offseason' ? 1 : 0.5))) : 0;
  const newPayroll = staffPayroll(t) - (cur?.salary || 0) + cand.salary;
  if (b && newPayroll > b.coaching) throw new Error(`코칭스태프 예산(${b.coaching.toLocaleString()}만원)을 넘습니다.`);
  if (severance > spendingRoom(state, t)) throw new Error('해지 보상금을 낼 자금이 부족합니다.');
  if (severance) post(state, t, 'staff', severance, `${STAFF_ROLES[role].label} ${cur.name} 계약 해지 보상`);
  if (cur) c.staffHistory.push({ year, role, name: cur.name, rating: cur.rating, salary: cur.salary, event: '해임', severance });
  c.staff = c.staff.filter(s => s.role !== role);
  const s = { ...cand, startYear: year, endYear: year + (cand.endYear - cand.startYear) };
  c.staff.push(s);
  c.staffHistory.push({ year, role, name: s.name, rating: s.rating, salary: s.salary, event: '선임', endYear: s.endYear });
  syncStaffEffects(t);
  return s;
}
export function renewStaff(state, teamId, role, years = 2) {
  const t = team(state, teamId);
  const s = staffOf(t, role);
  if (!s) throw new Error('코치를 찾을 수 없습니다.');
  const year = fiscalYear(state);
  const person = state.people?.[s.id];
  s.salary = roundMoney((person ? askSalary(state, person, role) : staffSalary(role, s.rating, state)) * 1.03);
  s.endYear = Math.max(s.endYear, year - 1) + years;
  if (s.interim) s.interim = undefined;
  t.club.staffHistory.push({ year, role, name: s.name, rating: s.rating, salary: s.salary, event: '재계약', endYear: s.endYear });
  return s;
}
/** 계약 만료 코치 처리(새 회계 연도): AI는 예산 안에서 재계약·교체, 사용자는 자동 1년 재계약(교체는 사용자가 직접) */
function staffYearEnd(state, t, year) {
  const c = t.club;
  const ai = !humanGM(state, t.id);
  if (state.people) {
    // v0.6: 계약 만료 → 사용자는 1년 자동 재계약(교체는 직접), AI는 재계약 또는 시장에서 더 나은 지도자
    for (const s of c.staff.slice()) {
      if (s.endYear >= year) continue;
      const person = state.people[s.id];
      if (!ai || !person) { renewStaff(state, t.id, s.role, 1); continue; }
      const budget = (budgetOf(t, year)?.coaching ?? staffPayroll(t)) - (staffPayroll(t) - s.salary);
      const keep = { id: s.id, rating: roleRating(person, s.role), salary: roundMoney(askSalary(state, person, s.role) * 1.03) };
      const pool = [...marketFor(state, t, s.role, { limit: 5 }), keep];
      const best = pool.filter(x => x.salary <= budget * 1.02).sort((a, b) => (b.rating - b.salary / roleBase(state, s.role) * 4) - (a.rating - a.salary / roleBase(state, s.role) * 4))[0];
      if (!best || best.id === s.id || person.age >= 66) { if (person.age < 66) renewStaff(state, t.id, s.role, 1 + Math.floor(h01(t.id, s.role, year) * 2)); else { c.staff = c.staff.filter(x => x !== s); person.status = 'free'; person.teamId = null; person.role = null; person.since = year; person.career.push({ year, teamId: t.id, role: s.role, event: '계약 만료' }); } }
      else {
        c.staffHistory.push({ year, role: s.role, name: s.name, rating: s.rating, salary: s.salary, event: '계약 만료' });
        c.staff = c.staff.filter(x => x !== s);
        person.career.push({ year, teamId: t.id, role: s.role, event: '계약 만료' });
        person.status = 'free'; person.teamId = null; person.role = null; person.since = year;
        hirePerson(state, t.id, s.role, best.id, { skipBudget: true });
      }
    }
    if (ai) aiFillVacancies(state, t);
    syncStaffEffects(t);
    return;
  }
  for (const s of c.staff.slice()) {
    if (s.endYear >= year) continue;
    if (!ai) { renewStaff(state, t.id, s.role, 1); continue; }
    const budget = (budgetOf(t, year)?.coaching ?? staffPayroll(t)) - (staffPayroll(t) - s.salary);
    const pool = [...staffCandidates(state, t, s.role), { ...s, id: 'keep', salary: roundMoney(staffSalary(s.role, s.rating, state) * 1.03) }];
    const best = pool.filter(x => x.salary <= budget * 1.02).sort((a, b) => (b.rating - b.salary / roleBase(state, s.role) * 4) - (a.rating - a.salary / roleBase(state, s.role) * 4))[0];
    if (!best || best.id === 'keep') renewStaff(state, t.id, s.role, 1 + Math.floor(h01(t.id, s.role, year) * 2));
    else {
      c.staffHistory.push({ year, role: s.role, name: s.name, rating: s.rating, salary: s.salary, event: '계약 만료' });
      c.staff = c.staff.filter(x => x !== s);
      c.staff.push({ ...best, startYear: year, endYear: year + (best.endYear - best.startYear) });
      c.staffHistory.push({ year, role: s.role, name: best.name, rating: best.rating, salary: best.salary, event: '선임' });
    }
  }
  syncStaffEffects(t);
}

// ---------------- 입장권 ----------------
export function setTicketPrice(state, teamId, price) {
  const t = team(state, teamId);
  const p = Math.round(Number(price) / 100) * 100;
  if (!(p >= fr(state, 'ticket.minPrice') && p <= fr(state, 'ticket.maxPrice'))) throw new Error(`입장권 가격은 ${fr(state, 'ticket.minPrice').toLocaleString()}~${fr(state, 'ticket.maxPrice').toLocaleString()}원 사이여야 합니다.`);
  t.club.ticket.price = p;
  t.club.ticket.history.push({ year: state.year, date: state.schedule?.[state.dayIndex]?.date || null, phase: state.phase, price: p });
  return p;
}
/** 가격별 예상 관중·수입(UI 시뮬레이션): 남은 홈경기 또는 다음 시즌 평균 조건 */
export function ticketForecast(state, t, price) {
  const opp = state.teams.filter(x => x.id !== t.id);
  let att = 0, n = 0;
  for (const o of opp) for (const d of ['2027-05-08', '2027-05-12']) { att += computeAttendance(state, t, o, { date: d.replace('2027', String(state.year)), price }).attendance; n++; }
  const avgAtt = int(att / n);
  return { price, attendance: avgAtt, occupancy: avgAtt / getStadium(t.stadium).capacity, perGame: ticketRevenue(avgAtt, price), season: ticketRevenue(avgAtt, price) * 72 };
}

// ---------------- 팬 ----------------
export function holdFanEvent(state, teamId, kind = 'fanday') {
  const t = team(state, teamId);
  const c = t.club;
  const EV = { fanday: { cost: 8000, sat: 3, label: '팬 사인회·팬데이' }, discount: { cost: 15000, sat: 5, label: '입장권 할인 이벤트' }, festival: { cost: 30000, sat: 7, pop: 0.6, label: '대형 팬 페스티벌' } };
  const e = EV[kind];
  if (!e) throw new Error('알 수 없는 이벤트입니다.');
  const y = fiscalYear(state);
  c.fanEvents ||= {};
  const used = c.fanEvents[y] || 0;
  if (used >= 6) throw new Error('올해 팬 이벤트는 최대 6회까지 열 수 있습니다.');
  if (spendingRoom(state, t) < e.cost) throw new Error('자금이 부족합니다.');
  c.fanEvents[y] = used + 1;
  // 반복할수록 효과 감소
  const eff = 1 / (1 + used * 0.35);
  post(state, t, 'marketing', e.cost, e.label);
  c.fanSatisfaction = clamp(c.fanSatisfaction + e.sat * eff, 0, 100);
  if (e.pop) c.popularity = clamp(c.popularity + e.pop * eff, 0, 100);
  if (kind === 'fanday' || kind === 'festival') post(state, t, 'event', roundMoney(e.cost * 0.4 * (0.6 + c.popularity / 100)), `${e.label} 굿즈·입장 수입`);
  return { satisfaction: c.fanSatisfaction, effect: e.sat * eff };
}
/** 이적·방출 반응: 스타 선수 영입은 만족도 상승, 프랜차이즈·스타 선수 이탈은 하락 */
export function clubOnTx(state, type, { teamId = null, otherTeamId = null, pids = [] } = {}) {
  if (!state.teams?.[0]?.club) return;
  const bump = (id, v) => { const t = id && team(state, id); if (t?.club) t.club.fanSatisfaction = clamp(t.club.fanSatisfaction + v, 0, 100); };
  for (const pid of pids) {
    const p = state.players[pid];
    if (!p) continue;
    const fame = playerFame(state, p);
    if (fame < 25) continue;
    const v = (fame - 20) * 0.08;
    if (type === 'fa-sign' || type === 'foreign-sign' || type === 'free-sign') { bump(teamId, v); if (otherTeamId && otherTeamId !== teamId) bump(otherTeamId, -v * 1.2); }
    else if (type === 'trade') { bump(p.teamId, v * 0.6); bump(p.teamId === teamId ? otherTeamId : teamId, -v); }
    else if (type === 'release' || type === 'non-tender' || type === 'waiver') bump(teamId, -v * 0.8);
  }
}

// ---------------- 시즌 진행 ----------------
function startSeasonTracker(state, t) {
  t.club.season = { year: state.year, homeGames: 0, attendance: 0, gates: [], ticket: 0, sellouts: 0, lastMonth: null };
}
/** 매월 처리(정규시즌 중 달이 바뀔 때): 장비·기타 운영비·이자·현금 점검·온라인 상품 */
function monthly(state, t, month) {
  post(state, t, 'equipment', fr(state, 'operations.equipmentPerMonth'), '', { log: false, month });
  post(state, t, 'misc', fr(state, 'operations.miscPerMonth'), '', { log: false, month });
  post(state, t, 'merch', merchMonthly(state, t), '', { log: false, month });
  payInterest(state, t, 1);
  cashCheck(state, t);
}
/** 연간 고정비(코칭스태프·프런트·시설 유지비) 중 시즌 중 지급분(2/3)의 하루치 */
function annualFixed(state, t) {
  return { staff: staffPayroll(t), front: fr(state, 'staff.frontOffice')[t.wealth || 'MID'], facilityMaint: maintenanceOf(t, state) };
}

/** 정규시즌 하루 재정 처리 (simDay 에서 경기·연봉 지급 후 호출) */
export function clubDay(state, day, boxes = []) {
  if (!state.teams[0]?.club) return;
  const n = state.schedule.length, k = state.dayIndex, year = state.year;
  const month = Number(day.date.slice(5, 7));
  const F = k => fr(state, `fans.${k}`);
  const byId = Object.fromEntries(state.teams.map(t => [t.id, t]));
  const played = new Set();
  for (const box of boxes) {
    const home = byId[box.home.teamId], away = byId[box.away.teamId];
    played.add(home.id); played.add(away.id);
    const a = computeAttendance(state, home, away, { date: day.date, weather: box.weather });
    box.attendance = a.attendance;
    const hc = home.club;
    const tk = ticketRevenue(a.attendance, a.price);
    post(state, home, 'ticket', tk, '', { log: false, month });
    post(state, home, 'merch', merchPerGame(state, home, a.attendance), '', { log: false, month });
    post(state, home, 'stadium', fr(state, 'operations.stadiumPerHomeGame'), '', { log: false, month });
    hc.season.homeGames += 1; hc.season.attendance += a.attendance; hc.season.ticket += tk;
    if (a.attendance >= a.capacity) hc.season.sellouts += 1;
    // 원정: 이동·숙박
    const ac = away.club;
    if (ac.lastCity !== home.city) post(state, away, 'travel', travelCost(state, ac.lastCity, home.city), '', { log: false, month });
    ac.lastCity = home.city;
    if (home.city !== away.city) post(state, away, 'lodging', fr(state, 'operations.lodgingPerNight'), '', { log: false, month });
    hc.lastCity = home.city;
    // 팬 만족도: 승패·라이벌전
    const hw = box.home.runs > box.away.runs, aw = box.away.runs > box.home.runs;
    const rv = isRival(home.id, away.id) ? F('rivalMult') : 1;
    if (hw || aw) {
      const W = hw ? home : away, L = hw ? away : home;
      W.club.fanSatisfaction = clamp(W.club.fanSatisfaction + F('winGain') * rv * (W === home ? F('homeMult') : 1), 0, 100);
      L.club.fanSatisfaction = clamp(L.club.fanSatisfaction - F('lossDrop') * rv * (L === home ? F('homeMult') : 1), 0, 100);
    }
  }
  for (const t of state.teams) {
    const c = t.club;
    if (c.season?.year !== year) startSeasonTracker(state, t);
    if (c.season.lastMonth !== month) { if (c.season.lastMonth != null) monthly(state, t, month); c.season.lastMonth = month; }
    // 하루 비용
    const d = dailyTeamCosts(state, t);
    post(state, t, 'meals', d.meals, '', { log: false, month });
    post(state, t, 'training', d.training, '', { log: false, month });
    post(state, t, 'medical', d.medical, '', { log: false, month });
    const fx = annualFixed(state, t);
    for (const [cat, v] of Object.entries(fx)) post(state, t, cat, splitInt(v - int(v / 3), n, k), '', { log: false, month });
    // 예산 집행: 육성·마케팅
    const b = budgetOf(t, year) || (c.budgets[year] = defaultBudget(state, t, year));
    post(state, t, 'development', splitInt(b.development, n, k), '', { log: false, month });
    post(state, t, 'marketing', splitInt(b.marketing, n, k), '', { log: false, month });
    // 수입: 스폰서·중계권 균등 배분(시즌 중 분할 입금)
    post(state, t, 'sponsor', splitInt(sponsorIncome(t, year), n, k), '', { log: false, month });
    const pool = fr(state, 'league.mediaPool');
    post(state, t, 'broadcast', splitInt(int(int(pool * econIndex(state, year)) * fr(state, 'league.equalShare') / state.teams.length), n, k), '', { log: false, month });
    // 팬 만족도: 기준점(인기·가격)으로 서서히 회귀
    const priceRatio = c.ticket.price / fr(state, 'ticket.basePrice');
    const target = 42 + c.popularity * 0.18 - Math.max(0, priceRatio - F('priceTolerance')) * F('pricePenalty') + Math.max(0, 0.9 - priceRatio) * 10 + (c.marketingPower || 0) * 0.08;
    c.fanSatisfaction = clamp(c.fanSatisfaction + (target - c.fanSatisfaction) * F('reversion'), 0, 100);
    if (!played.has(t.id) && t.city !== c.lastCity && day.date.slice(5) >= '07-11' && day.date.slice(5) <= '07-14') c.lastCity = t.city;
  }
  if (k === n - 1) for (const t of state.teams) cashCheck(state, t);
}

/** 포스트시즌 경기 재정: 입장 수입은 KBO 배당 풀로, 홈 구단은 상품 판매·구장 비용, 원정 구단은 이동비 */
export function clubPostseasonGame(state, box) {
  if (!state.teams[0]?.club || !state.postseason) return;
  const home = team(state, box.home.teamId), away = team(state, box.away.teamId);
  const price = int(home.club.ticket.price * fr(state, 'league.postseasonPriceMult'));
  const date = state.schedule[state.schedule.length - 1].date;
  const a = computeAttendance(state, home, away, { date, weather: box.weather, price, postseason: true });
  box.attendance = a.attendance;
  const gate = ticketRevenue(a.attendance, price);
  const ps = state.postseason;
  ps.gate = (ps.gate || 0) + gate;
  (ps.gates ||= []).push({ id: box.id, home: home.id, attendance: a.attendance, gate });
  post(state, home, 'merch', int(merchPerGame(state, home, a.attendance) * fr(state, 'merch.postseasonMult')), '', { log: false });
  post(state, home, 'stadium', fr(state, 'operations.stadiumPerHomeGame'), '', { log: false });
  if (away.club.lastCity !== home.city) post(state, away, 'travel', travelCost(state, away.club.lastCity, home.city), '', { log: false });
  away.club.lastCity = home.city; home.club.lastCity = home.city;
  if (home.city !== away.city) post(state, away, 'lodging', fr(state, 'operations.lodgingPerNight'), '', { log: false });
  for (const t of [home, away]) post(state, t, 'meals', dailyTeamCosts(state, t).meals, '', { log: false });
}

// ---------------- 시즌 마감 ----------------
function rankOrder(state) {
  const s = state.history.seasons.find(x => x.year === state.year);
  const rows = s ? s.standings.slice() : state.teams.map(t => ({ teamId: t.id, ...t.record }));
  return rows.sort((a, b) => b.w / Math.max(1, b.w + b.l) - a.w / Math.max(1, a.w + a.l) || (b.rs - b.ra) - (a.rs - a.ra)).map(r => r.teamId);
}
function postseasonResult(state) {
  const ps = state.postseason;
  if (!ps) return {};
  const ser = ps.series;
  const loser = s => (s?.done ? (s.highWins >= s.need ? s.low : s.high) : null);
  return { regularFirst: ps.seeds[0], champion: ps.champion, runnerUp: loser(ser[3]), poLoser: loser(ser[2]), spoLoser: loser(ser[1]), wcLoser: loser(ser[0]) };
}
function prospectCount(state, t) {
  let n = 0;
  for (const [id, s] of Object.entries(state.seasonStats || {})) {
    const p = state.players[id];
    if (!p || p.teamId !== t.id || p.age > 24) continue;
    if ((s.bat?.pa || 0) >= 150 || (s.pit?.outs || 0) >= 90) n++;
  }
  return n;
}
/** 구단주 목표 생성 (구단 규모·재정·직전 성적에 맞춘 난이도) */
export function makeOwnerGoals(state, t, year) {
  const c = t.club;
  const o = OWNER_TYPES[c.owner.type];
  const last = c.history.at(-1);
  const lastRank = last?.rank ?? (t.wealth === 'HIGH' ? 4 : t.wealth === 'LOW' ? 7 : 6);
  const sizeRank = t.wealth === 'HIGH' ? 4 : t.wealth === 'LOW' ? 7 : 6;
  const goals = [];
  for (const g of o.goals) {
    if (g === 'rank') goals.push({ type: 'rank', target: clamp(Math.round((sizeRank + lastRank) / 2) - (c.owner.type === 'win_now' ? 1 : 0), 1, 9), weight: 1 });
    else if (g === 'postseason') goals.push({ type: 'postseason', target: 5, weight: lastRank <= 6 || t.wealth === 'HIGH' ? 1 : 0.7 });
    else if (g === 'champion') goals.push(lastRank <= 3 && t.wealth === 'HIGH' ? { type: 'champion', target: 1, weight: 0.8 } : { type: 'postseason', target: 5, weight: 1 });
    else if (g === 'profit') goals.push({ type: 'profit', target: last && last.net < -300000 ? -150000 : 0, weight: 1 });
    else if (g === 'payroll') goals.push({ type: 'payroll', target: 1, weight: 0.8 });
    else if (g === 'prospects') goals.push({ type: 'prospects', target: c.owner.type === 'youth' ? 3 : 2, weight: 1 });
    else if (g === 'attendance') goals.push({ type: 'attendance', target: last ? Math.min(int(last.avgAttendance * 1.02), int(getStadium(t.stadium).capacity * 0.97)) : int(getStadium(t.stadium).capacity * 0.72), weight: 0.9 });
  }
  if (last && last.net < 0 && !goals.some(g => g.type === 'profit')) goals.push({ type: 'deficit', target: int(last.net * 0.6), weight: 0.8 });
  return goals.filter((g, i, a) => a.findIndex(x => x.type === g.type) === i);
}
function evaluateGoals(state, t, year, ctx) {
  const c = t.club;
  const res = [];
  for (const g of c.owner.goals) {
    let ok = false, value = null;
    if (g.type === 'rank') { value = ctx.rank; ok = ctx.rank <= g.target; }
    else if (g.type === 'postseason') { value = ctx.rank; ok = ctx.rank <= 5; }
    else if (g.type === 'champion') { value = ctx.champion ? 1 : 0; ok = ctx.champion; }
    else if (g.type === 'profit' || g.type === 'deficit') { value = ctx.net; ok = ctx.net >= g.target; }
    else if (g.type === 'payroll') { value = ctx.playerOver; ok = ctx.playerOver <= 0; }
    else if (g.type === 'prospects') { value = ctx.prospects; ok = ctx.prospects >= g.target; }
    else if (g.type === 'attendance') { value = ctx.avgAttendance; ok = ctx.avgAttendance >= g.target; }
    res.push({ ...g, value, ok });
  }
  return res;
}

/** 시즌 재정 마감 (finalizeSeason: 시상·계약 정산 뒤 호출) */
export function closeClubSeason(state) {
  if (!state.teams[0]?.club) return;
  const year = state.year;
  if (state.teams[0].club.closedThrough >= year) return;
  const order = rankOrder(state);
  // 중계권 성적 배분
  const shares = broadcastShares(state, order);
  for (const t of state.teams) post(state, t, 'broadcast', shares[t.id].performance, `${year} 중계권·리그 배당(성적 배분, ${order.indexOf(t.id) + 1}위)`);
  // 포스트시즌 배당(확인된 KBO 배분 비율)
  const pr = postseasonResult(state);
  let dist = null;
  if (state.postseason?.gate) {
    dist = postseasonDistribution(state, state.postseason.gate, pr);
    for (const [id, v] of Object.entries(dist.shares)) post(state, team(state, id), 'postseason', v, `${year} 포스트시즌 배당`);
    state.postseason.distribution = dist;
  }
  for (const t of state.teams) {
    const c = t.club;
    const rank = order.indexOf(t.id) + 1;
    const champion = pr.champion === t.id;
    // 스폰서 성과 보너스
    for (const s of activeSponsors(t, year)) {
      if (rank <= 5 && s.perfBonus) post(state, t, 'sponsor', s.perfBonus, `${s.name} 성적 보너스(${rank}위)`);
      if (champion && s.champBonus) post(state, t, 'sponsor', s.champBonus, `${s.name} 우승 보너스`);
    }
    cashCheck(state, t);
    // 집계
    const { income, expense, net } = profitOf(t, year);
    const fs = financeSummary(state, t.id, year);
    const bud = budgetOf(t, year);
    const bs = budgetStatus(state, t, year);
    const playerOver = fs.committed - (bud?.player ?? fs.budget);
    const ss = c.season?.year === year ? c.season : { homeGames: 0, attendance: 0, sellouts: 0 };
    const avgAttendance = ss.homeGames ? int(ss.attendance / ss.homeGames) : 0;
    const occupancy = ss.homeGames ? avgAttendance / getStadium(t.stadium).capacity : 0;
    const out = c.books[year]?.out || {};
    const operations = ['front', 'travel', 'lodging', 'meals', 'training', 'equipment', 'medical', 'stadium', 'misc', 'facilityMaint', 'interest'].reduce((a, k) => a + (out[k] || 0), 0);
    const ctx = { rank, champion, net, playerOver, prospects: prospectCount(state, t), avgAttendance };
    // 구단주 목표 평가 → 신뢰도
    const results = evaluateGoals(state, t, year, ctx);
    const pat = OWNER_TYPES[c.owner.type].patience;
    let dTrust = 0;
    for (const g of results) dTrust += g.ok ? fr(state, 'owner.goalSuccess') * g.weight : -fr(state, 'owner.goalFail') * g.weight / pat;
    if (bs.overItems.length) dTrust -= Math.min(8, bs.overItems.length * 2);
    if (c.cash < 0) dTrust -= 6;
    if (debtOf(t) > creditLimit(state, t) * 0.8) dTrust -= 4;
    if (champion) dTrust += 6;
    dTrust += (60 - c.owner.trust) * 0.08; // 장기 평균으로 회귀
    // 자본잠식: 모기업 긴급 증자(회복 가능하지만 신뢰도·다음 예산에 큰 불이익)
    let bailout = 0;
    if (c.cash < -creditLimit(state, t) * 0.5) {
      bailout = roundMoney(-c.cash + 100000);
      post(state, t, 'ownerCapital', bailout, '모기업 긴급 증자(자본잠식 해소)');
      dTrust -= fr(state, 'owner.bailoutTrustHit');
    }
    // v0.9 모기업 정산: 잉여 현금이 매출 대비 너무 크면 초과분 일부를 모기업이 회수한다(AI·사용자 공통).
    // 30시즌 시뮬레이션에서 시설이 최고 단계에 이른 부자 구단의 현금이 1,000억 원 이상 쌓이며 예산(재정 건전성 배율)을 계속 키우던 문제의 근본 원인 대응.
    let ownerReturn = 0;
    const surplus = c.cash - debtOf(t) - Math.max(0, income) * fr(state, 'owner.surplusReserve');
    if (!bailout && surplus > 0) ownerReturn = post(state, t, 'ownerReturn', roundMoney(surplus * fr(state, 'owner.surplusReturn')), '모기업 정산(잉여 현금 회수)');
    const before = c.owner.trust;
    c.owner.trust = Math.round(clamp(c.owner.trust + dTrust, 0, 100));
    // 단장 평가: 신뢰도 25 미만 경고, 2년 연속 12 미만이면 해임
    c.owner.lowYears = c.owner.trust < fr(state, 'owner.fireTrust') ? (c.owner.lowYears || 0) + 1 : 0;
    c.owner.gmStatus = c.owner.lowYears >= 2 ? 'fired' : c.owner.trust < fr(state, 'owner.warningTrust') ? 'warning' : c.owner.trust < 40 ? 'watch' : 'secure';
    c.owner.history.push({ year, trust: c.owner.trust, change: c.owner.trust - before, goals: results, gmStatus: c.owner.gmStatus, bailout });
    if (c.owner.gmStatus === 'fired') {
      if (t.id === state.userTeamId) state.gmFired = { year, teamId: t.id };
      else { c.owner.trust = 50; c.owner.lowYears = 0; c.owner.gmStatus = 'secure'; c.owner.history.at(-1).note = 'AI 구단 단장 교체(신뢰도 재설정)'; }
    }
    // 스폰서 신뢰: 성적·재정 안정성
    c.sponsorTrust = Math.round(clamp(c.sponsorTrust + (rank <= 5 ? 3 : -2) + (c.cash < 0 ? -6 : 1) + (bs.overItems.length > 2 ? -3 : 0) + (60 - c.sponsorTrust) * 0.1, 0, 100));
    // 팬: 시즌 결과 → 만족도, 장기 인기도
    c.fanSatisfaction = clamp(c.fanSatisfaction + (rank <= 5 ? 4 : 0) + (champion ? 10 : 0) + (rank >= 9 ? -4 : 0), 0, 100);
    const mk = c.books[year]?.out?.marketing || 0;
    c.marketingPower = clamp((mk / fr(state, 'investment.marketingRef') - 1) * 25, -20, 40);
    const legacy = t.legacy ?? 55;
    c.popularity = clamp(c.popularity + (c.fanSatisfaction - 50) * 0.04 + (rank <= 5 ? 1 : -0.5) + (champion ? 2.5 : 0) + c.marketingPower * 0.03 + (starPower(state, t) - 35) * 0.03 + (legacy - c.popularity) * 0.1, 5, 100);
    c.brand = clamp(c.brand + (c.popularity - c.brand) * 0.25, 5, 100);
    c.history.push({
      year, rank, champion, income, expense, net, cash: c.cash, debt: debtOf(t),
      incomeBy: { ...(c.books[year]?.in || {}) }, expenseBy: { ...out },
      payroll: totalPayroll(state, t.id, year), staffPayroll: staffPayroll(t), operations,
      homeGames: ss.homeGames, attendance: ss.attendance, avgAttendance, occupancy, sellouts: ss.sellouts, ticketPrice: c.ticket.price,
      sponsors: sponsorIncome(t, year), sponsorCount: activeSponsors(t, year).length,
      facilities: { ...c.facilities }, popularity: Math.round(c.popularity), fanSatisfaction: Math.round(c.fanSatisfaction), trust: c.owner.trust,
      budget: bud ? { ...bud } : null, overItems: bs.overItems.map(r => r.key), bailout, ownerReturn, postseasonShare: dist?.shares?.[t.id] || 0
    });
    c.closedThrough = year;
    // AI 구단 거래 내역은 최근 300건만 보관(장부 월별·항목별 합계는 영구 보존)
    if (t.id !== state.userTeamId && c.ledger.length > 300) c.ledger.splice(0, c.ledger.length - 300);
  }
}

// ---------------- 새 회계 연도 ----------------
/** 새 회계 연도 개시(시즌 마감 직후, 오프시즌 시장 개장 전): 예산·스폰서·코치 계약·시설 완공·비시즌 고정비·대출 상환·AI 재정 결정 */
export function openClubYear(state) {
  if (!state.teams[0]?.club) return;
  const year = state.year + 1;
  for (const t of state.teams) {
    const c = t.club;
    if (c.openedYear >= year) continue;
    c.openedYear = year;
    const ai = !humanGM(state, t.id);
    completeFacilityProjects(state, t);
    // 구단주 목표
    c.owner.goals = makeOwnerGoals(state, t, year);
    // 모기업 스폰서 갱신(구단주 신뢰도 반영)
    for (const s of c.sponsors) if (s.status === 'active' && s.endYear < year) s.status = 'expired';
    c.sponsors.push(parentSponsor(state, t, year, true));
    generateSponsorOffers(state, t, year);
    // 예산
    const prevUser = !ai && c.budgets[year - 1] && c.budgetUserSet === year - 1;
    const def = defaultBudget(state, t, year);
    if (prevUser) {
      // 사용자 예산: 지난해 배분 비율을 유지하되 구단주 한도·선수단 승인액 안으로 조정
      const prev = c.budgets[year - 1];
      const scale = Math.min(1, ownerCeiling(state, t, year) / Math.max(1, sumObj(prev)));
      c.budgets[year] = Object.fromEntries(BUDGET_KEYS.map(k => [k, roundMoney(prev[k] * scale)]));
      c.budgets[year].player = Math.min(c.budgets[year].player, roundMoney(ownerPlayerBudget(state, t, year) * 1.1));
      c.budgets[year].coaching = Math.max(c.budgets[year].coaching, def.coaching);
      if (c.owner.trust < fr(state, 'owner.facilityBlockTrust')) c.budgets[year].facilities = 0;
    } else c.budgets[year] = def;
    staffYearEnd(state, t, year);
    if (c.budgets[year].coaching < staffPayroll(t)) c.budgets[year].coaching = roundMoney(staffPayroll(t));
    // 비시즌 고정비(연간 고정비의 1/3) · 비시즌 운영비 · 이자 · 상품
    const fx = annualFixed(state, t);
    for (const [cat, v] of Object.entries(fx)) post(state, t, cat, int(v / 3), '비시즌 지급분(11~2월)', { log: false });
    const off = fr(state, 'operations.offseasonMonthly') * 4;
    post(state, t, 'training', int(off * 0.4), '스프링캠프·비시즌 훈련', { log: false });
    post(state, t, 'misc', off - int(off * 0.4), '비시즌 운영비', { log: false });
    post(state, t, 'merch', merchMonthly(state, t) * 4, '비시즌 상품 판매', { log: false });
    payInterest(state, t, 4);
    // 대출 원금 분할 상환(기간 종료 시 잔액 전부)
    for (const l of c.loans.slice()) {
      const left = Math.max(1, l.takenYear + l.termYears - year + 1);
      const due = int(l.balance / left);
      if (due > 0) { l.balance -= due; post(state, t, 'loanRepay', due, `${l.id} 원금 상환`); }
      if (l.balance <= 0) c.loans = c.loans.filter(x => x !== l);
    }
    if (ai) aiClubDecisions(state, t, year);
    cashCheck(state, t);
  }
}

/** AI 구단 재정 운영: 입장권 가격·스폰서·시설·대출 상환 (선수단 예산·FA·외국인·방출은 예산과 영입 가능 자금을 통해 기존 AI 규칙에 반영) */
export function aiClubDecisions(state, t, year) {
  const c = t.club;
  const last = c.history.at(-1);
  // 입장권 가격: 점유율에 따라 조정 (재정 안정형은 수익 우선)
  if (last) {
    const occ = last.occupancy;
    let m = occ > 0.95 ? 1.06 : occ > 0.88 ? 1.03 : occ < 0.55 ? 0.93 : occ < 0.66 ? 0.97 : 1;
    if (c.owner.type === 'stable' && occ > 0.8) m += 0.01;
    if (c.fanSatisfaction < 35) m = Math.min(m, 0.98);
    const p = clamp(Math.round(c.ticket.price * m / 500) * 500, fr(state, 'ticket.minPrice'), fr(state, 'ticket.maxPrice'));
    if (p !== c.ticket.price) { c.ticket.price = p; c.ticket.history.push({ year, phase: 'offseason', price: p }); }
  }
  autoSponsors(state, t);
  // 부채 우선 상환(현금 여유가 클 때)
  const inc = expectedIncome(state, t);
  for (const l of c.loans.slice().sort((a, b) => b.rate - a.rate)) {
    const spare = c.cash - inc * 0.25;
    if (spare <= 0) break;
    try { repayLoan(state, t.id, l.id, Math.min(l.balance, spare)); } catch { break; }
  }
  // 시설 투자: 구단주 성향별 우선순위, 예산·현금 범위 안에서
  const PRI = {
    win_now: ['medical', 'weight', 'stadium', 'data', 'indoor', 'outdoor', 'farm', 'scout'],
    star: ['stadium', 'medical', 'weight', 'data', 'indoor', 'outdoor', 'farm', 'scout'],
    stable: ['stadium', 'medical', 'farm', 'indoor', 'scout', 'data', 'weight', 'outdoor'],
    youth: ['farm', 'scout', 'indoor', 'outdoor', 'weight', 'data', 'medical', 'stadium'],
    long_term: ['farm', 'data', 'scout', 'stadium', 'medical', 'indoor', 'weight', 'outdoor']
  }[c.owner.type];
  for (let n = 0; n < 3; n++) {
    const key = PRI.find(k => facilityUpgradeCheck(state, t, k).ok);
    if (!key || c.cash < inc * 0.2) break;
    upgradeFacility(state, t.id, key);
  }
}

/** 시즌 개막 처리 (startNextSeason: 연도 전환 후) */
export function clubSeasonStart(state) {
  if (!state.teams[0]?.club) return;
  for (const t of state.teams) {
    const c = t.club;
    if (c.openedYear < state.year) { const y0 = state.year; state.year -= 1; openClubYear(state); state.year = y0; }
    // 사용자 구단의 처리하지 않은 스폰서 제안: 자동 운영 설정이면 조건이 좋은 순서로 체결, 아니면 만료
    if (c.sponsorOffers.length) {
      if (!humanGM(state, t.id) || state.settings?.autoSponsor !== false) autoSponsors(state, t);
      else { for (const o of c.sponsorOffers) c.sponsorHistory.push({ year: state.year, event: '제안 만료', name: o.name, annual: o.annual, years: o.years }); c.sponsorOffers = []; }
    }
    c.budgets[state.year] ||= defaultBudget(state, t, state.year);
    completeFacilityProjects(state, t); // 비시즌에 착공한 시설은 개막 전에 완공
    c.lastCity = t.city;
    startSeasonTracker(state, t);
    syncScoutingBudget(state, t);
  }
}

// ---------------- 재정 규칙(설정값) ----------------
/** 규칙 목록 평탄화: { path, label, value, verified, note, source } — 객체 값은 항목별로 펼친다 */
export function financeRuleRows(state) {
  const rows = [];
  const walk = (node, cur, prefix) => {
    for (const [k, v] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && 'value' in v) {
        const val = cur?.[k] && typeof cur[k] === 'object' && 'value' in cur[k] ? cur[k].value : v.value;
        const meta = { verified: !!v.verified, note: v.note || '', source: v.source || null };
        if (val && typeof val === 'object' && !Array.isArray(val)) for (const [sk, sv] of Object.entries(val)) rows.push({ path: `${path}.${sk}`, value: sv, ...meta });
        else rows.push({ path, value: val, ...meta });
      } else if (v && typeof v === 'object') walk(v, cur?.[k], path);
    }
  };
  walk(FINANCE_RULES, state.rules?.finance, '');
  return rows;
}
/**
 * 재정 규칙 변경(세이브별). 확인된 실제 규정(verified)은 바꿀 수 없고, 게임 기본값만 숫자로 바꿀 수 있다.
 * path 예: 'ticket.basePrice', 'parentSponsor.HIGH', 'facilities.effects.farmGrowth'
 */
export function setFinanceRule(state, path, raw) {
  const v = Number(raw);
  if (!Number.isFinite(v) || v < 0) throw new Error('0 이상의 숫자를 입력하세요.');
  state.rules ||= {};
  state.rules.finance ||= JSON.parse(JSON.stringify(FINANCE_RULES));
  const keys = path.split('.');
  // 규칙 노드(value 를 가진 객체)와 그 아래 하위 키를 찾는다
  let def = FINANCE_RULES, i = 0;
  for (; i < keys.length; i++) { def = def?.[keys[i]]; if (def && typeof def === 'object' && 'value' in def) break; }
  if (!def || !('value' in def)) throw new Error('알 수 없는 규칙입니다.');
  if (def.verified) throw new Error('출처로 확인한 실제 규정 값은 바꿀 수 없습니다.');
  const sub = keys.slice(i + 1);
  if (Array.isArray(def.value) || (sub.length && typeof def.value[sub[0]] !== 'number') || (!sub.length && typeof def.value !== 'number')) throw new Error('숫자 항목만 바꿀 수 있습니다.');
  let node = state.rules.finance;
  for (let j = 0; j < i; j++) node = (node[keys[j]] ||= {});
  const leaf = (node[keys[i]] ||= JSON.parse(JSON.stringify(def)));
  if (sub.length) leaf.value = { ...leaf.value, [sub[0]]: v };
  else leaf.value = v;
  leaf.userSet = true;
  return v;
}
export function resetFinanceRules(state) {
  state.rules ||= {};
  state.rules.finance = JSON.parse(JSON.stringify(FINANCE_RULES));
}

// ---------------- 조회 도우미 (UI·시뮬레이션) ----------------
/** 예상 손익(이번 회계 연도 남은 기간 포함): 예산안·계약·스폰서·직전 시즌 실적 기반 */
export function projectPnL(state, t, override = {}) {
  const year = fiscalYear(state);
  const c = t.club;
  const b = { ...(budgetOf(t, year) || defaultBudget(state, t, year)), ...override.budget };
  const price = override.price ?? c.ticket.price;
  const last = c.history.at(-1);
  const fc = ticketForecast(state, t, price);
  const tickets = fc.season;
  const merch = last ? int((last.incomeBy.merch || 0) * (fc.attendance / Math.max(1, last.avgAttendance || fc.attendance))) : int(merchPerGame(state, t, fc.attendance) * 72 + merchMonthly(state, t) * 12);
  const income = { ticket: tickets, sponsor: sponsorIncome(t, year), broadcast: int(fr(state, 'league.mediaPool') * econIndex(state, year) / state.teams.length), merch, postseason: last?.incomeBy?.postseason ? int(last.incomeBy.postseason * 0.5) : 0 };
  const payroll = totalPayroll(state, t.id, year);
  const fs = financeSummary(state, t.id, year);
  const expense = {
    player: payroll + Math.max(0, fs.oneOff), coaching: staffPayroll(t), scouting: b.scouting, development: b.development, marketing: b.marketing,
    facilities: Math.max(b.facilities, c.books[year]?.out?.facilityInvest || 0), operations: estimateOperations(state, t) + c.loans.reduce((a, l) => a + monthlyInterest(l) * 12, 0)
  };
  const ti = sumObj(income), te = sumObj(expense);
  return { year, income, expense, totalIncome: ti, totalExpense: te, net: ti - te, cashEnd: c.cash + (state.phase === 'offseason' ? ti - te : int((ti - te) * (1 - (state.dayIndex || 0) / Math.max(1, state.schedule.length)))), forecast: fc };
}
export { spendingRoom, INCOME_CATS, EXPENSE_CATS, BUDGET_KEYS, BUDGET_KO, FACILITY_TYPES, FACILITY_KEYS, OWNER_TYPES };
