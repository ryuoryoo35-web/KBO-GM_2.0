// 계약 · 연봉 · 재정 엔진
// - 계약은 선수 기록과 분리된 독립 데이터(state.contracts[contractId])이며 선수 id로만 연결된다.
// - 금액 단위는 만원. 연봉은 정규시즌 일정에 따라 매일 나누어 지급(재정 반영)된다.
// - 샐러리캡 계산(상위 40명, 외국인·신인 제외)과 FA 자격·등급 판정은 state.rules(리그 규정 설정)를 따른다.
import { clamp } from '../core/rng.js';
import { DEFAULT_RULES, ruleValue, capFor, minSalaryFor } from '../data/league-rules.js';
import { post, spendingRoom, splitInt } from './finance.js';

export const CONTRACT_TYPES = { rookie: '신인', salary: '일반 연봉', fa: 'FA', multi: '다년', foreign: '외국인', short: '단기', develop: '육성' };
export const CONTRACT_STATUS = { active: '계약 중', expired: '만료', released: '방출', retired: '은퇴', terminated: '해지' };
export const STRATEGIES = {
  contend: '우승 도전형', balanced: '균형 운영형', rebuild: '리빌딩형', develop: '유망주 육성형', frugal: '재정 안정형'
};
// 연간 예산 = 해당 연도 샐러리캡 × 계수 (게임 기본 규칙). 외국인 연봉·방출 잔여금·FA 보상금까지 모두 이 예산에서 나간다.
export const WEALTH_BUDGET = { HIGH: 1.18, MID: 1.0, LOW: 0.86 };

export const rulesOf = state => state.rules || DEFAULT_RULES;
export const minSalary = (state, year) => minSalaryFor(rulesOf(state), year ?? (state.phase === 'offseason' ? state.year + 1 : state.year));
/** 계약 체결 시점에서의 '다가오는 시즌' — 오프시즌 계약은 다음 해부터 시작 */
export const contractYear = state => (state.phase === 'offseason' ? state.year + 1 : state.year);

function nextId(state, key, prefix) {
  state.seq ||= {};
  state.seq[key] = (state.seq[key] || 0) + 1;
  return `${prefix}${state.seq[key]}`;
}

// ---------------- 성적 · 시장 가치 ----------------

/** 최근 성적 점수(-1~+1): 진행 중 시즌 기록과 직전 시즌 커리어 기록을 출전량으로 가중 */
export function perfScore(state, p) {
  const rows = [];
  const cur = state.seasonStats?.[p.id];
  if (cur) rows.push({ ...cur, w: 1 });
  const last = (p.career || [])[p.career.length - 1];
  if (last && last.year !== state.year) rows.push({ ...last, w: 0.8 });
  let num = 0, den = 0;
  for (const r of rows) {
    if (p.isPitcher) {
      const outs = r.pit?.outs || 0;
      if (!outs) continue;
      const era = (r.pit.er * 27) / outs;
      const vol = Math.min(1, outs / (p.pos === 'SP' ? 420 : 165));
      num += clamp((4.4 - era) / 1.4, -1, 1) * vol * r.w; den += vol * r.w;
    } else {
      const b = r.bat; const pa = b?.pa || 0;
      if (!pa) continue;
      const ab = b.ab || 1;
      const obp = (b.h + b.bb + b.hbp) / Math.max(1, ab + b.bb + b.hbp + b.sf);
      const slg = (b.h + b.d2 + 2 * b.d3 + 3 * b.hr) / ab;
      const vol = Math.min(1, pa / 420);
      num += clamp((obp + slg - 0.72) / 0.16, -1, 1) * vol * r.w; den += vol * r.w;
    }
  }
  return den ? clamp(num / Math.max(den, 0.6), -1, 1) : 0;
}

/** 통산 요약(연봉 협상·FA 화면 표시용) */
export function careerSummary(p) {
  const tot = { seasons: 0, pa: 0, h: 0, ab: 0, hr: 0, outs: 0, er: 0, w: 0, sv: 0 };
  for (const r of p.career || []) {
    tot.seasons += 1;
    tot.pa += r.bat?.pa || 0; tot.h += r.bat?.h || 0; tot.ab += r.bat?.ab || 0; tot.hr += r.bat?.hr || 0;
    tot.outs += r.pit?.outs || 0; tot.er += r.pit?.er || 0; tot.w += r.pit?.w || 0; tot.sv += r.pit?.sv || 0;
  }
  return tot;
}

/** 실효 능력: 능력치 + 최근 성적 + 나이(성장 여지/노화) */
export function effectiveRating(state, p) {
  let eff = p.ovr + perfScore(state, p) * 2.5;
  if (p.age <= 26) eff += Math.max(0, (p.potential ?? p.ovr) - p.ovr) * 0.25;
  if (p.age >= 31) eff -= (p.age - 30) * 1.0;
  if (p.age >= 34) eff -= (p.age - 33) * 1.5;
  if (p.injury) eff -= Math.min(6, p.injury.days / 25);
  return eff;
}

/** 연봉 물가 지수: 샐러리캡 인상률을 따라 시장 연봉 수준도 오른다 (기준 2027년 = 1) */
export const SALARY_BASE_YEAR = 2027;
export function salaryIndex(state, year = contractYear(state)) {
  const r = rulesOf(state);
  return capFor(r, year) / capFor(r, SALARY_BASE_YEAR);
}

/** 시장 가치(연평균, 만원): FA 시장에서 받을 만한 연봉 수준 */
export function marketValue(state, p) {
  const eff = effectiveRating(state, p);
  const role = p.pos === 'RP' || p.pos === 'CL' ? 0.72 : p.pos === 'SP' ? 1.05 : 1;
  const v = minSalary(state) + 24000 * Math.pow(2, (eff - 52) / 5) * role * salaryIndex(state);
  return roundMoney(clamp(v, minSalary(state), 300000));
}

/** 보류 선수(FA 이전) 연봉 수준: 시장 가치 × 연차 비율 */
export function reserveSalary(state, p, mv = marketValue(state, p)) {
  const svc = p.faService ?? p.serviceYears ?? 0;
  const frac = clamp(0.15 + 0.1 * svc, 0.15, 0.85);
  return roundMoney(Math.max(minSalary(state), mv * frac));
}

export const roundMoney = v => Math.round(v / 100) * 100;

// ---------------- 계약 생성 · 조회 ----------------

/**
 * 계약 생성. salaryByYear를 직접 주거나 aav(연평균)로 균등 배분.
 * options: [{ metric: 'pa'|'outs'|'g', threshold, amount }] — 해당 연도 기록 달성 시 지급(비보장)
 * incentives: [{ metric: 'postseason'|'award', amount }] — 팀 포스트시즌 진출·개인 수상 시 지급(비보장)
 */
export function createContract(state, spec) {
  const startYear = spec.startYear ?? contractYear(state);
  const years = Math.max(1, Math.round(spec.years || 1));
  const salaryByYear = {};
  for (let i = 0; i < years; i++) {
    const y = startYear + i;
    salaryByYear[y] = roundMoney(spec.salaryByYear?.[y] ?? spec.aav ?? minSalary(state));
  }
  const signingBonus = roundMoney(spec.signingBonus || 0);
  const totalSalary = Object.values(salaryByYear).reduce((a, b) => a + b, 0);
  const options = (spec.options || []).map(o => ({ metric: o.metric, threshold: o.threshold, amount: roundMoney(o.amount) }));
  const incentives = (spec.incentives || []).map(o => ({ metric: o.metric, amount: roundMoney(o.amount) }));
  const maxOptions = years * (options.reduce((a, o) => a + o.amount, 0) + incentives.reduce((a, o) => a + o.amount, 0));
  const c = {
    id: nextId(state, 'contract', 'C'),
    playerId: spec.playerId,
    teamId: spec.teamId,
    type: spec.type || (years > 1 ? 'multi' : 'salary'),
    startYear, endYear: startYear + years - 1, years,
    salaryByYear, signingBonus,
    guaranteed: totalSalary + signingBonus,
    totalValue: totalSalary + signingBonus + maxOptions,
    options, incentives,
    usd: spec.usd || null,
    status: 'active',
    signedDate: spec.date || null,
    origin: spec.origin || 'signing',
    paid: {},            // 연도별 실지급 연봉
    optionsPaid: {},     // 연도별 옵션·인센티브 실지급액
    history: [{ date: spec.date || null, year: state.year, event: '계약 체결', teamId: spec.teamId, note: spec.note || '' }]
  };
  state.contracts ||= {};
  state.contracts[c.id] = c;
  const p = state.players[spec.playerId];
  if (p) {
    const prev = p.contractId && state.contracts[p.contractId];
    if (prev && prev.status === 'active' && prev.id !== c.id) closeContract(state, prev, 'expired', '새 계약 체결');
    p.contractId = c.id;
    (p.contractHistory ||= []).push(c.id);
    syncLegacySalary(state, p);
  }
  return c;
}

export function closeContract(state, c, status, note = '') {
  if (!c || c.status !== 'active') return;
  c.status = status;
  c.closedYear = state.year;
  c.history.push({ year: state.year, event: CONTRACT_STATUS[status] || status, teamId: c.teamId, note });
}

export function contractOf(state, p) { return p?.contractId ? state.contracts?.[p.contractId] : null; }
export const salaryIn = (c, year) => (c ? c.salaryByYear[year] ?? 0 : 0);

/** 선수 객체의 salary/contractYears(이전 버전 필드)를 현재 계약 기준으로 맞춘다 */
export function syncLegacySalary(state, p) {
  const c = contractOf(state, p);
  if (!c) return;
  const y = c.salaryByYear[state.year] != null ? state.year : c.startYear;
  p.salary = c.salaryByYear[y] ?? p.salary;
  p.contractYears = Math.max(0, c.endYear - Math.max(state.year, c.startYear) + 1);
}

/** 남은 계약 기간(이번 시즌 포함 여부는 현재 시점 기준) */
export function yearsLeft(state, c) {
  if (!c || c.status !== 'active') return 0;
  const from = contractYear(state);
  return Math.max(0, c.endYear - from + 1);
}

/** 시즌 잔여 비율: 정규시즌 중이면 남은 일정 비율, 포스트시즌·오프시즌이면 올해 연봉은 지급 완료 */
export function seasonRemaining(state) {
  if (state.phase !== 'regular') return 0;
  const n = state.schedule?.length || 1;
  return clamp(1 - (state.dayIndex || 0) / n, 0, 1);
}

/** 잔여 보장 금액: 올해 남은 연봉 + 이후 연도 연봉 (계약금은 체결 시 지급되어 제외) */
export function remainingGuaranteed(state, c) {
  if (!c || c.status !== 'active') return 0;
  let sum = 0;
  if (state.phase === 'regular' && c.salaryByYear[state.year] != null) sum += c.salaryByYear[state.year] * seasonRemaining(state);
  for (const [y, s] of Object.entries(c.salaryByYear)) if (Number(y) > state.year) sum += s;
  return roundMoney(sum);
}

/** 계약 기간 검증 */
export function validateContractSpec(state, spec) {
  const errors = [];
  const r = rulesOf(state);
  const maxYears = spec.type === 'fa' ? ruleValue(r.fa.maxYears) : spec.type === 'foreign' ? 3 : 6;
  if (!Number.isInteger(spec.years) || spec.years < 1) errors.push('계약 기간은 1년 이상 정수여야 합니다.');
  else if (spec.years > maxYears) errors.push(`이 계약 유형의 최대 기간은 ${maxYears}년입니다.`);
  if (!(spec.aav >= minSalary(state))) errors.push(`연봉은 최저 연봉(${minSalary(state).toLocaleString()}만원) 이상이어야 합니다.`);
  if ((spec.signingBonus || 0) < 0) errors.push('계약금은 0 이상이어야 합니다.');
  for (const o of spec.options || []) if (!(o.amount > 0 && o.threshold > 0)) errors.push('옵션 금액과 조건은 0보다 커야 합니다.');
  return errors;
}

// ---------------- 재정 ----------------

export function ensureFinance(state, team) {
  team.finance ||= { ledger: [], years: {}, capHistory: [], overStreak: 0, budget: {} };
  return team.finance;
}
export function budgetFor(state, team, year) {
  const f = ensureFinance(state, team);
  // v0.5: 구단 재정(예산 배분)이 있으면 그 해 선수단 예산을 쓴다
  const cb = team.club?.budgets?.[year]?.player;
  if (cb != null) return (f.budget[year] = cb);
  if (f.budget[year] == null) f.budget[year] = roundMoney(capFor(rulesOf(state), year) * (WEALTH_BUDGET[team.wealth] ?? 1));
  return f.budget[year];
}
const EMPTY_YEAR = () => ({ salary: 0, foreign: 0, bonus: 0, release: 0, compPaid: 0, compRecv: 0, options: 0, penalty: 0, scouting: 0 });
export function financeYear(state, team, year) {
  const f = ensureFinance(state, team);
  return (f.years[year] ||= EMPTY_YEAR());
}
/** 지출(+)/수입(-) 기록. ledger 는 일별 연봉을 제외한 개별 거래만 남긴다. */
export function charge(state, teamId, cat, amount, note, { year = contractYear(state), log = true, date = null } = {}) {
  const team = state.teams.find(t => t.id === teamId);
  if (!team || !amount) return;
  const fy = financeYear(state, team, year);
  fy[cat] = (fy[cat] || 0) + amount;
  // v0.5: 구단 장부(현금·월별·항목별)에도 같은 거래를 기록
  if (team.club) post(state, team, cat, amount, note || '', { year, log, date });
  if (log) {
    const f = ensureFinance(state, team);
    f.ledger.push({ year, cat, amount: Math.round(amount), note, date });
    if (f.ledger.length > 400) f.ledger.splice(0, f.ledger.length - 400);
  }
}

export function activeContracts(state, teamId) {
  return Object.values(state.contracts || {}).filter(c => c.status === 'active' && c.teamId === teamId);
}

/** 샐러리캡 산입액: 연봉 + FA 계약금 연평균 안분 + (시즌 종료 후) 옵션 실지급액 */
export function capCharge(c, year) {
  if (!c.salaryByYear[year] && c.salaryByYear[year] !== 0) return 0;
  return (c.salaryByYear[year] || 0) + (c.signingBonus ? c.signingBonus / c.years : 0) + (c.optionsPaid?.[year] || 0);
}

/** 샐러리캡 대상 연봉 총액: 상위 N명(외국인·해당 연도 신인 제외) */
export function capPayroll(state, teamId, year = contractYear(state)) {
  const r = rulesOf(state).salaryCap;
  const rows = [];
  for (const c of activeContracts(state, teamId)) {
    const p = state.players[c.playerId];
    if (!p || p.teamId !== teamId) continue;
    if (r.excludeForeign && p.foreign) continue;
    if (r.excludeRookies && p.rookieYear === year) continue;
    const v = capCharge(c, year);
    if (v > 0) rows.push(v);
  }
  rows.sort((a, b) => b - a);
  return roundMoney(rows.slice(0, r.topN).reduce((a, b) => a + b, 0));
}

/** 선수단 연봉 총액(해당 연도, 외국인 포함 전체 소속 선수) */
export function totalPayroll(state, teamId, year = contractYear(state)) {
  let s = 0;
  for (const c of activeContracts(state, teamId)) s += c.salaryByYear[year] || 0;
  return roundMoney(s);
}

/** 재정 요약 (재정 화면·AI 예산 판단 공용) */
export function financeSummary(state, teamId, year = contractYear(state)) {
  const team = state.teams.find(t => t.id === teamId);
  const fy = financeYear(state, team, year);
  const contracts = activeContracts(state, teamId);
  let domestic = 0, foreign = 0, guaranteedFuture = 0;
  const futureByYear = {};
  for (const c of contracts) {
    const s = c.salaryByYear[year] || 0;
    if (c.type === 'foreign') foreign += s; else domestic += s;
    guaranteedFuture += remainingGuaranteed(state, c);
    for (const [y, v] of Object.entries(c.salaryByYear)) if (Number(y) > year) futureByYear[y] = (futureByYear[y] || 0) + v;
  }
  const budget = budgetFor(state, team, year);
  const payroll = domestic + foreign;
  // v0.5: 구단 재정이 있으면 스카우팅은 별도 스카우트 예산에서 나가므로 선수단 예산에서 뺀다
  const oneOff = fy.bonus + fy.release + fy.compPaid - fy.compRecv + fy.options + fy.penalty + (team.club ? 0 : fy.scouting);
  const committed = payroll + oneOff;
  const cap = capFor(rulesOf(state), year);
  const capUsed = capPayroll(state, teamId, year);
  // v0.5: 예산 여유와 별개로 실제 자금(현금 + 남은 신용 한도 - 최소 보유 현금)이 부족하면 그만큼만 쓸 수 있다
  const liquidity = spendingRoom(state, team);
  return {
    year, budget, payroll, domestic, foreign, guaranteedFuture: roundMoney(guaranteedFuture), futureByYear,
    spent: { ...fy }, oneOff, committed, budgetRoom: budget - committed, liquidity: Number.isFinite(liquidity) ? liquidity : null,
    available: Math.min(budget - committed, liquidity),
    cap, capUsed, capRoom: cap - capUsed, overStreak: team.finance?.overStreak || 0
  };
}

/** 정규시즌 하루치 연봉 지급 */
export function payDailySalaries(state) {
  const n = state.schedule?.length || 144;
  for (const c of Object.values(state.contracts || {})) {
    if (c.status !== 'active' || !c.teamId) continue;
    const s = c.salaryByYear[state.year];
    if (!s) continue;
    const amt = splitInt(s, n, state.dayIndex); // 정수 분할: 시즌 전체 합계가 연봉과 정확히 일치
    c.paid[state.year] = (c.paid[state.year] || 0) + amt;
    charge(state, c.teamId, c.type === 'foreign' ? 'foreign' : 'salary', amt, '', { year: state.year, log: false });
  }
}

/** 시즌 종료: 옵션·인센티브 지급, 샐러리캡 판정·제재금 */
export function settleSeasonContracts(state, { postseasonTeams = [], awardWinners = new Set() } = {}) {
  const y = state.year;
  for (const c of Object.values(state.contracts || {})) {
    if (c.status !== 'active' || c.salaryByYear[y] == null) continue;
    const st = state.seasonStats?.[c.playerId];
    let paid = 0;
    for (const o of c.options) {
      const v = o.metric === 'pa' ? st?.bat.pa : o.metric === 'outs' ? st?.pit.outs : o.metric === 'g' ? (st ? Math.max(st.bat.g, st.pit.g) : 0) : 0;
      if ((v || 0) >= o.threshold) paid += o.amount;
    }
    for (const o of c.incentives) {
      if (o.metric === 'postseason' && postseasonTeams.includes(c.teamId)) paid += o.amount;
      if (o.metric === 'award' && awardWinners.has(c.playerId)) paid += o.amount;
    }
    if (paid) {
      c.optionsPaid[y] = paid;
      const p = state.players[c.playerId];
      charge(state, c.teamId, 'options', paid, `${p?.name || c.playerId} 옵션·인센티브 지급`, { year: y });
    }
  }
  const rates = rulesOf(state).salaryCap.penaltyRates;
  const cap = capFor(rulesOf(state), y);
  for (const team of state.teams) {
    const f = ensureFinance(state, team);
    const used = capPayroll(state, team.id, y);
    const over = Math.max(0, used - cap);
    f.overStreak = over > 0 ? (f.overStreak || 0) + 1 : 0;
    const penalty = over > 0 ? roundMoney(over * rates[Math.min(rates.length, f.overStreak) - 1]) : 0;
    if (penalty) charge(state, team.id, 'penalty', penalty, `샐러리캡 초과 제재금 (초과 ${over.toLocaleString()}만원, ${f.overStreak}회 연속)`, { year: y });
    const fy = financeYear(state, team, y);
    f.capHistory.push({ year: y, cap, used, over, penalty, streak: f.overStreak, spent: Object.values(fy).reduce((a, b) => a + b, 0) - 2 * fy.compRecv, budget: budgetFor(state, team, y) });
    f.ledger.push({ year: y, cat: 'salary', amount: Math.round(fy.salary + fy.foreign), note: `${y}시즌 연봉 지급 합계` });
  }
}

// ---------------- FA 자격 · 등급 ----------------

export function faRequiredSeasons(state, p) {
  const fa = rulesOf(state).fa;
  if ((p.faCount || 0) > 0) return (p.faServiceAtLast || 0) + ruleValue(fa.requalifySeasons);
  const edu = p.education === '전문대졸' ? ruleValue((state.rules?.draft || DEFAULT_RULES.draft).juniorCollegeFaAs ?? DEFAULT_RULES.draft.juniorCollegeFaAs) : p.education;
  return edu === '대졸' ? fa.seasonsCollege : fa.seasonsHighSchool;
}
export function faEligible(state, p) {
  if (!p || p.foreign || p.retired) return false;
  return (p.faService || 0) >= faRequiredSeasons(state, p);
}
/** FA 취득 예정 연도(그 시즌 종료 후 자격) — 매 시즌 등록일수를 채운다고 가정 */
export function faExpectedYear(state, p) {
  if (!p || p.foreign) return null;
  const need = faRequiredSeasons(state, p) - (p.faService || 0);
  const base = state.phase === 'offseason' ? state.year : state.year - 1;
  return need <= 0 ? base : base + need;
}

/** FA 등급: 직전 시즌 연봉 순위(구단 내·리그 전체, 외국인 제외) + 나이 + FA 횟수 */
export function faGrade(state, p, teamId = p.teamId, year = state.year) {
  const fa = rulesOf(state).fa;
  if ((p.faCount || 0) >= 2) return 'C';
  if ((p.age || 0) >= fa.gradeCAge && !(p.faCount > 0)) return 'C';
  const sal = q => salaryIn(contractOf(state, q), year) || q.salary || 0;
  const domestic = Object.values(state.players).filter(q => !q.retired && !q.foreign && q.teamId);
  const mine = sal(p);
  const leagueRank = domestic.filter(q => sal(q) > mine).length + 1;
  const teamRank = domestic.filter(q => q.teamId === teamId && sal(q) > mine).length + 1;
  let g = teamRank <= fa.gradeA.teamRank && leagueRank <= fa.gradeA.leagueRank ? 'A'
    : teamRank <= fa.gradeB.teamRank && leagueRank <= fa.gradeB.leagueRank ? 'B' : 'C';
  if ((p.faCount || 0) === 1 && g === 'A') g = 'B';
  return g;
}
export function faCompensation(state, p, grade, prevSalary) {
  const rate = rulesOf(state).fa.compensation[grade] || 0;
  return roundMoney(prevSalary * rate);
}

// ---------------- 방출 비용 ----------------

/** 방출 시 비용·영향 미리보기 */
export function releasePreview(state, p) {
  const c = contractOf(state, p);
  const remaining = remainingGuaranteed(state, c);
  const mv = marketValue(state, p);
  const yl = yearsLeft(state, c);
  const future = c ? Object.entries(c.salaryByYear).filter(([y]) => Number(y) > state.year).reduce((a, [, v]) => a + v, 0) : 0;
  // 다른 구단이 웨이버로 데려갈 가능성: 시장 가치 대비 잔여 연봉이 낮을수록 높다
  const perYear = remaining / Math.max(1, yl || 1);
  const claimLikely = mv >= perYear * 1.1 && p.ovr >= 50;
  return {
    contract: c, yearsLeft: yl, remaining, future, marketValue: mv, claimLikely,
    satisfaction: p.satisfaction ?? 60,
    moraleHit: (p.personality === '리더' || (p.serviceYears || 0) >= 10) ? 3 : 1,
    cost: claimLikely ? 0 : remaining, costIfUnclaimed: remaining
  };
}
