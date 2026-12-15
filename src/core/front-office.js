// 프런트 오피스: 계약 만료·연봉 협상·FA 시장·외국인 시장·트레이드·방출/웨이버·AI 구단 운영을 일정에 연결한다.
// 흐름: 정규시즌(일별 연봉 지급·등록일수·웨이버) → 시즌 종료(옵션·샐러리캡 정산, FA 일수 인정)
//       → 오프시즌 개장(계약 만료·FA 공시·외국인 후보) → 시장 진행(일 단위, AI도 같은 규칙으로 행동) → 다음 시즌.
// 프런트 오피스 난수는 경기 난수(state.rngState)와 분리된 별도 스트림(state.foRngState)을 쓴다 → 경기 결과 재현성 유지.
import { humanGM } from './control.js';
import { createRng, clamp } from './rng.js';
import { DEFAULT_RULES, ruleValue } from '../data/league-rules.js';
import {
  createContract, closeContract, contractOf, marketValue, reserveSalary, faEligible, faGrade, faCompensation, salaryIn,
  ensureFinance, budgetFor, charge, payDailySalaries, settleSeasonContracts, remainingGuaranteed, releasePreview,
  financeSummary, roundMoney, minSalary, rulesOf, contractYear, validateContractSpec, syncLegacySalary, perfScore
} from '../engines/contracts.js';
import { makePrefs, playerAsk, respondToOffer, chooseOffer, offerUtility, offerValue, teamPower, RESULT_KO } from '../engines/negotiation.js';
import { playerTradeValue, validateTrade, evaluateTrade, counterProposal, executeTrade, findAiTrade, movePlayer, tradeWindowOpen, recordStint } from '../engines/trade.js';
import { buildForeignPool, canAddForeign, foreignSlots, scoutedOvr, usdToManwon, validateForeignOffer, generateForeignCandidate } from '../engines/foreign.js';
import { autoAssignSquads } from '../engines/ai.js';
import { developPlayer, shouldRetire } from '../engines/development.js';
import { toDate } from './calendar.js';
import { clubOnTx } from './club.js';
import { recordMove } from './league-history.js';
import { perceivedPotential } from '../engines/scouting.js';

const TEAM_CITY_BIAS = 0.6;
export const STRATEGY_FA = {
  contend: { max: 3, spend: 1.0, bid: 0.75, over: 1.04 },
  balanced: { max: 2, spend: 0.85, bid: 0.5, over: 0.99 },
  rebuild: { max: 1, spend: 0.6, bid: 0.35, over: 0.96 },
  develop: { max: 1, spend: 0.65, bid: 0.35, over: 0.97 },
  frugal: { max: 1, spend: 0.5, bid: 0.3, over: 0.94 }
};

export function emptyMarket() {
  return {
    open: false, day: 0, fa: [], foreignPool: [], freeAgents: [], offers: {}, status: {}, negotiations: {},
    renewals: [], waivers: [], scouting: {}, scoutActions: 0, proposals: [], pendingTrade: null, rejected: {},
    signedBy: {}, foreignReplacements: {}
  };
}

export function frontRng(state) {
  const r = createRng(1);
  r.state = state.foRngState ?? ((state.seed ^ 0x5bd1e995) >>> 0);
  return r;
}
const saveRng = (state, r) => { state.foRngState = r.state; };
const team = (state, id) => state.teams.find(t => t.id === id);
const dayLabel = state => (state.phase === 'regular' ? state.schedule[state.dayIndex]?.date || `${state.year}` : state.phase === 'postseason' ? `${state.year} 포스트시즌` : `${state.year} 오프시즌 ${state.market?.day ?? 0}일차`);

export function logTx(state, type, { teamId = null, pids = [], note = '', amount = null, otherTeamId = null } = {}) {
  state.transactions ||= [];
  state.transactions.push({ year: state.year, date: dayLabel(state), type, teamId, otherTeamId, pids, names: pids.map(id => state.players[id]?.name || id), note, amount });
  if (state.transactions.length > 3000) state.transactions.splice(0, state.transactions.length - 3000);
  clubOnTx(state, type, { teamId, otherTeamId, pids }); // v0.5: 스타 선수 영입·이탈에 대한 팬 반응
}
function news(state, text, teamId = null) {
  state.news.unshift({ date: dayLabel(state), text, teamId });
  if (state.news.length > 200) state.news.length = 200;
}

// ---------------- 초기화 ----------------

/** 선수 프런트 오피스 필드 초기화 */
export function initPlayerFront(state, p, rng, { initial = false } = {}) {
  p.education ||= rng.chance(0.3) ? '대졸' : '고졸';
  if (p.faService == null) p.faService = initial ? Math.round((p.serviceYears || 0) * (0.75 + rng.next() * 0.25)) : 0;
  p.regDays ||= 0;
  p.faCount ||= 0;
  p.satisfaction ??= Math.round(clamp(rng.normal(65, 10), 30, 95));
  const t = p.teamId && team(state, p.teamId);
  p.prefs ||= makePrefs(rng, p, t && rng.chance(TEAM_CITY_BIAS) ? t.city : rng.pick(state.teams).city);
  p.teamHistory ||= p.teamId ? [{ year: state.year, from: null, to: p.teamId, how: initial ? '창단 로스터' : '입단' }] : [];
}

function initialContract(state, p, rng) {
  const year = state.year;
  if (p.foreign) {
    const years = rng.chance(0.25) ? 2 : 1;
    const usd = Math.round((p.salary || 100000) / ruleValue(rulesOf(state).foreign.usdToManwon) / 10000) * 10000;
    return createContract(state, { playerId: p.id, teamId: p.teamId, type: 'foreign', startYear: year, years, aav: p.salary, usd, origin: 'initial', note: '창단 로스터' });
  }
  if ((p.serviceYears || 0) === 0 && p.age <= 24) return createContract(state, { playerId: p.id, teamId: p.teamId, type: 'rookie', startYear: year, years: 1, aav: minSalary(state), origin: 'initial', note: '신인 계약' });
  const mv = marketValue(state, p);
  if (faEligible(state, p) && rng.chance(0.7)) {
    // 이미 FA 계약을 맺은 베테랑: 남은 기간 1~4년
    const years = rng.int(1, 4);
    p.faCount = 1; p.faServiceAtLast = p.faService;
    return createContract(state, { playerId: p.id, teamId: p.teamId, type: 'fa', startYear: year, years, aav: mv * clamp(rng.normal(0.95, 0.12), 0.7, 1.25), origin: 'initial', note: '기존 FA 계약(남은 기간)' });
  }
  return createContract(state, { playerId: p.id, teamId: p.teamId, type: 'salary', startYear: year, years: 1, aav: reserveSalary(state, p, mv), origin: 'initial', note: '연봉 계약' });
}

/** 새 게임 생성 직후 호출: 규정·계약·재정·시장 데이터 생성 */
export function initFrontOffice(state) {
  const rng = createRng((state.seed ^ 0x5bd1e995) >>> 0);
  state.rules = JSON.parse(JSON.stringify(DEFAULT_RULES));
  state.contracts = {}; state.seq = {}; state.transactions = []; state.tradeHistory = []; state.stints = {};
  state.market = emptyMarket();
  state.offseason = null;
  for (const t of state.teams) { ensureFinance(state, t); budgetFor(state, t, state.year); }
  for (const t of state.teams) for (const id of t.roster) {
    const p = state.players[id];
    initPlayerFront(state, p, rng, { initial: true });
    initialContract(state, p, rng);
  }
  state.foRngState = rng.state;
  return state;
}

/** 계약이 없는 소속 선수(신인 입단 등)에게 계약 부여 */
export function ensureContracts(state) {
  const rng = frontRng(state);
  for (const t of state.teams) for (const id of t.roster) {
    const p = state.players[id];
    initPlayerFront(state, p, rng);
    const c = contractOf(state, p);
    if (c && c.status === 'active' && c.endYear >= state.year) continue;
    if ((p.serviceYears || 0) === 0) createContract(state, { playerId: p.id, teamId: t.id, type: 'rookie', startYear: state.year, years: 1, aav: minSalary(state), origin: 'rookie', note: '신인 입단' });
    else createContract(state, { playerId: p.id, teamId: t.id, type: 'salary', startYear: state.year, years: 1, aav: reserveSalary(state, p), origin: 'auto', note: '자동 연봉 계약' });
  }
  saveRng(state, rng);
}

// ---------------- 정규시즌 연결 ----------------

/** 정규시즌 하루 종료 처리 (simDay 에서 호출): 연봉 지급, 1군 등록일수, 웨이버, AI 외국인 교체 */
export function frontDaily(state) {
  if (!state.contracts) return;
  payDailySalaries(state);
  const day = state.schedule[state.dayIndex];
  const prev = state.schedule[state.dayIndex - 1];
  const days = prev ? Math.round((toDate(day.date) - toDate(prev.date)) / 86400000) : 1;
  for (const t of state.teams) for (const id of t.roster) { const p = state.players[id]; if (p.squad === '1군') p.regDays = (p.regDays || 0) + days; }
  processWaivers(state);
  if (state.dayIndex % 7 === 3) aiInSeasonForeign(state);
}

/** 시즌 종료 정산 (finalizeSeason 에서 호출) */
export function closeSeasonFront(state, awards) {
  if (!state.contracts) return;
  const winners = new Set([awards?.mvp, awards?.roy, ...Object.values(awards?.goldenGlove || {}).flat()].filter(Boolean));
  settleSeasonContracts(state, { postseasonTeams: state.postseason?.seeds || [], awardWinners: winners });
  const need = ruleValue(rulesOf(state).fa.seasonDays);
  for (const p of Object.values(state.players)) {
    if (p.retired || !p.teamId) continue;
    p.lastRegDays = p.regDays || 0;
    if ((p.regDays || 0) >= need) p.faService = (p.faService || 0) + 1;
    p.regDays = 0;
    // 만족도: 출전 기회·팀 성적
    const t = team(state, p.teamId);
    const s = state.seasonStats[p.id];
    const used = p.isPitcher ? (s?.pit.outs || 0) / (p.pos === 'SP' ? 420 : 160) : (s?.bat.pa || 0) / 420;
    const expect = p.ovr >= 60 ? 0.8 : p.ovr >= 52 ? 0.4 : 0.1;
    const pct = t.record.w / Math.max(1, t.record.w + t.record.l);
    p.satisfaction = Math.round(clamp((p.satisfaction ?? 60) + (used >= expect ? 3 : -6 * (p.prefs?.playing ?? 1)) + (pct >= 0.55 ? 3 : pct < 0.42 ? -3 : 0) + (60 - (p.satisfaction ?? 60)) * 0.1, 0, 100));
  }
}

// ---------------- 오프시즌 ----------------

export function offseasonDays(state) { return rulesOf(state).offseasonDays || 21; }

/** 오프시즌 개장: 계약 만료 처리, FA 공시, 연봉 협상 대상 지정, 외국인 후보 풀 생성 */
export function openOffseason(state) {
  if (!state.contracts) return;
  const rng = frontRng(state);
  const prevFree = (state.market?.freeAgents || []).filter(id => state.players[id] && !state.players[id].retired && !state.players[id].teamId);
  // 지난해 시장에서 계약하지 못한 외국인 후보 정리(리그 경력이 없는 가상 후보만 삭제)
  for (const id of state.market?.foreignPool || []) { const p = state.players[id]; if (p && !p.teamId && !p.kboExperience) delete state.players[id]; }
  const m = state.market = emptyMarket();
  m.open = true;
  state.offseason = { year: state.year, day: 0, days: offseasonDays(state), done: false, devDone: true };
  const year = state.year;
  // 은퇴 선수 계약 종료
  for (const c of Object.values(state.contracts)) {
    const p = state.players[c.playerId];
    if (c.status === 'active' && (!p || p.retired)) closeContract(state, c, 'retired', '현역 은퇴');
  }
  // 자유계약 선수(무소속) 정리: 고령·저능력은 은퇴, 나머지는 1년 성장·노화 후 시장 잔류
  for (const id of prevFree) {
    const p = state.players[id];
    developPlayer(rng, p, { playing: 0.1 });
    // v0.9: 일괄 기준(35세·OVR 40) 대신 은퇴 확률(나이·기량·미계약 기간·성향)
    if (shouldRetire(rng, p, { free: true, unsignedYears: p.unsignedYears || 0, playing: 0 })) { p.retired = true; p.retiredYear = year; state.history.retired.push({ id, name: p.name, year, teamId: p.lastTeamId || null, age: p.age }); continue; }
    p.unsignedYears = (p.unsignedYears || 0) + 1;
    m.freeAgents.push(id);
  }
  // 만료 계약 처리
  const expiring = Object.values(state.contracts).filter(c => c.status === 'active' && c.endYear <= year);
  for (const c of expiring) {
    const p = state.players[c.playerId];
    const t = team(state, c.teamId);
    if (!p || !t) { closeContract(state, c, 'expired'); continue; }
    if (p.foreign) handleForeignExpiry(state, rng, p, c, t);
    else if (faEligible(state, p)) handleFaEligible(state, rng, p, c, t);
    else handleReserveExpiry(state, rng, p, c, t);
  }
  // 외국인 후보 풀 + 결정일
  m.foreignPool.push(...buildForeignPool(state, rng));
  for (const id of m.foreignPool) {
    const p = state.players[id];
    m.status[id] ||= { kind: 'foreign', open: true, decisionDay: rng.int(2, 8), blocked: [] };
    m.status[id].ask = playerAsk(state, p, null, 'foreign');
  }
  for (const id of m.freeAgents) m.status[id] = { kind: 'free', open: true, decisionDay: rng.int(1, 6), blocked: [], ask: playerAsk(state, state.players[id], null, 'fa') };
  for (const t of state.teams) { budgetFor(state, t, year + 1); autoAssignSquads(t, state.players); }
  news(state, `${year} 오프시즌 개장 — FA ${m.fa.length}명 공시, 외국인 후보 ${m.foreignPool.length}명`);
  saveRng(state, rng);
}

function releaseToMarket(state, p, t, how) {
  t.roster = t.roster.filter(id => id !== p.id);
  p.lastTeamId = t.id;
  p.teamId = null;
  p.squad = '2군';
  (p.teamHistory ||= []).push({ year: state.year, from: t.id, to: null, how });
}

function handleForeignExpiry(state, rng, p, c, t) {
  const m = state.market;
  closeContract(state, c, 'expired', '계약 만료');
  if (humanGM(state, t.id)) {
    // 사용자 구단: 재계약 여부를 협상 화면에서 결정 (미결정 시 시장 종료 때 재계약하지 않음)
    const ask = playerAsk(state, p, t.id, 'foreign');
    ask.aav = Math.max(ask.aav, roundMoney(salaryIn(c, state.year) * (1 + 0.1 + perfScore(state, p) * 0.15)));
    ask.floor = roundMoney(ask.aav * 0.9);
    m.negotiations[p.id] = { kind: 'foreignRenew', teamId: t.id, ask, patience: p.prefs?.patience ?? 4, round: 0, log: [], status: 'open', prevUsd: c.usd };
    m.renewals.push(p.id);
    return;
  }
  const perf = perfScore(state, p);
  const keep = p.ovr >= 58 && p.age < 35 && perf > -0.35 && !(p.injury && p.injury.days > 60);
  if (keep) {
    let usd = Math.round(((c.usd || 500000) * (1.08 + perf * 0.2)) / 10000) * 10000;
    if (p.asia) usd = Math.min(usd, (c.usd || 0) + rulesOf(state).foreign.asiaRaiseUsd);
    createContract(state, { playerId: p.id, teamId: t.id, type: 'foreign', years: 1, aav: usdToManwon(state, usd), usd, origin: 'renewal', note: '외국인 재계약' });
    logTx(state, 'renew', { teamId: t.id, pids: [p.id], note: `외국인 재계약 ${usd.toLocaleString()}달러` });
  } else {
    releaseToMarket(state, p, t, '외국인 재계약 포기');
    p.kboExperience = true;
    p.askUsd = Math.round(clamp((c.usd || 500000) * (0.8 + perf * 0.2), 150000, 1500000) / 10000) * 10000;
    p.wantYears = 1;
    state.market.foreignPool.push(p.id);
    logTx(state, 'release', { teamId: t.id, pids: [p.id], note: '외국인 재계약 포기 → 외국인 시장' });
  }
}

function handleFaEligible(state, rng, p, c, t) {
  const m = state.market;
  const mv = marketValue(state, p);
  const cur = salaryIn(c, state.year) || p.salary;
  // FA 선언: 시장 가치가 현재 연봉보다 높거나 시장을 원하는 선수. 저평가 고령 선수는 선언하지 않고 1년 재계약을 원한다.
  const declare = mv >= cur * 0.9 || p.prefs?.wantsMarket || mv >= 15000;
  if (!declare) return handleReserveExpiry(state, rng, p, c, t, { faEligibleStay: true });
  const grade = faGrade(state, p, t.id, state.year);
  closeContract(state, c, 'expired', 'FA 선언');
  releaseToMarket(state, p, t, 'FA 선언');
  p.faFiledYear = state.year;
  m.fa.push(p.id);
  const wants = p.prefs?.wantsMarket;
  m.status[p.id] = { kind: 'fa', open: true, grade, prevTeam: t.id, prevSalary: cur, decisionDay: rng.int(wants ? 7 : 2, wants ? 16 : 10), blocked: [], ask: playerAsk(state, p, null, 'fa') };
  logTx(state, 'fa-declare', { teamId: t.id, pids: [p.id], note: `FA 선언 (${grade}등급)` });
  if (t.id === state.userTeamId || mv >= 30000) news(state, `[FA] ${p.name}(${t.short}, ${grade}등급) FA 선언`, t.id);
}

function handleReserveExpiry(state, rng, p, c, t, { faEligibleStay = false } = {}) {
  const m = state.market;
  // 재계약 대상 아님(비텐더): 저능력·고연차 선수는 AI가 재계약하지 않고 방출
  if (!humanGM(state, t.id) && p.ovr < 42 && p.age >= 27 && t.roster.length > 50) {
    closeContract(state, c, 'expired', '재계약 포기');
    releaseToMarket(state, p, t, '재계약 포기');
    m.freeAgents.push(p.id);
    logTx(state, 'non-tender', { teamId: t.id, pids: [p.id], note: '재계약 포기 → 자유계약 선수' });
    return;
  }
  const ask = playerAsk(state, p, t.id, 'renewal');
  const neg = { kind: 'renewal', teamId: t.id, ask, patience: p.prefs?.patience ?? 4, round: 0, log: [], status: 'open', faEligibleStay, expiredContract: c.id };
  closeContract(state, c, 'expired', '계약 만료 → 재계약 협상');
  if (humanGM(state, t.id)) { m.negotiations[p.id] = neg; m.renewals.push(p.id); return; }
  // AI 구단도 같은 협상 규칙: 구단 기준안 제시 → 선수 반응 → 역제안 수용 (최대 4라운드)
  let offer = { years: 1, aav: roundMoney(Math.max(minSalary(state), ask.aav * clamp(rng.normal(0.95, 0.03), 0.88, 1.0))) };
  for (let i = 0; i < 4; i++) {
    const res = respondToOffer(state, p, t.id, offer, neg, { kind: 'renewal' });
    if (res.result === 'accept') { signRenewal(state, p, t.id, offer, neg, 'AI 연봉 협상 타결'); return; }
    if (res.result === 'walk' || res.result === 'declareFA') break;
    if (res.counter) offer = { years: res.counter.years, aav: roundMoney((offer.aav + res.counter.aav) / 2 + 100) };
  }
  // 결렬 → 연봉 조정(게임 규칙): 구단안과 선수안의 중간값으로 1년 계약
  arbitrate(state, p, t.id, neg, offer.aav);
}

function signRenewal(state, p, teamId, offer, neg, note) {
  const type = offer.years > 1 ? 'multi' : 'salary';
  createContract(state, { playerId: p.id, teamId, type, years: offer.years, aav: offer.aav, signingBonus: offer.signingBonus || 0, options: offer.options, incentives: offer.incentives, origin: 'renewal', note });
  if (offer.years > 1) recordMove(state, 'extension', { pid: p.id, teamId, years: offer.years, aav: offer.aav, bonus: offer.signingBonus || 0, total: offer.aav * offer.years + (offer.signingBonus || 0) }); // v0.7: 대형 다년 재계약 영구 기록
  if (offer.signingBonus) charge(state, teamId, 'bonus', offer.signingBonus, `${p.name} 계약금`);
  neg.status = 'signed';
  p.satisfaction = Math.round(clamp((p.satisfaction ?? 60) + 3, 0, 100));
  logTx(state, 'renew', { teamId, pids: [p.id], note: `${offer.years}년 연 ${offer.aav.toLocaleString()}만원 (${note})`, amount: offer.aav * offer.years });
}

function arbitrate(state, p, teamId, neg, teamOffer) {
  const aav = roundMoney((teamOffer + neg.ask.aav) / 2);
  createContract(state, { playerId: p.id, teamId, type: 'salary', years: 1, aav, origin: 'arbitration', note: '협상 결렬 → 연봉 조정(게임 규칙: 양측 제시액 중간값)' });
  neg.status = 'arbitrated';
  p.satisfaction = Math.round(clamp((p.satisfaction ?? 60) - 8, 0, 100));
  logTx(state, 'renew', { teamId, pids: [p.id], note: `연봉 조정 ${aav.toLocaleString()}만원 (게임 규칙)`, amount: aav });
}

/** 오프시즌 하루 진행 */
export function advanceOffseasonDay(state) {
  const off = state.offseason;
  if (!off || off.done || state.phase !== 'offseason') return null;
  const m = state.market;
  const rng = frontRng(state);
  m.day += 1; off.day = m.day;
  const events = [];
  const order = state.teams.filter(t => !humanGM(state, t.id)).sort(() => rng.next() - 0.5);
  for (const t of order) {
    if (m.day <= off.days - 3) aiFaBids(state, rng, t);
    if (m.day >= 2) aiForeignBids(state, rng, t);
  }
  // AI 간 트레이드: 하루 몇 쌍만 검토하고, 양쪽 모두 이득이라고 판단할 때만 성사 (오프시즌당 0~4건 수준)
  for (let k = 0; k < 3 && m.day >= 4 && m.day <= off.days - 3; k++) {
    if (!rng.chance(0.3)) continue;
    const [a, b] = order.slice(k * 2, k * 2 + 2);
    if (a && b) {
      const deal = findAiTrade(state, rng, a.id, b.id);
      if (deal) {
        const rec = executeTrade(state, deal, { date: dayLabel(state) });
        logTx(state, 'trade', { teamId: a.id, otherTeamId: b.id, pids: [...deal.aGives, ...deal.bGives], note: tradeNote(state, rec) });
        news(state, `[트레이드] ${tradeNote(state, rec)}`);
        events.push('trade');
      }
    }
  }
  // AI → 사용자 트레이드 제안
  if (m.day >= 3 && m.day <= off.days - 4 && m.proposals.filter(x => x.status === 'open').length < 2 && rng.chance(0.15)) makeAiProposal(state, rng);
  for (const pr of m.proposals) if (pr.status === 'open' && m.day > pr.expires) pr.status = 'expired';
  // FA·외국인·자유계약 선수 결정
  for (const id of [...m.fa, ...m.foreignPool, ...m.freeAgents]) {
    const st = m.status[id];
    if (!st?.open) continue;
    decideMarketPlayer(state, rng, id, st);
  }
  processWaivers(state);
  for (const t of state.teams) if (!humanGM(state, t.id)) aiRosterUpkeep(state, t);
  saveRng(state, rng);
  if (m.day >= off.days) finishOffseason(state);
  return { day: m.day, events };
}

function tradeNote(state, rec) {
  const pk = ks => (ks || []).map(k => { const [y, r, o] = k.split(':'); return `${y} ${r}R(${team(state, o)?.short || o}) 지명권`; });
  const nm = (ids, ks) => [...ids.map(id => state.players[id].name), ...pk(ks)].join(', ');
  return `${team(state, rec.a).short} ${nm(rec.aGives, rec.aPicks)} ↔ ${team(state, rec.b).short} ${nm(rec.bGives, rec.bPicks)}`;
}

/** 시장 선수 결정: 결정일이 되면 받은 제안 중 효용 최대 제안 선택 */
function decideMarketPlayer(state, rng, id, st) {
  const m = state.market;
  const p = state.players[id];
  if (!p || p.teamId) { st.open = false; return; }
  const offers = (m.offers[id] || []).filter(o => !st.blocked.includes(o.teamId) && offerStillValid(state, o, p));
  m.offers[id] = offers;
  const early = offers.length && !p.prefs?.wantsMarket && m.day >= 2;
  if (m.day < st.decisionDay && !early) return;
  const kind = st.kind === 'foreign' ? 'foreign' : 'fa';
  const choice = chooseOffer(state, p, offers, st.ask, { day: m.day, kind });
  if (choice && (m.day >= st.decisionDay || choice.u >= 1.12)) {
    signFromMarket(state, p, choice.offer, st);
    st.choice = choice.ranking;
  } else if (m.day >= st.decisionDay) {
    st.decisionDay = m.day + rng.int(1, 3); // 더 기다린다 (요구는 시간이 지날수록 낮아짐)
    st.ask = { ...st.ask, aav: roundMoney(st.ask.aav * 0.97), floor: roundMoney(st.ask.floor * 0.97) };
  }
}

function offerStillValid(state, o, p) {
  const t = team(state, o.teamId);
  if (t.roster.length >= ruleValue(rulesOf(state).rosterMax)) return false;
  if (p.foreign && !canAddForeign(state, o.teamId, p)) return false;
  // v0.5: 결정 시점에 다시 자금 확인(제안 뒤 다른 계약으로 돈이 줄었으면 무효) — 사용자·AI 공통
  if (financeSummary(state, o.teamId).available < o.aav + (o.signingBonus || 0)) return false;
  return true;
}

/** 시장 선수 계약 체결 (FA·외국인·자유계약 공용) */
function signFromMarket(state, p, offer, st) {
  const m = state.market;
  const t = team(state, offer.teamId);
  const kind = st.kind;
  movePlayer(state, p.id, t.id, kind === 'fa' ? 'FA 계약' : kind === 'foreign' ? '외국인 계약' : '자유계약 영입', dayLabel(state));
  const type = kind === 'fa' ? 'fa' : kind === 'foreign' ? 'foreign' : state.phase === 'regular' ? 'short' : (offer.years > 1 ? 'multi' : 'salary');
  const startYear = state.phase === 'regular' ? state.year : contractYear(state);
  createContract(state, { playerId: p.id, teamId: t.id, type, startYear, years: offer.years, aav: offer.aav, signingBonus: offer.signingBonus || 0, options: offer.options, incentives: offer.incentives, usd: offer.usd || null, origin: kind, note: kind === 'fa' ? `FA 계약 (${st.grade}등급)` : kind === 'foreign' ? `외국인 계약 ${offer.usd?.toLocaleString() || ''}달러` : '자유계약' });
  if (offer.signingBonus) charge(state, t.id, 'bonus', offer.signingBonus, `${p.name} 계약금`, { year: startYear });
  let note = `${offer.years}년 총액 ${(offer.aav * offer.years + (offer.signingBonus || 0)).toLocaleString()}만원`;
  if (kind === 'fa') {
    p.faCount = (p.faCount || 0) + 1; p.faServiceAtLast = p.faService;
    if (st.prevTeam && st.prevTeam !== t.id) {
      const comp = faCompensation(state, p, st.grade, st.prevSalary || 0);
      if (comp) {
        charge(state, t.id, 'compPaid', comp, `${p.name} FA 보상금 지급(${st.grade}등급)`, { year: startYear });
        charge(state, st.prevTeam, 'compRecv', comp, `${p.name} FA 보상금 수령(${st.grade}등급)`, { year: startYear });
        note += `, 보상금 ${comp.toLocaleString()}만원 → ${team(state, st.prevTeam).short}`;
      }
    }
  }
  if (kind === 'foreign') {
    if (!p.kboExperience) p.adapt = { year: startYear, pen: Math.round(clamp((70 - (p.adaptability ?? 55)) / 5, 0, 8)) };
    p.kboExperience = true;
    if (state.phase === 'regular') m.foreignReplacements[t.id] = (m.foreignReplacements[t.id] || 0) + 1;
  }
  m.signedBy[t.id] = (m.signedBy[t.id] || 0) + (kind === 'fa' ? 1 : 0);
  st.open = false; st.signedWith = t.id;
  m.fa = m.fa.filter(x => x !== p.id); m.freeAgents = m.freeAgents.filter(x => x !== p.id);
  delete p.unsignedYears;
  m.foreignPool = m.foreignPool.filter(x => x !== p.id);
  delete m.offers[p.id];
  autoAssignSquads(t, state.players);
  logTx(state, kind === 'fa' ? 'fa-sign' : kind === 'foreign' ? 'foreign-sign' : 'free-sign', { teamId: t.id, otherTeamId: st.prevTeam || null, pids: [p.id], note, amount: offer.aav * offer.years + (offer.signingBonus || 0) });
  recordMove(state, kind === 'fa' ? 'fa' : kind === 'foreign' ? 'foreign' : 'free', { pid: p.id, teamId: t.id, fromTeamId: st.prevTeam || null, years: offer.years, aav: offer.aav, bonus: offer.signingBonus || 0, total: offer.aav * offer.years + (offer.signingBonus || 0), grade: kind === 'fa' ? st.grade : null, usd: offer.usd || null }); // v0.7: 영구 이적 역사
  if (t.id === state.userTeamId || offer.aav >= 20000 || kind === 'fa') news(state, `[${kind === 'fa' ? 'FA' : kind === 'foreign' ? '외국인' : '영입'}] ${t.short}, ${p.name} 영입 — ${note}`, t.id);
}

/** 오프시즌 종료: 미해결 협상·시장 정리 */
export function finishOffseason(state) {
  const off = state.offseason;
  if (!off || off.done) return;
  while (state.market.day < off.days) { advanceOffseasonDay(state); if (off.done) return; }
  const m = state.market;
  for (const id of m.renewals) {
    const neg = m.negotiations[id];
    const p = state.players[id];
    if (!neg || neg.status !== 'open' && neg.status !== 'holdout') continue;
    if (neg.kind === 'foreignRenew') {
      const t = team(state, neg.teamId);
      releaseToMarket(state, p, t, '외국인 재계약 미체결');
      p.kboExperience = true; neg.status = 'released'; m.freeAgents.push(id);
      logTx(state, 'release', { teamId: t.id, pids: [id], note: '외국인 재계약 미체결 → 계약 종료' });
    } else arbitrate(state, p, neg.teamId, neg, neg.lastTeamOffer || reserveSalary(state, p));
  }
  // 계약하지 못한 FA는 자유계약 선수로 남는다 (시즌 중 영입 가능)
  for (const id of m.fa) { if (!state.players[id].teamId) m.freeAgents.push(id); }
  m.fa = [];
  for (const id of m.freeAgents) { const st = m.status[id]; if (st) { st.kind = 'free'; st.open = true; st.grade = null; } }
  // 남은 웨이버 즉시 처리
  for (const w of m.waivers) w.daysLeft = 0;
  processWaivers(state);
  m.open = false;
  off.done = true;
  for (const t of state.teams) autoAssignSquads(t, state.players);
  news(state, `${state.year} 오프시즌 시장 마감`);
}

/** 시즌 개막 시 시즌 중 교체용 외국인 후보 보충 (일반 3명 + 아시아쿼터 3명) */
export function refreshInSeasonForeignPool(state) {
  const m = state.market;
  if (!m) return;
  const rng = frontRng(state);
  const open = m.foreignPool.map(id => state.players[id]).filter(p => p && !p.teamId);
  const used = new Set(Object.values(state.players).map(p => p.name));
  const need = [['SP', false], ['SP', false], ['1B', false], ['SP', true], ['RP', true], ['SS', true]];
  for (const [pos, asia] of need) {
    if (open.filter(p => !!p.asia === asia).length >= 3) continue;
    const c = generateForeignCandidate(state, rng, { pos, asia, used });
    c.lastLeague.season = state.year - 1;
    state.players[c.id] = c;
    m.foreignPool.push(c.id);
    m.status[c.id] = { kind: 'foreign', open: true, decisionDay: 0, blocked: [], ask: playerAsk(state, c, null, 'foreign') };
    open.push(c);
  }
  saveRng(state, rng);
}

// ---------------- AI 운영 ----------------

function openOfferTotal(state, teamId) {
  const m = state.market;
  let s = 0;
  for (const [pid, list] of Object.entries(m.offers)) for (const o of list) if (o.teamId === teamId && m.status[pid]?.open) s += o.aav + (o.signingBonus || 0); // 계약금은 체결 즉시 전액 지출
  return s;
}

/** 포지션별 현재 최고(투수는 선발 5번째·불펜 6번째) OVR — 보강 필요도 판단 */
function positionBar(state, t, p) {
  const mates = t.roster.map(id => state.players[id]).filter(q => q && !q.retired);
  if (p.isPitcher) {
    const same = mates.filter(q => (p.pos === 'SP' ? q.pos === 'SP' : q.isPitcher && q.pos !== 'SP')).map(q => q.ovr).sort((a, b) => b - a);
    return same[p.pos === 'SP' ? 4 : 5] ?? 40;
  }
  return mates.filter(q => !q.isPitcher && q.pos === p.pos).map(q => q.ovr).sort((a, b) => b - a)[0] ?? 40;
}

function aiFaBids(state, rng, t) {
  const m = state.market;
  const cfg = STRATEGY_FA[t.strategy] || STRATEGY_FA.balanced;
  // 영입 한도: 이미 계약한 FA + 아직 결정되지 않은 FA 제안 수 (여러 제안이 한꺼번에 수락되어 한도를 넘지 않도록)
  const pendingFa = m.fa.filter(id => m.status[id]?.open && (m.offers[id] || []).some(o => o.teamId === t.id)).length;
  if ((m.signedBy[t.id] || 0) + pendingFa >= cfg.max) return;
  if (t.roster.length >= ruleValue(rulesOf(state).rosterMax) - 1) return;
  if (!rng.chance(cfg.bid)) return;
  const fin = financeSummary(state, t.id);
  const room = fin.available * cfg.spend - openOfferTotal(state, t.id);
  if (room <= minSalary(state)) return;
  const cands = [];
  for (const id of [...m.fa, ...m.freeAgents]) {
    const st = m.status[id];
    if (!st?.open || st.blocked.includes(t.id)) continue;
    if ((m.offers[id] || []).some(o => o.teamId === t.id)) continue;
    const p = state.players[id];
    const gain = p.ovr - positionBar(state, t, p);
    const young = p.age <= 27 && (perceivedPotential(state, t.id, p) - p.ovr) >= 6;
    if (gain <= 1 && !((t.strategy === 'develop' || t.strategy === 'rebuild') && young)) continue;
    if ((t.strategy === 'rebuild' || t.strategy === 'develop') && p.age >= 31) continue;
    if (t.strategy === 'frugal' && st.ask.aav > 20000) continue;
    const comp = st.kind === 'fa' && st.prevTeam !== t.id ? faCompensation(state, p, st.grade, st.prevSalary || 0) : 0;
    const costYear = st.ask.aav + comp / Math.max(1, st.ask.years) * 0.5;
    if (costYear > room) continue;
    const value = playerTradeValue(state, p, t.id);
    cands.push({ id, p, st, score: value / Math.max(1, costYear / 10000) + gain * 2 });
  }
  if (!cands.length) return;
  cands.sort((a, b) => b.score - a.score);
  const { id, p, st } = cands[0];
  const aav = roundMoney(st.ask.aav * clamp(rng.normal(cfg.over, 0.05), 0.85, 1.2));
  let years = st.ask.years;
  if ((t.strategy === 'rebuild' || t.strategy === 'frugal') && p.age >= 30) years = Math.min(years, 2);
  const offer = { teamId: t.id, years, aav, signingBonus: 0, options: [], incentives: [], day: m.day };
  if (st.kind === 'fa' && aav >= 15000) {
    // 큰 FA 계약은 계약금 + 연봉 + 옵션으로 구성
    offer.signingBonus = roundMoney(aav * years * 0.25);
    offer.aav = roundMoney(aav * 0.72);
    offer.options = [{ metric: p.isPitcher ? 'outs' : 'pa', threshold: p.isPitcher ? (p.pos === 'SP' ? 420 : 150) : 400, amount: roundMoney(aav * 0.08) }];
  }
  // v0.5: 사용자 제안과 같은 기준(첫해 연봉 + 계약금)으로 예산 여유를 확인한다
  if (offer.aav + offer.signingBonus > room) return;
  (m.offers[id] ||= []).push(offer);
}

function aiForeignBids(state, rng, t) {
  const m = state.market;
  const slots = foreignSlots(state, t.id);
  if (slots.openRegular <= 0 && slots.openAsia <= 0) return;
  if (t.roster.length >= ruleValue(rulesOf(state).rosterMax)) return;
  const pending = Object.entries(m.offers).filter(([pid, list]) => m.status[pid]?.open && state.players[pid]?.foreign && list.some(o => o.teamId === t.id)).map(([pid]) => state.players[pid]);
  const pendReg = pending.filter(p => !p.asia).length, pendAsia = pending.filter(p => p.asia).length;
  const wantAsia = slots.openAsia - pendAsia > 0, wantReg = slots.openRegular - pendReg > 0;
  if (!wantAsia && !wantReg) return;
  if (!rng.chance(0.6)) return;
  const mates = t.roster.map(id => state.players[id]);
  const foreignSP = mates.filter(p => p.foreign && p.pos === 'SP').length;
  const fin = financeSummary(state, t.id);
  const room = fin.available - openOfferTotal(state, t.id);
  const frugal = t.strategy === 'frugal' ? 1.6 : t.wealth === 'LOW' ? 1.2 : 0.7;
  let best = null;
  for (const id of m.foreignPool) {
    const st = m.status[id];
    const p = state.players[id];
    if (!st?.open || p.teamId || st.blocked.includes(t.id)) continue;
    if (p.asia ? !wantAsia : !wantReg) continue;
    const cost = usdToManwon(state, p.askUsd);
    if (cost > room) continue;
    const sc = scoutedOvr(state, p, t.id);
    const need = p.isPitcher ? (p.pos === 'SP' && foreignSP < 2 ? 4 : 0) : (foreignSP >= 2 ? 3 : 0);
    const score = sc.est + need - (p.askUsd / 100000) * frugal + (p.adaptability - 55) * 0.05;
    if (!best || score > best.score) best = { id, p, score };
  }
  if (!best) return;
  const p = best.p;
  let usd = Math.round(p.askUsd * clamp(rng.normal(1.02, 0.05), 0.92, 1.15) / 10000) * 10000;
  const r = rulesOf(state).foreign;
  usd = Math.min(usd, p.asia ? r.asiaMaxUsd : ruleValue(r.newForeignMaxUsd));
  (m.offers[best.id] ||= []).push({ teamId: t.id, years: p.wantYears || 1, aav: usdToManwon(state, usd), usd, signingBonus: 0, options: [], incentives: [], day: m.day });
}

/** AI 로스터 정리: 보유 한도 초과 시 가치가 가장 낮은 선수를 웨이버 공시 */
function aiRosterUpkeep(state, t) {
  const max = ruleValue(rulesOf(state).rosterMax);
  let guard = 0;
  while (t.roster.length > max && guard++ < 10) {
    const worst = t.roster.map(id => state.players[id]).filter(p => !p.foreign).sort((a, b) => playerTradeValue(state, a, t.id) - playerTradeValue(state, b, t.id))[0];
    if (!worst) break;
    waivePlayer(state, t.id, worst.id, { silent: true });
  }
}

/** 시즌 중 AI 외국인 교체: 장기 부상 외국인 선수 → 웨이버 후 시장 후보 영입 (연 1회) */
function aiInSeasonForeign(state) {
  const m = state.market;
  if (!m || !tradeWindowOpen(state).open) return;
  const rng = frontRng(state);
  const limit = rulesOf(state).foreign.replacementsPerYear;
  for (const t of state.teams) {
    if (humanGM(state, t.id) || (m.foreignReplacements[t.id] || 0) >= limit) continue;
    const hurt = t.roster.map(id => state.players[id]).find(p => p.foreign && p.injury && p.injury.days > 50);
    if (!hurt) continue;
    const pool = m.foreignPool.map(id => state.players[id]).filter(p => p && !p.teamId && p.asia === hurt.asia && p.isPitcher === hurt.isPitcher);
    if (pool.length < 2) for (let i = 0; i < 3; i++) { const c = generateForeignCandidate(state, rng, { pos: hurt.pos, asia: !!hurt.asia }); c.lastLeague.season = state.year; state.players[c.id] = c; m.foreignPool.push(c.id); m.status[c.id] = { kind: 'foreign', open: true, decisionDay: 0, blocked: [], ask: playerAsk(state, c, null, 'foreign') }; pool.push(c); }
    const pick = pool.sort((a, b) => scoutedOvr(state, b, t.id).est - scoutedOvr(state, a, t.id).est)[0];
    const usd = Math.min(pick.askUsd, pick.asia ? rulesOf(state).foreign.asiaMaxUsd : ruleValue(rulesOf(state).foreign.newForeignMaxUsd));
    const cost = usdToManwon(state, usd) * (1 - (state.dayIndex / state.schedule.length));
    if (financeSummary(state, t.id).available < cost) continue;
    releasePlayerNow(state, t.id, hurt.id, '외국인 교체(장기 부상)');
    const st = m.status[pick.id] ||= { kind: 'foreign', open: true, blocked: [], ask: playerAsk(state, pick, null, 'foreign') };
    signFromMarket(state, pick, { teamId: t.id, years: 1, aav: usdToManwon(state, usd), usd, signingBonus: 0, options: [], incentives: [] }, st);
  }
  saveRng(state, rng);
}

/** AI가 사용자에게 트레이드를 제안 */
function makeAiProposal(state, rng) {
  const m = state.market;
  const ai = rng.pick(state.teams.filter(t => t.id !== state.userTeamId));
  const user = team(state, state.userTeamId);
  const wants = user.roster.map(id => state.players[id]).filter(p => !p.foreign || canAddForeign(state, ai.id, p))
    .map(p => ({ p, v: playerTradeValue(state, p, ai.id) - playerTradeValue(state, p, user.id) * 0.5 })).sort((a, b) => b.v - a.v).slice(0, 5);
  for (const w of wants) {
    const offers = ai.roster.map(id => state.players[id]).filter(q => q.ovr >= w.p.ovr - 6 && (!q.foreign || canAddForeign(state, user.id, q)))
      .sort((a, b) => playerTradeValue(state, a, ai.id) - playerTradeValue(state, b, ai.id));
    for (const q of offers.slice(0, 6)) {
      const deal = { a: user.id, b: ai.id, aGives: [w.p.id], bGives: [q.id] };
      if (validateTrade(state, deal).length) continue;
      if (evaluateTrade(state, ai.id, [w.p.id], [q.id]).result !== 'accept') continue;
      m.proposals.push({ id: `P${(state.seq.prop = (state.seq.prop || 0) + 1)}`, from: ai.id, give: [q.id], get: [w.p.id], day: m.day, expires: m.day + 5, status: 'open' });
      news(state, `[제안] ${ai.short}이(가) ${q.name} ↔ ${w.p.name} 트레이드를 제안했습니다.`, user.id);
      return;
    }
  }
}

// ---------------- 웨이버 · 방출 ----------------

/** 웨이버 공시: 일정 기간 다른 구단이 계약을 승계해 데려갈 수 있고, 아무도 없으면 방출(잔여 보장액 지급) */
export function waivePlayer(state, teamId, pid, { silent = false } = {}) {
  const p = state.players[pid];
  const t = team(state, teamId);
  if (!p || p.teamId !== teamId || !t.roster.includes(pid)) throw new Error('해당 구단 소속 선수가 아닙니다.');
  if (state.phase === 'postseason') throw new Error('포스트시즌 중에는 웨이버 공시를 할 수 없습니다.');
  const m = state.market;
  if (m.waivers.some(w => w.pid === pid)) throw new Error('이미 웨이버 공시 중입니다.');
  const pv = releasePreview(state, p);
  t.roster = t.roster.filter(id => id !== pid);
  p.squad = '2군';
  p.onWaivers = true;
  m.waivers.push({ pid, from: teamId, daysLeft: ruleValue(rulesOf(state).waiver.days), claims: [], remaining: pv.remaining });
  // 팀 분위기: 베테랑·리더 방출 시 동료 사기 소폭 하락
  for (const id of t.roster) { const q = state.players[id]; q.morale = clamp((q.morale ?? 70) - pv.moraleHit, 0, 100); }
  autoAssignSquads(t, state.players);
  logTx(state, 'waiver', { teamId, pids: [pid], note: `웨이버 공시 (잔여 보장액 ${pv.remaining.toLocaleString()}만원)` });
  if (!silent || teamId === state.userTeamId) news(state, `[웨이버] ${t.short}, ${p.name} 웨이버 공시`, teamId);
  return pv;
}

/** 웨이버 우선순위: 직전 순위 역순(하위 팀 우선) */
export function waiverOrder(state, exceptTeamId) {
  const rec = t => {
    if (state.phase === 'offseason' || (state.phase === 'regular' && state.dayIndex < 10)) {
      const last = state.history.seasons[state.history.seasons.length - 1];
      const row = last?.standings.find(r => r.teamId === t.id);
      if (row) return row.w / Math.max(1, row.w + row.l);
    }
    return t.record.w / Math.max(1, t.record.w + t.record.l);
  };
  return state.teams.filter(t => t.id !== exceptTeamId).sort((a, b) => rec(a) - rec(b)).map(t => t.id);
}

export function claimWaiver(state, teamId, pid) {
  const w = state.market.waivers.find(x => x.pid === pid);
  if (!w) throw new Error('웨이버 공시 중인 선수가 아닙니다.');
  if (w.from === teamId) throw new Error('자기 구단이 공시한 선수는 클레임할 수 없습니다.');
  if (!w.claims.includes(teamId)) w.claims.push(teamId);
  return w;
}

function aiWantsClaim(state, t, p, w) {
  if (t.roster.length >= ruleValue(rulesOf(state).rosterMax)) return false;
  if (p.foreign && !canAddForeign(state, t.id, p)) return false;
  const c = contractOf(state, p);
  const perYear = (c?.salaryByYear?.[contractYear(state)]) || minSalary(state);
  if (financeSummary(state, t.id).available < perYear) return false;
  // 주전급(투수 선발 5번째·불펜 6번째, 야수는 포지션 2번째 선수)보다 낫고 연봉이 가치 대비 적당하면 클레임
  const mates = t.roster.map(id => state.players[id]).filter(q => q && !q.isPitcher && q.pos === p.pos).map(q => q.ovr).sort((a, b) => b - a);
  const bar = p.isPitcher ? positionBar(state, t, p) : (mates[1] ?? 40);
  return p.ovr - bar >= 1 && marketValue(state, p) >= perYear * 0.95 && w.remaining <= marketValue(state, p) * 3;
}

export function processWaivers(state) {
  const m = state.market;
  if (!m?.waivers?.length) return;
  const keep = [];
  for (const w of m.waivers) {
    w.daysLeft -= 1;
    if (w.daysLeft > 0) { keep.push(w); continue; }
    const p = state.players[w.pid];
    p.onWaivers = false;
    let claimer = null;
    for (const tid of waiverOrder(state, w.from)) {
      const t = team(state, tid);
      if (humanGM(state, tid) ? w.claims.includes(tid) && t.roster.length < ruleValue(rulesOf(state).rosterMax) && (!p.foreign || canAddForeign(state, tid, p)) : aiWantsClaim(state, t, p, w)) { claimer = t; break; }
    }
    const from = team(state, w.from);
    if (claimer) {
      // 클레임 구단이 계약을 승계 (잔여 연봉 부담 이전)
      p.teamId = w.from; // movePlayer 가 이전 소속을 기록할 수 있도록
      movePlayer(state, p.id, claimer.id, '웨이버 클레임', dayLabel(state));
      from.roster = from.roster.filter(id => id !== p.id);
      autoAssignSquads(claimer, state.players);
      logTx(state, 'claim', { teamId: claimer.id, otherTeamId: w.from, pids: [p.id], note: `웨이버 클레임 (${from.short} → ${claimer.short}, 계약 승계)` });
      news(state, `[웨이버] ${claimer.short}, ${p.name} 클레임 (${from.short}에서 계약 승계)`, claimer.id);
    } else {
      releasePlayerNow(state, w.from, p.id, '웨이버 기간 만료 → 방출');
    }
  }
  m.waivers = keep;
}

/** 방출 확정: 잔여 보장액을 원소속 구단이 부담하고 선수는 자유계약 선수가 된다 */
export function releasePlayerNow(state, teamId, pid, note) {
  const p = state.players[pid];
  const t = team(state, teamId);
  const c = contractOf(state, p);
  const cost = remainingGuaranteed(state, c);
  if (cost) charge(state, teamId, 'release', cost, `${p.name} 방출 잔여 연봉`, { year: state.phase === 'offseason' ? state.year + 1 : state.year });
  if (c) closeContract(state, c, 'released', note);
  t.roster = t.roster.filter(id => id !== pid);
  if (state.phase === 'regular' && state.seasonStats?.[pid]) recordStint(state, pid, teamId); // 이전 구단 기간 기록 보존
  p.teamId = null; p.lastTeamId = teamId; p.releasedBy = teamId; p.squad = '2군'; p.onWaivers = false;
  (p.teamHistory ||= []).push({ year: state.year, from: teamId, to: null, how: '방출' });
  const m = state.market;
  if (!m.freeAgents.includes(pid)) m.freeAgents.push(pid);
  m.status[pid] = { kind: p.foreign ? 'foreign' : 'free', open: true, decisionDay: (m.day || 0) + 1, blocked: [teamId], ask: p.foreign ? playerAsk(state, p, null, 'foreign') : playerAsk(state, p, null, 'fa') };
  if (p.foreign) { p.kboExperience = true; p.askUsd = p.askUsd || Math.round((c?.usd || 300000) * 0.7 / 10000) * 10000; m.freeAgents = m.freeAgents.filter(x => x !== pid); if (!m.foreignPool.includes(pid)) m.foreignPool.push(pid); }
  autoAssignSquads(t, state.players);
  logTx(state, 'release', { teamId, pids: [pid], note: `${note} (잔여 보장액 ${cost.toLocaleString()}만원 지급)`, amount: cost });
  return cost;
}

// ---------------- 사용자 행동 ----------------

const userTeamId = state => state.userTeamId;

/** 보류 선수 연봉 협상 / 외국인 재계약 협상 */
export function userRenewalOffer(state, pid, offer) {
  const m = state.market;
  const neg = m.negotiations[pid];
  const p = state.players[pid];
  if (!neg || neg.status !== 'open') throw new Error('협상 가능한 선수가 아닙니다.');
  const isForeign = neg.kind === 'foreignRenew';
  offer = normalizeOffer(state, offer, p);
  const errs = validateContractSpec(state, { ...offer, type: isForeign ? 'foreign' : offer.years > 1 ? 'multi' : 'salary' });
  if (isForeign) errs.push(...validateForeignOffer(state, p, offer.usd, { renewalFrom: neg.prevUsd }));
  if (errs.length) return { result: 'invalid', errors: errs };
  const fin = financeSummary(state, neg.teamId);
  if (fin.available < offer.aav + (offer.signingBonus || 0)) return { result: 'invalid', errors: ['구단 예산 여유가 부족합니다.'] };
  neg.lastTeamOffer = offer.aav;
  const res = respondToOffer(state, p, neg.teamId, offer, neg, { kind: isForeign ? 'foreign' : 'renewal' });
  if (res.result === 'accept') {
    if (isForeign) {
      createContract(state, { playerId: pid, teamId: neg.teamId, type: 'foreign', years: offer.years, aav: offer.aav, usd: offer.usd, origin: 'renewal', note: '외국인 재계약' });
      neg.status = 'signed';
      logTx(state, 'renew', { teamId: neg.teamId, pids: [pid], note: `외국인 재계약 ${offer.usd?.toLocaleString()}달러` });
    } else signRenewal(state, p, neg.teamId, offer, neg, '연봉 협상 타결');
  } else if (res.result === 'walk') {
    neg.status = isForeign ? 'open' : 'holdout';
    if (isForeign) { neg.status = 'walked'; releaseForeignRenewal(state, p, neg); }
    p.satisfaction = Math.round(clamp((p.satisfaction ?? 60) - 10, 0, 100));
  } else if (res.result === 'declareFA') {
    // FA 자격 보유 선수가 재계약 대신 시장을 택함
    neg.status = 'declaredFA';
    const t = team(state, neg.teamId);
    releaseToMarket(state, p, t, 'FA 선언');
    m.fa.push(pid);
    m.status[pid] = { kind: 'fa', open: true, grade: faGrade(state, p, t.id, state.year), prevTeam: t.id, prevSalary: p.salary, decisionDay: m.day + 5, blocked: [], ask: playerAsk(state, p, null, 'fa') };
  }
  return { ...res, label: RESULT_KO[res.result] };
}
function releaseForeignRenewal(state, p, neg) {
  const t = team(state, neg.teamId);
  releaseToMarket(state, p, t, '외국인 재계약 결렬');
  p.kboExperience = true;
  state.market.foreignPool.push(p.id);
  state.market.status[p.id] = { kind: 'foreign', open: true, decisionDay: state.market.day + 2, blocked: [t.id], ask: playerAsk(state, p, null, 'foreign') };
  logTx(state, 'release', { teamId: t.id, pids: [p.id], note: '외국인 재계약 결렬 → 외국인 시장' });
}

/** 재계약 포기(보류 선수 방출) */
export function userNonTender(state, pid) {
  const m = state.market;
  const neg = m.negotiations[pid];
  if (!neg || (neg.status !== 'open' && neg.status !== 'holdout')) throw new Error('재계약 대상 선수가 아닙니다.');
  const p = state.players[pid];
  const t = team(state, neg.teamId);
  releaseToMarket(state, p, t, '재계약 포기');
  neg.status = 'nonTender';
  if (neg.kind === 'foreignRenew') { p.kboExperience = true; m.foreignPool.push(pid); m.status[pid] = { kind: 'foreign', open: true, decisionDay: m.day + 2, blocked: [t.id], ask: playerAsk(state, p, null, 'foreign') }; }
  else { m.freeAgents.push(pid); m.status[pid] = { kind: 'free', open: true, decisionDay: m.day + 2, blocked: [t.id], ask: playerAsk(state, p, null, 'fa') }; }
  logTx(state, 'non-tender', { teamId: t.id, pids: [pid], note: '재계약 포기' });
}

function normalizeOffer(state, offer, p) {
  const o = { years: Math.round(Number(offer.years) || 1), aav: roundMoney(Number(offer.aav) || 0), signingBonus: roundMoney(Number(offer.signingBonus) || 0), options: offer.options || [], incentives: offer.incentives || [] };
  if (p.foreign) { o.usd = Math.round(Number(offer.usd) || 0); o.aav = usdToManwon(state, o.usd); o.signingBonus = 0; }
  return o;
}

/**
 * 시장 선수(FA·외국인·자유계약)에게 제안. 오프시즌에는 결정일에 여러 구단 제안을 비교하고,
 * 시즌 중 자유계약·외국인 교체는 즉시 판단한다.
 */
export function submitOffer(state, pid, rawOffer, teamId = userTeamId(state)) {
  const m = state.market;
  const p = state.players[pid];
  const st = m.status[pid];
  if (!p || !st || !st.open || p.teamId) throw new Error('계약 가능한 시장 선수가 아닙니다.');
  if (st.blocked.includes(teamId)) return { status: 'refused', message: `${p.name} 측이 더 이상 협상하지 않겠다고 합니다.` };
  const offer = normalizeOffer(state, rawOffer, p);
  const type = st.kind === 'fa' ? 'fa' : st.kind === 'foreign' ? 'foreign' : 'salary';
  const errors = validateContractSpec(state, { ...offer, type });
  if (p.foreign) errors.push(...validateForeignOffer(state, p, offer.usd));
  const t = team(state, teamId);
  if (t.roster.length >= ruleValue(rulesOf(state).rosterMax)) errors.push(`보유 한도(${ruleValue(rulesOf(state).rosterMax)}명)가 찼습니다. 먼저 선수를 정리하세요.`);
  if (p.foreign && !canAddForeign(state, teamId, p)) errors.push(p.asia ? '아시아쿼터 슬롯이 비어 있지 않습니다.' : '외국인 선수 슬롯(3명)이 모두 찼습니다.');
  if (p.foreign && state.phase === 'regular' && (m.foreignReplacements[teamId] || 0) >= rulesOf(state).foreign.replacementsPerYear) errors.push('올해 외국인 교체 가능 횟수를 모두 사용했습니다.');
  if (state.phase === 'postseason') errors.push('포스트시즌 중에는 계약할 수 없습니다.');
  const fin = financeSummary(state, teamId);
  const others = openOfferTotal(state, teamId) - (m.offers[pid] || []).filter(o => o.teamId === teamId).reduce((a, o) => a + o.aav + (o.signingBonus || 0), 0);
  if (fin.available - others < offer.aav + (offer.signingBonus || 0)) errors.push('구단 예산 여유(진행 중인 다른 제안 포함)가 부족합니다.');
  if (errors.length) return { status: 'invalid', errors };
  const full = { ...offer, teamId, day: m.day };
  const { u, parts } = offerUtility(state, p, teamId, full, st.ask, { kind: st.kind === 'foreign' ? 'foreign' : 'fa' });
  // 시즌 중(시장 비개장): 즉시 결정
  if (!m.open) {
    if (u >= 0.97 && offerValue(full) >= st.ask.floor) { signFromMarket(state, p, full, st); return { status: 'signed', message: `${p.name}이(가) 제안을 수락했습니다.`, u, parts }; }
    const key = `${pid}|${teamId}`;
    const neg = m.negotiations[key] ||= { patience: p.prefs?.patience ?? 4 };
    neg.patience -= u < 0.85 ? 2 : 1;
    if (neg.patience <= 0) st.blocked.push(teamId);
    return { status: 'rejected', message: `${p.name}이(가) 제안을 거절했습니다${neg.patience <= 0 ? ' (협상 중단)' : ''}.`, u, parts };
  }
  m.offers[pid] = (m.offers[pid] || []).filter(o => o.teamId !== teamId);
  m.offers[pid].push(full);
  const key = `${pid}|${teamId}`;
  const neg = m.negotiations[key] ||= { patience: p.prefs?.patience ?? 4 };
  let status = 'pending', message = `${p.name} 측이 제안을 검토합니다 (결정 예정: ${st.decisionDay}일차 전후).`;
  if (u < 0.85) {
    neg.patience -= 2;
    message = `${p.name} 측: 기대에 크게 못 미치는 제안입니다.`;
    if (neg.patience <= 0) { st.blocked.push(teamId); m.offers[pid] = m.offers[pid].filter(o => o.teamId !== teamId); status = 'refused'; message += ' 더 이상 협상하지 않겠다고 합니다.'; }
  }
  return { status, message, u, parts };
}

export function withdrawOffer(state, pid, teamId = userTeamId(state)) {
  const m = state.market;
  m.offers[pid] = (m.offers[pid] || []).filter(o => o.teamId !== teamId);
}

/** 외국인 후보 스카우팅: 비용·횟수 제한, 단계가 오를수록 능력치 오차 감소 */
export function scoutPlayer(state, pid) {
  const m = state.market;
  const sc = rulesOf(state).scouting;
  const p = state.players[pid];
  if (!p || !p.foreign || p.teamId) throw new Error('스카우팅 가능한 외국인 후보가 아닙니다.');
  const lv = m.scouting[pid] || 0;
  if (p.kboExperience) throw new Error('KBO 경력 선수는 기록이 공개되어 있어 스카우팅이 필요 없습니다.');
  if (lv >= sc.maxLevel) throw new Error('이미 최고 단계까지 스카우팅했습니다.');
  if (m.scoutActions >= sc.actionsPerOffseason) throw new Error(`이번 시장의 스카우팅 가능 횟수(${sc.actionsPerOffseason}회)를 모두 사용했습니다.`);
  m.scouting[pid] = lv + 1;
  m.scoutActions += 1;
  charge(state, state.userTeamId, 'scouting', sc.costPerLevel, `${p.name} 스카우팅 ${lv + 1}단계`);
  return m.scouting[pid];
}

/** 사용자 트레이드 제안 → AI 판단 (수락 시 최종 승인 대기) */
export function userProposeTrade(state, aiTeamId, give, get, givePicks = [], getPicks = []) {
  const m = state.market;
  const key = `${aiTeamId}:${give.slice().sort().join(',')}>${get.slice().sort().join(',')}${givePicks.length || getPicks.length ? `|${givePicks.slice().sort().join(',')}>${getPicks.slice().sort().join(',')}` : ''}`;
  const stamp = state.phase === 'offseason' ? `o${m.day}` : `d${state.dayIndex}`;
  if (m.rejected[key] === stamp) return { result: 'duplicate', errors: ['같은 제안은 같은 날 다시 할 수 없습니다.'] };
  const deal = { a: state.userTeamId, b: aiTeamId, aGives: give.slice(), bGives: get.slice() };
  if (givePicks.length || getPicks.length) { deal.aPicks = givePicks.slice(); deal.bPicks = getPicks.slice(); }
  const errors = validateTrade(state, deal);
  if (errors.length) return { result: 'invalid', errors };
  const ev = evaluateTrade(state, aiTeamId, give, get, { inPicks: givePicks, outPicks: getPicks });
  if (givePicks.length || getPicks.length) {
    if (ev.result === 'accept') { m.pendingTrade = { deal, stamp }; return { result: 'accept', ev }; }
    m.rejected[key] = stamp;
    return { result: ev.result === 'counter' ? 'counter' : 'reject', ev, counter: null };
  }
  if (ev.result === 'accept') { m.pendingTrade = { deal, stamp }; return { result: 'accept', ev }; }
  m.rejected[key] = stamp;
  if (ev.result === 'counter') return { result: 'counter', ev, counter: counterProposal(state, aiTeamId, state.userTeamId, give, get) };
  return { result: 'reject', ev };
}

/** 최종 승인: AI가 수락한 트레이드를 실행 */
export function confirmTrade(state) {
  const m = state.market;
  const pt = m.pendingTrade;
  if (!pt) throw new Error('승인 대기 중인 트레이드가 없습니다.');
  m.pendingTrade = null;
  const ev = evaluateTrade(state, pt.deal.b, pt.deal.aGives, pt.deal.bGives, { inPicks: pt.deal.aPicks || [], outPicks: pt.deal.bPicks || [] });
  if (ev.result !== 'accept') throw new Error('상황이 바뀌어 상대 구단이 제안을 철회했습니다.');
  const rec = executeTrade(state, pt.deal, { date: dayLabel(state) });
  logTx(state, 'trade', { teamId: pt.deal.a, otherTeamId: pt.deal.b, pids: [...pt.deal.aGives, ...pt.deal.bGives], note: tradeNote(state, rec) });
  news(state, `[트레이드] ${tradeNote(state, rec)}`, state.userTeamId);
  return rec;
}
export function cancelPendingTrade(state) { state.market.pendingTrade = null; }

/** AI 제안 수락·거절 */
export function respondProposal(state, id, accept) {
  const m = state.market;
  const pr = m.proposals.find(x => x.id === id);
  if (!pr || pr.status !== 'open') throw new Error('유효한 제안이 아닙니다.');
  if (!accept) { pr.status = 'declined'; return null; }
  const deal = { a: state.userTeamId, b: pr.from, aGives: pr.get, bGives: pr.give };
  const errors = validateTrade(state, deal);
  if (errors.length) { pr.status = 'invalid'; throw new Error(errors.join(' / ')); }
  const rec = executeTrade(state, deal, { date: dayLabel(state) });
  pr.status = 'accepted';
  logTx(state, 'trade', { teamId: deal.a, otherTeamId: deal.b, pids: [...deal.aGives, ...deal.bGives], note: tradeNote(state, rec) });
  news(state, `[트레이드] ${tradeNote(state, rec)}`, state.userTeamId);
  return rec;
}

export { teamPower };
