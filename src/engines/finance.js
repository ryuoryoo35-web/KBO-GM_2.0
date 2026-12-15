// v0.5 구단 재정: 장부(현금·월별·시즌별·거래 내역), 수입·지출 계산(관중·입장권·상품·스폰서·중계권·운영비·이자)
// - 금액은 만원 단위 정수. 모든 계산 결과는 Math.round 로 정수화한 뒤 장부에 기록한다.
// - 이 모듈은 core(시즌 흐름)를 가져오지 않는 계산·장부 함수만 둔다(테스트 가능한 순수 함수 위주).
import { clamp } from '../core/rng.js';
import { FINANCE_RULES, INCOME_CATS, EXPENSE_CATS, FLOW_CATS, FLOW_OUT, RIVALS, cityKm, FACILITY_TYPES, FACILITY_KEYS, BUDGET_KEYS } from '../data/finance-rules.js';
import { getStadium } from '../data/stadiums.js';
import { capFor, DEFAULT_RULES } from '../data/league-rules.js';

export const int = v => Math.round(v);
/** 재정 규칙값: state.rules.finance 의 같은 경로 값이 있으면 그것(사용자 설정), 없으면 기본값 */
export function fr(state, path) {
  const get = (obj) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
  const v = get(state?.rules?.finance) ?? get(FINANCE_RULES);
  return v && typeof v === 'object' && 'value' in v ? v.value : v;
}

/** 경제 지수: 샐러리캡 인상률의 60%만큼 리그 수입 기준액(중계권·스폰서·모기업 지원)이 오른다 (기준 2027 = 1, 게임 가정) */
export function econIndex(state, year) {
  const r = state?.rules?.salaryCap ? state.rules : DEFAULT_RULES;
  return 1 + (capFor(r, year) / capFor(r, 2027) - 1) * fr(state, 'econ.growthShare');
}

// ---------------- 장부 ----------------
// 회계 연도 Y = (Y-1 시즌 종료 후 비시즌) + Y 정규시즌·포스트시즌. 비시즌 거래는 월 키 0('비시즌')으로 기록.
export function fiscalYear(state) { return state.phase === 'offseason' ? state.year + 1 : state.year; }
export function monthKey(state, date = null) {
  if (state.phase === 'offseason') return 0;
  const d = date || state.schedule?.[Math.min(state.dayIndex, (state.schedule?.length || 1) - 1)]?.date;
  return d ? Number(d.slice(5, 7)) : 0;
}
const emptyBook = () => ({ in: {}, out: {}, flow: {}, months: {} });
export function ensureClubBooks(team) {
  const c = team.club;
  c.books ||= {};
  c.ledger ||= [];
  return c;
}
export function bookOf(team, year) { return (ensureClubBooks(team).books[year] ||= emptyBook()); }
export function kindOf(cat) { return INCOME_CATS[cat] ? 'in' : FLOW_CATS[cat] ? 'flow' : 'out'; }

/**
 * 장부 기록(모든 재정 거래의 단일 입구). amount > 0 (만원).
 * kind: in(수입, 현금 +) / out(지출, 현금 -) / flow(대출 실행 +, 상환 -)
 * log: 개별 거래 내역(ledger)에 남길지. 매일 반복되는 연봉·입장권 같은 항목은 월별·항목별 합계로만 남긴다.
 */
export function post(state, team, cat, amount, note = '', { year = fiscalYear(state), month = monthKey(state), log = true, date = null } = {}) {
  if (!team?.club) return 0;
  const amt = int(amount);
  if (!amt) return 0;
  // 이미 마감한 회계 연도로 들어오는 거래(시즌 마감 뒤 신인 계약금 등)는 다음 회계 연도 비시즌으로 기록
  if (team.club.closedThrough != null && year <= team.club.closedThrough) { year = team.club.closedThrough + 1; month = 0; }
  const kind = kindOf(cat);
  const b = bookOf(team, year);
  b[kind][cat] = (b[kind][cat] || 0) + amt;
  const m = (b.months[month] ||= { in: {}, out: {}, flow: {} });
  m[kind][cat] = (m[kind][cat] || 0) + amt;
  const sign = kind === 'out' || (kind === 'flow' && FLOW_OUT.has(cat)) ? -1 : 1;
  team.club.cash += sign * amt;
  if (log) team.club.ledger.push({ year, month, date: date || null, kind, cat, amount: amt, note, cash: team.club.cash });
  return amt;
}
export const sumObj = o => Object.values(o || {}).reduce((a, b) => a + b, 0);
/** 시즌(회계 연도) 손익 */
export function profitOf(team, year) {
  const b = team.club?.books?.[year];
  if (!b) return { income: 0, expense: 0, net: 0 };
  const income = sumObj(b.in), expense = sumObj(b.out);
  return { income, expense, net: income - expense };
}

// ---------------- 정수 분할(연봉 일할 등) ----------------
/** 총액 total 을 n 등분할 때 k번째(0부터) 몫 — n개 합이 정확히 total */
export function splitInt(total, n, k) { return int(total * (k + 1) / n) - int(total * k / n); }

// ---------------- 시설 ----------------
export function facilityLevel(team, key) { return team?.club?.facilities?.[key] ?? 3; }
/** 레벨 L 로 올리는 비용(현재 L-1) */
export function upgradeCost(key, toLevel, state = null) { const c = FACILITY_TYPES[key].cost[toLevel]; return c == null ? Infinity : int(c * fr(state, 'facilities.costScale')); }
export function maintenanceOf(team, state = null) { return int(FACILITY_KEYS.reduce((a, k) => a + (FACILITY_TYPES[k].maint[facilityLevel(team, k)] || 0), 0) * fr(state, 'facilities.maintScale')); }
/** 시설 효과(기준 레벨 3 = 1.0) — 실제 성장·부상·스카우팅·관중 계산에 쓰인다 */
const E = (state, k) => fr(state, 'facilities.effects')[k];
const lv3 = (t, key) => facilityLevel(t, key) - 3;
export const facilityEffects = {
  attendance: (t, s) => 1 + E(s, 'attendance') * lv3(t, 'stadium'),
  priceTolerance: (t, s) => 1 - E(s, 'priceTolerance') * lv3(t, 'stadium'),      // 가격 탄력성 배율
  merch: (t, s) => 1 + E(s, 'merch') * lv3(t, 'stadium'),
  trainAll: (t, s) => 1 + E(s, 'trainAll') * lv3(t, 'indoor'),
  trainField: (t, s) => 1 + E(s, 'trainField') * lv3(t, 'outdoor'),             // 수비·주루 프로그램
  trainPhysical: (t, s) => 1 + E(s, 'trainPhysical') * lv3(t, 'weight'),         // 파워·구속·체력 프로그램
  injuryRisk: (t, s) => 1 - E(s, 'injuryWeight') * lv3(t, 'weight') - E(s, 'injuryMedical') * lv3(t, 'medical'),
  healSpeed: (t, s) => 1 + E(s, 'healSpeed') * lv3(t, 'medical'),
  farmGrowth: (t, s) => 1 + E(s, 'farmGrowth') * lv3(t, 'farm'),
  analysisError: (t, s) => 1 - E(s, 'analysisError') * lv3(t, 'data'),           // 정밀 분석·외국인 평가 오차 배율
  scoutError: (t, s) => 1 - E(s, 'scoutError') * lv3(t, 'scout'),               // 아마추어 평가 오차 배율
  discovery: (t, s) => 1 + E(s, 'discovery') * lv3(t, 'scout')
};
const FIELD_PROGRAMS = new Set(['defense', 'running']);
const PHYSICAL_PROGRAMS = new Set(['power', 'velocity', 'stamina']);
/** 시설·육성 예산에 따른 훈련 효율 배율 (training.devContext 에서 사용) */
export function facilityTrainMult(state, team, p) {
  if (!team?.club) return 1;
  let m = facilityEffects.trainAll(team, state);
  if (FIELD_PROGRAMS.has(p.training)) m *= facilityEffects.trainField(team, state);
  if (PHYSICAL_PROGRAMS.has(p.training)) m *= facilityEffects.trainPhysical(team, state);
  if (p.squad !== '1군' || team.devRoster?.includes(p.id)) m *= facilityEffects.farmGrowth(team, state);
  m *= developmentInvestMult(state, team);
  return clamp(m, 0.7, 1.4);
}
/** 육성 예산 투자 배율: 직전 시즌(성장 처리 시점 기준) 실제 육성 지출 / 기준액. 시즌 중에는 진행 중인 시즌의 예산 집행률로 본다 */
export function developmentInvestMult(state, team) {
  const c = team.club;
  if (!c) return 1;
  const ref = fr(state, 'investment.developmentRef');
  const spent = c.books?.[state.year]?.out?.development;
  if (spent == null) return 1;
  // 시즌 도중이면 남은 일정에 계획된 지출까지 포함해 연간 기준으로 환산
  const n = state.schedule?.length || 144;
  const prog = state.phase === 'regular' ? Math.max(0.05, (state.dayIndex || 0) / n) : 1;
  const k = fr(state, 'facilities.developmentEffect');
  return clamp(1 + k * (spent / prog / ref - 1), 1 - k, 1 + k);
}

// ---------------- 인기·팬 ----------------
/** 선수 인기(0~100): 능력·수상·같은 구단 근속·나이 (스타 선수 판단, 개인 상품 판매) */
export function playerFame(state, p) {
  if (!p || p.retired) return 0;
  const awards = (p.awards || []).length;
  const tenure = (p.teamHistory || []).length ? Math.max(0, state.year - (p.teamHistory.at(-1).year || state.year)) : p.serviceYears || 0;
  return clamp((p.ovr - 50) * 2.2 + awards * 6 + Math.min(10, tenure) * 1.2 + (p.foreign ? -4 : 0), 0, 100);
}
/** 구단 스타 파워: 인기 상위 5명 (0~100) */
export function starPower(state, team) {
  const fames = team.roster.map(id => playerFame(state, state.players[id])).sort((a, b) => b - a).slice(0, 5);
  return fames.length ? fames.reduce((a, b) => a + b, 0) / 5 : 0;
}
export function isRival(a, b) { return RIVALS.some(([x, y]) => (x === a && y === b) || (x === b && y === a)); }

// ---------------- 관중 · 입장권 ----------------
function hashNoise(key) {
  let h = 2166136261;
  for (const ch of key) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296 - 0.5; // -0.5 ~ 0.5
}
const winPctOf = r => (r.w + r.l ? r.w / (r.w + r.l) : 0.5);
function rankOf(state, teamId) {
  const sorted = state.teams.slice().sort((a, b) => winPctOf(b.record) - winPctOf(a.record));
  return sorted.findIndex(t => t.id === teamId) + 1;
}
/**
 * 경기별 관중 수 계산. 반환 { attendance, capacity, demand, factors }
 * 요소: 성적(승률)·최근 10경기·순위·라이벌전·상대 인기·스타 선수·요일·공휴일·날씨·구장 수용 인원·팬 만족도·장기 인기도·가격·구장 시설·마케팅
 */
export function computeAttendance(state, home, away, { date, weather = null, price = null, postseason = false } = {}) {
  const st = getStadium(home.stadium);
  const capacity = st.capacity;
  const c = home.club;
  const p = price ?? c.ticket.price;
  const base = fr(state, 'ticket.baseOccupancy');
  const ref = fr(state, 'ticket.basePrice');
  const A = k => fr(state, `attendance.${k}`);
  const f = {};
  // 각 요인은 평균 조건(인기·만족 50, 승률 .500 등)에서 1.0
  f.popularity = 1 + (c.popularity - 50) / 100 * A('popularityWeight');
  f.satisfaction = 1 + (c.fanSatisfaction - 50) / 100 * A('satisfactionWeight');
  f.record = 1 + (winPctOf(home.record) - 0.5) * A('recordWeight');
  const l10 = (home.record.last10 || []).filter(x => x === 'W').length;
  f.last10 = (home.record.last10 || []).length >= 5 ? 1 + (l10 - 5) * A('last10Step') : 1;
  const rank = rankOf(state, home.id);
  f.rank = (home.record.w + home.record.l) >= 20 ? 1 + (6 - rank) * A('rankStep') : 1;
  f.rival = isRival(home.id, away.id) ? A('rivalMult') : 1;
  f.opponent = 1 + ((away.club?.popularity ?? 50) - 50) / 100 * A('opponentWeight');
  f.stars = 1 + ((starPower(state, home) * 0.7 + starPower(state, away) * 0.3) - 25) / 100 * A('starWeight');
  const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
  f.weekday = (fr(state, 'ticket.weekday') || {})[wd] ?? 1;
  f.holiday = (fr(state, 'ticket.holidays') || []).includes(date.slice(5)) ? fr(state, 'ticket.holidayMult') : 1;
  f.weather = !weather || weather.desc === '돔' ? 1 : (weather.desc === '흐림' ? 0.95 : 1) * (weather.temp < 8 ? 0.82 : weather.temp < 12 ? 0.92 : weather.temp > 31 ? 0.94 : 1);
  f.facility = facilityEffects.attendance(home, state);
  f.marketing = 1 + clamp((c.marketingPower ?? 0) / 100, -0.05, 0.08);
  const el = fr(state, 'ticket.elasticity') * facilityEffects.priceTolerance(home, state);
  f.price = Math.pow(Math.max(0.2, p / ref), -el);
  f.market = 1 + (c.market - 1) * A('marketWeight');
  if (postseason) f.postseason = A('postseasonDemand');
  let demand = capacity * base;
  for (const v of Object.values(f)) demand *= v;
  demand *= 1 + hashNoise(`${state.year}|${date}|${home.id}|${away.id}`) * A('noise');
  const attendance = Math.max(0, Math.min(capacity, int(demand)));
  return { attendance, capacity, demand: int(demand), price: p, factors: f };
}
/** 입장권 수입(만원) = 관중 × 가격(원) / 10000 */
export const ticketRevenue = (attendance, price) => int(attendance * price / 10000);

// ---------------- 상품 판매 ----------------
/** 홈경기 1경기당 상품 판매(만원): 관중·구단 인기·팬 만족·성적·스타·마케팅·구장 시설 */
export function merchPerGame(state, team, attendance) {
  const c = team.club;
  const perFan = fr(state, 'merch.perFan') * (0.6 + c.popularity / 100 * 0.8) * (0.8 + c.fanSatisfaction / 100 * 0.4) * (0.9 + winPctOf(team.record) * 0.2) * facilityEffects.merch(team, state) * (1 + clamp((c.marketingPower ?? 0) / 120, -0.05, 0.1));
  const starItems = starPower(state, team) * fr(state, 'merch.starPerPoint'); // 선수 개인 상품(만원/경기): 스타가 떠나거나 은퇴하면 감소
  return int(attendance * perFan / 10000 + starItems);
}
/** 비경기일 온라인·매장 상품 판매(만원/월) */
export function merchMonthly(state, team) {
  const c = team.club;
  return int(fr(state, 'merch.monthlyBase') * c.market * (0.5 + c.popularity / 100) * (0.85 + c.fanSatisfaction / 100 * 0.3) + starPower(state, team) * fr(state, 'merch.starMonthly'));
}

// ---------------- 스폰서 ----------------
/** 스폰서 가치 지수: 인기·최근 성적·우승 경력·관중·스타·시장·브랜드 */
export function sponsorAppeal(state, team) {
  const c = team.club;
  const champs = (state.history?.seasons || []).slice(-5).filter(s => s.champion === team.id).length;
  const lastRank = (() => { const s = state.history?.seasons?.at(-1); if (!s) return 5.5; const st = [...s.standings].sort((a, b) => b.w / Math.max(1, b.w + b.l) - a.w / Math.max(1, a.w + a.l)); return st.findIndex(r => r.teamId === team.id) + 1; })();
  const att = c.history?.at?.(-1)?.occupancy ?? 0.75;
  return clamp(0.55 + c.popularity / 100 * 0.45 + (5.5 - lastRank) * 0.025 + champs * 0.05 + (att - 0.75) * 0.4 + starPower(state, team) / 100 * 0.15 + (c.market - 1) * 0.5 + (c.brand - 50) / 100 * 0.3, 0.45, 1.6);
}

// ---------------- 중계권 · 리그 배당 ----------------
export function broadcastShares(state, rankOrder) {
  const pool = int(fr(state, 'league.mediaPool') * econIndex(state, state.year));
  const eq = fr(state, 'league.equalShare');
  const n = rankOrder.length;
  const equal = int(pool * eq / n);
  const perfPool = pool - equal * n;
  const weights = rankOrder.map((_, i) => n - i); // 1위 n … 10위 1
  const wsum = weights.reduce((a, b) => a + b, 0);
  const out = {};
  let given = 0;
  rankOrder.forEach((id, i) => { const v = i === n - 1 ? perfPool - given : int(perfPool * weights[i] / wsum); given += v; out[id] = { equal, performance: v }; });
  return out;
}
/** 포스트시즌 배당(확인된 KBO 비율): 입장 수입 - 제반 비용 → 정규 1위 20% → 나머지를 KS 우승 50%·준우승 24%·PO 패 14%·준PO 패 9%·WC 패 3% */
export function postseasonDistribution(state, gate, { regularFirst, champion, runnerUp, poLoser, spoLoser, wcLoser }) {
  const sh = fr(state, 'league.postseasonShare');
  const pool = int(gate * (1 - fr(state, 'league.postseasonCostRate')));
  const first = int(pool * sh.regularFirst);
  const rest = pool - first;
  const out = {};
  const add = (id, v) => { if (id) out[id] = (out[id] || 0) + v; };
  add(regularFirst, first);
  const fl = Math.floor; // 내림: 배분 합계가 배당금 풀을 넘지 않도록
  add(champion, fl(rest * sh.champion)); add(runnerUp, fl(rest * sh.runnerUp)); add(poLoser, fl(rest * sh.poLoser)); add(spoLoser, fl(rest * sh.spoLoser)); add(wcLoser, fl(rest * sh.wcLoser));
  return { pool, first, rest, shares: out };
}

// ---------------- 운영비 ----------------
export const travelCost = (state, fromCity, toCity) => int(cityKm(fromCity, toCity) * 2 * fr(state, 'operations.travelPerKm'));
/** 하루 선수단 공통 비용(식비·훈련·의료) */
export function dailyTeamCosts(state, team) {
  const n = team.roster.length + (team.devRoster?.length || 0);
  const injured = team.roster.filter(id => state.players[id]?.injury).length;
  const healMult = 1 / facilityEffects.healSpeed(team, state); // 의료 시설이 좋으면 재활 기간이 짧아 비용도 감소
  return {
    meals: int(n * fr(state, 'operations.mealsPerPlayerDay')),
    training: int(fr(state, 'operations.trainingPerDay')),
    medical: int(injured * fr(state, 'operations.medicalPerInjuredDay') * healMult)
  };
}

// ---------------- 부채 ----------------
export function debtOf(team) { return (team.club?.loans || []).reduce((a, l) => a + l.balance, 0); }
/** 신용 한도: 인기·시장·구단주 신뢰·최근 매출 기반 (만원) */
export function creditLimit(state, team) {
  const c = team.club;
  const k = fr(state, 'credit');
  const lastIncome = c.history?.at?.(-1)?.income ?? 4500000;
  return int(lastIncome * (k.base + c.popularity / 100 * k.popularity + (c.owner?.trust ?? 50) / 100 * k.trust));
}
export const monthlyInterest = loan => int(loan.balance * loan.rate / 12);
/** 영입 가능 자금: 현금 + 남은 신용 한도 - 최소 보유 현금(직전 시즌 매출 × 비율). 구단 재정 데이터가 없으면 제한 없음 */
export function spendingRoom(state, team) {
  const c = team?.club;
  if (!c) return Infinity;
  const inc = c.history?.at?.(-1)?.income ?? 4500000;
  return int(c.cash + Math.max(0, creditLimit(state, team) - debtOf(team)) - inc * fr(state, 'owner.reserveRate'));
}

// ---------------- 예산 ----------------
export function budgetOf(team, year) { return team.club?.budgets?.[year] || null; }
/** 항목별 사용액(해당 회계 연도) */
export function budgetUsage(state, team, year) {
  const b = team.club?.books?.[year] || emptyBook();
  const o = b.out;
  const playerCommit = null; // 선수단은 contracts.financeSummary 의 committed 를 쓴다(계약 약정액 기준)
  void playerCommit;
  return {
    coaching: (o.staff || 0),
    scouting: (o.scouting || 0),
    development: (o.development || 0),
    marketing: (o.marketing || 0),
    facilities: (o.facilityInvest || 0),
    operations: (o.front || 0) + (o.travel || 0) + (o.lodging || 0) + (o.meals || 0) + (o.training || 0) + (o.equipment || 0) + (o.medical || 0) + (o.stadium || 0) + (o.misc || 0) + (o.facilityMaint || 0) + (o.interest || 0)
  };
}
export const BUDGET_ITEMS = BUDGET_KEYS;
