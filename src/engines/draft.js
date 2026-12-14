// 신인 드래프트 · 신인 계약
// 순서: 직전 시즌 순위 역순(출처 확인, rules.draft.method), 11라운드(출처 확인). 지명권 트레이드·지명 포기는 설정값.
// 지명과 계약은 별도 단계: 지명 → 계약 협상(계약금·연봉·기간) → 계약 체결 시 소속·계약 ID·재정 반영 → 오프시즌 개장 때 로스터 등록.
import { clamp } from '../core/rng.js';
import { ruleValue, DEFAULT_RULES } from '../data/league-rules.js';
import { AMATEUR_TYPES } from '../data/amateur.js';
import { estimate, levelOf, scoutingReport } from './scouting.js';
import { eligibility, entryType, hash01, syncAmateurFields, setEarlyOutcome } from './amateur.js';
import { createContract, charge, minSalary, rulesOf } from './contracts.js';

export const draftRules = state => state.rules?.draft || DEFAULT_RULES.draft;
const teamOf = (state, id) => state.teams.find(t => t.id === id);
const curve = x => Math.pow(Math.max(0, x - 35), 2) / 10;

// 구단 전략별 드래프트 성향: now 즉시 전력, fut 미래 가치, risk 불확실성 선호(+)/회피(-), types 선호 유형
export const DRAFT_STYLE = {
  contend: { now: 1.0, fut: 0.6, risk: -0.5, types: { four_year_college: 1.08, junior_college: 1.06, independent_league: 1.06, international: 1.04 } },
  balanced: { now: 0.7, fut: 0.8, risk: -0.15, types: { junior_college: 1.02 } },
  rebuild: { now: 0.35, fut: 1.1, risk: 0.3, types: { high_school: 1.06, early_draft_entry: 1.06 } },
  develop: { now: 0.4, fut: 1.15, risk: 0.35, types: { high_school: 1.07, early_draft_entry: 1.05 } },
  frugal: { now: 0.6, fut: 0.85, risk: -0.25, types: {}, cost: 1.6 }
};

// ---------------- 일정 · 순서 · 지명권 ----------------

export function draftDateOf(state, year = state.year) {
  const md = ruleValue(draftRules(state).date);
  const target = `${year}-${md}`;
  const sched = state.year === year ? state.schedule || [] : [];
  const day = sched.find(d => d.date >= target) || sched[sched.length - 1];
  return day ? day.date : target;
}

/** 지명 순서: 직전 시즌 순위 역순 (기록이 없는 첫 시즌은 구단 전력 역순) */
export function draftOrder(state, year = state.year) {
  const prev = state.history?.seasons?.find(h => h.year === year - 1);
  if (prev) return prev.standings.map(r => r.teamId).reverse();
  return state.teams.slice().sort((a, b) => (a.strength - b.strength) || (a.id < b.id ? -1 : 1)).map(t => t.id);
}

export const pickKey = (year, round, orig) => `${year}:${round}:${orig}`;
/** 지명권 보유 현황 (트레이드로 이동 가능). 해당 연도와 다음 연도까지 생성 */
export function ensurePicks(state, year = state.year) {
  state.draftPicks ||= {};
  const rounds = draftRules(state).rounds;
  for (const y of [year, year + 1]) for (let r = 1; r <= rounds; r++) for (const t of state.teams) {
    const k = pickKey(y, r, t.id);
    if (!state.draftPicks[k]) state.draftPicks[k] = t.id;
  }
  for (const k of Object.keys(state.draftPicks)) if (Number(k.split(':')[0]) < year - 1) delete state.draftPicks[k];
}
export function picksOwnedBy(state, teamId, year = null) {
  return Object.entries(state.draftPicks || {}).filter(([k, v]) => v === teamId && (year == null || Number(k.split(':')[0]) === year)).map(([k]) => k)
    .filter(k => !(state.draft?.year === Number(k.split(':')[0]) && state.draft.status !== 'upcoming'));
}
export function pickLabel(state, key) {
  const [y, r, orig] = key.split(':');
  return `${y} ${r}라운드(${teamOf(state, orig)?.short || orig})`;
}
/** 지명권 가치 (트레이드 평가용, 선수 가치와 같은 척도의 근사치) */
export function pickValue(state, key, forTeamId) {
  const [y, r, orig] = key.split(':').map((x, i) => (i < 2 ? Number(x) : x));
  const order = draftOrder(state, y);
  const slot = (r - 1) * state.teams.length + order.indexOf(orig) + 1;
  const style = DRAFT_STYLE[teamOf(state, forTeamId)?.strategy] || DRAFT_STYLE.balanced;
  const base = 55 * Math.exp(-(slot - 1) / 14) + 2;
  return Math.round(base * (0.6 + style.fut * 0.5) * (y > state.year ? 0.85 : 1) * 10) / 10;
}

/** 시즌 시작 시 드래프트 준비 */
export function prepareDraft(state) {
  ensurePicks(state);
  const dr = draftRules(state);
  state.draft = { year: state.year, date: draftDateOf(state), status: 'upcoming', order: draftOrder(state), rounds: dr.rounds, picks: [], cursor: 0, signings: {}, devSignings: [] };
  return state.draft;
}

export function isDraftDue(state) {
  const d = state.draft;
  if (!d || d.year !== state.year || d.status === 'done' || state.phase !== 'regular') return false;
  const day = state.schedule[state.dayIndex];
  return !!day && day.date >= d.date;
}

export function startDraft(state) {
  const d = state.draft;
  if (!d || d.status !== 'upcoming') throw new Error('드래프트를 시작할 수 없습니다.');
  const snake = ruleValue(draftRules(state).snake);
  d.picks = [];
  let no = 0;
  for (let r = 1; r <= d.rounds; r++) {
    const ord = snake && r % 2 === 0 ? d.order.slice().reverse() : d.order;
    ord.forEach((orig, i) => { no += 1; d.picks.push({ no, round: r, inRound: i + 1, origTeamId: orig, teamId: state.draftPicks[pickKey(d.year, r, orig)] || orig, aid: null, passed: false }); });
  }
  d.status = 'live';
  d.cursor = 0;
  d.poolSize = Object.values(state.amateurs).filter(p => eligibility(state, p).ok).length;
  for (const t of state.teams) rookieFund(state, t);
  state._consensus = null;
  return d;
}
export const currentPick = state => (state.draft?.status === 'live' ? state.draft.picks[state.draft.cursor] || null : null);

// ---------------- 지명 ----------------

export function makePick(state, teamId, aid) {
  const d = state.draft;
  const pk = currentPick(state);
  if (!pk) throw new Error('진행 중인 드래프트 순번이 없습니다.');
  if (pk.teamId !== teamId) throw new Error(`지금은 ${teamOf(state, pk.teamId).short}의 순번입니다.`);
  const p = state.amateurs?.[aid];
  if (!p) throw new Error('존재하지 않는 선수입니다.');
  const el = eligibility(state, p);
  if (!el.ok) throw new Error(`${p.name}: 지명할 수 없습니다 (${el.reason}).`);
  if (d.picks.some(x => x.aid === aid)) throw new Error(`${p.name}: 이미 지명된 선수입니다.`);
  pk.aid = aid; pk.type = el.type; pk.name = p.name; pk.pos = p.pos;
  syncAmateurFields(state, p);
  if (p.amateur.earlyApplication?.status === 'applied') { p.amateur.earlyApplication.status = 'drafted'; setEarlyOutcome(p, 'drafted', { round: pk.round, pickNo: pk.no, teamId }, d.year); }
  p.amateur.status = 'drafted';
  p.amateur.draftedBy = teamId;
  p.amateur.history.push({ year: d.year, event: `${teamOf(state, teamId).short} ${pk.round}라운드 ${pk.no}순위 지명` });
  d.signings[aid] = { aid, teamId, round: pk.round, no: pk.no, ask: rookieAsk(state, p, pk), status: 'pending', offers: 0, lastOffer: null, history: [] };
  state._consensus = null;
  advanceCursor(state);
  return pk;
}

export function passPick(state, teamId) {
  const pk = currentPick(state);
  if (!pk) throw new Error('진행 중인 드래프트 순번이 없습니다.');
  if (pk.teamId !== teamId) throw new Error(`지금은 ${teamOf(state, pk.teamId).short}의 순번입니다.`);
  if (!ruleValue(draftRules(state).allowPass)) throw new Error('지명 포기가 허용되지 않는 설정입니다.');
  pk.passed = true;
  advanceCursor(state);
  return pk;
}

function advanceCursor(state) {
  const d = state.draft;
  d.cursor += 1;
  if (d.cursor >= d.picks.length) finishDraft(state);
}

/** 구단 필요도: 같은 포지션(투수는 선발/구원 구분 없이 투수 전체) 선수층·유망주 수 + 이번 드래프트에서 이미 뽑은 수 */
/** 구단별 포지션 최소 보유 인원(1·2군·육성 합계, 게임 AI 기준) */
export const POSITION_FLOOR = { P: 26, C: 3, '1B': 2, '2B': 2, '3B': 2, SS: 3, OF: 6, DH: 0 };
export function positionDepth(state, team, key) {
  return [...team.roster, ...(team.devRoster || [])].map(id => state.players[id])
    .filter(x => x && !x.retired && (key === 'P' ? x.isPitcher : key === 'OF' ? ['LF', 'CF', 'RF'].includes(x.pos) : !x.isPitcher && x.pos === key)).length;
}
export function positionKey(p) { return p.isPitcher ? 'P' : ['LF', 'CF', 'RF'].includes(p.pos) ? 'OF' : p.pos; }
export function positionNeed(state, team, p) {
  const roster = [...team.roster, ...(team.devRoster || [])].map(id => state.players[id]).filter(x => x && !x.retired);
  const drafted = (state.draft?.picks || []).filter(x => x.teamId === team.id && x.aid).map(x => state.amateurs[x.aid] || state.players[x.aid]).filter(Boolean);
  const same = q => (p.isPitcher ? q.isPitcher : !q.isPitcher && (q.pos === p.pos || (['LF', 'CF', 'RF'].includes(p.pos) && ['LF', 'CF', 'RF'].includes(q.pos))));
  const ofGroup = ['LF', 'CF', 'RF'].includes(p.pos) ? 3 : 1;
  const depth = roster.filter(same);
  const young = depth.filter(q => q.age <= 24 && q.potential >= 60).length;
  const starters = depth.filter(q => q.ovr >= 55).length;
  const draftedSame = drafted.filter(same).length;
  const target = p.isPitcher ? { young: 8, starters: 12, draft: 6 } : p.pos === 'C' ? { young: 2, starters: 2, draft: 1 } : { young: 2 * ofGroup, starters: 2 * ofGroup, draft: 1 * ofGroup };
  let f = 1;
  // 최소 보유 인원(포수 3·유격수 3·외야 6 등)에 못 미치면 크게 우대 → 포지션 공백 방지
  const floor = POSITION_FLOOR[p.isPitcher ? 'P' : ['LF', 'CF', 'RF'].includes(p.pos) ? 'OF' : p.pos] ?? 2;
  if (depth.length + draftedSame < floor) f *= 1.3;
  f *= young < target.young ? 1.08 : young > target.young * 1.6 ? 0.92 : 1;
  f *= starters < target.starters ? 1.06 : 1;
  f *= draftedSame >= target.draft ? Math.pow(0.85, draftedSame - target.draft + 1) : 1; // 한 포지션 과다 지명 방지
  return f;
}

/** 유형별 한 구단 지명 비율 상한(이를 넘으면 감점, 금지는 아님. 게임 AI 기준) */
export const TYPE_SHARE_CAP = { high_school: 0.7, junior_college: 0.3, four_year_college: 0.4, early_draft_entry: 0.25, independent_league: 0.35, international: 0.2 };
/** 육성 자원 부족도 0~1: 24세 이하 선수가 적을수록 크다 */
export function farmThinness(state, team) {
  const young = [...team.roster, ...(team.devRoster || [])].map(id => state.players[id]).filter(p => p && !p.retired && p.age <= 24).length;
  return clamp((14 - young) / 10, 0, 1);
}
/** 지명 가치: 자기 구단 스카우팅 추정치 기반. 종합 능력만이 아니라 전략·필요도·잠재력·성장·부상·계약 요구·유형 선호를 반영 */
export function draftValue(state, team, p) {
  const lv = levelOf(team, p.id);
  const est = estimate(state, team, p, lv || 1);
  const style = DRAFT_STYLE[team.strategy] || DRAFT_STYLE.balanced;
  const runway = Math.max(0, p.age - 19);
  let v = style.now * curve(est.ovr) + style.fut * curve(est.potential - runway * 0.7);
  if (est.growth != null) v += (est.growth - 50) * 0.08 * style.fut;
  v += est.uncertainty * style.risk * 0.6;
  if (!lv) v *= 0.8; // 직접 보지 못한 선수는 할인
  if (est.injuryRisk != null && est.injuryRisk > 60) v *= 1 - (est.injuryRisk - 60) / 100;
  // 연봉 부담·성장 여지에 따른 '진짜 미래 전력' 판단: 지금 약해도 젊으면 기다릴 수 있는가
  if (team.strategy === 'contend' && est.ovr < 45) v *= 0.9;
  const type = entryType(state, p);
  v *= style.types[type] || 1;
  if (type === 'early_draft_entry') v *= 1 + style.risk * 0.06; // 얼리 드래프트: 불확실성을 어떻게 보느냐
  // 육성 자원이 부족한 구단: 성장 가능성·포지션 필요를 더 크게 본다
  const thin = farmThinness(state, team);
  if (thin > 0 && est.growth != null) v += (est.growth - 50) * 0.06 * thin;
  const need = positionNeed(state, team, p);
  v *= thin > 0 ? 1 + (need - 1) * (1 + thin) : need;
  // 한 유형 과다 지명 방지: 이번 드래프트에서 같은 유형을 많이 뽑았으면 감점
  const sameType = (state.draft?.picks || []).filter(x => x.teamId === team.id && x.aid && x.type === type).length;
  const cap = Math.max(2, Math.ceil(((state.draft?.rounds ?? 11) * (TYPE_SHARE_CAP[type] ?? 0.6))));
  if (sameType >= cap) v *= Math.pow(0.88, sameType - cap + 1);
  // 계약 요구: 남은 신인 예산 대비 부담
  const fund = rookieFund(state, team);
  const ask = rookieAsk(state, p, { no: Math.max(1, (state.draft?.cursor || 0) + 1), round: currentPick(state)?.round || 1, inRound: currentPick(state)?.inRound || 1 });
  if (ask > fund.budget - fund.committed) v *= 0.65;
  if (style.cost && p.amateur.wantBonus > 1.15) v *= 0.92;
  if (p.amateur.proIntent < 30) v *= 0.85; // 계약 거부 위험
  v *= 0.96 + hash01(team.id, p.scoutSeed, 'taste') * 0.08; // 구단 취향(작은 편차)
  return Math.round(v * 10) / 10;
}

/** AI 지명 결정: 가장 가치가 높은 후보. 남은 로스터 여유가 없고 후보 가치가 낮으면 지명 포기 */
export function aiChoose(state, teamId) {
  const team = teamOf(state, teamId);
  const pool = Object.values(state.amateurs).filter(p => eligibility(state, p).ok);
  if (!pool.length) return null;
  const known = pool.filter(p => levelOf(team, p.id));
  const cands = (known.length >= 5 ? known : pool);
  let best = null, bv = -Infinity;
  for (const p of cands) { const v = draftValue(state, team, p); if (v > bv) { bv = v; best = p; } }
  const pk = currentPick(state);
  // 로스터 여유: 시즌 후 정리 가능한 선수(유망주·최근 입단·외국인 제외, 최대 16명)까지 감안
  const cuttable = Math.min(16, team.roster.map(id => state.players[id]).filter(p => p && !p.foreign && !(p.age <= 24 && p.potential >= 62) && (p.rookieYear ?? 0) < state.year - 1).length);
  const devRules = state.rules?.development || DEFAULT_RULES.development;
  const rosterCap = Math.min(ruleValue(rulesOf(state).rosterMax), ruleValue(devRules.aiRosterTarget ?? DEFAULT_RULES.development.aiRosterTarget) + 3);
  const rosterRoom = rosterCap - team.roster.length + cuttable - Object.values(state.draft.signings).filter(s => s.teamId === teamId).length;
  const thr = ruleValue(draftRules(state).passThreshold) ?? 0.35;
  const firstValue = state.draft._topValue ||= bv;
  if (pk && pk.round >= 7 && ruleValue(draftRules(state).allowPass) && (rosterRoom < 4 || bv < firstValue * thr * 0.25)) return null;
  return best;
}

export function aiPickOnce(state) {
  const pk = currentPick(state);
  if (!pk) return null;
  const p = aiChoose(state, pk.teamId);
  return p ? makePick(state, pk.teamId, p.id) : passPick(state, pk.teamId);
}
/** 사용자 순번이 올 때까지 AI 지명 진행 */
export function runUntilUser(state) {
  let n = 0;
  while (currentPick(state) && currentPick(state).teamId !== state.userTeamId && n++ < 500) aiPickOnce(state);
  return currentPick(state);
}
/** 남은 지명 전체 자동 진행(사용자 순번도 AI 판단으로 대신 지명) */
export function autoDraft(state) {
  if (state.draft?.status === 'upcoming') startDraft(state);
  let n = 0;
  while (currentPick(state) && n++ < 500) aiPickOnce(state);
}

function finishDraft(state) {
  const d = state.draft;
  d.status = 'done';
  delete d._topValue;
  state.draftHistory ||= {};
  state.draftHistory[d.year] = {
    year: d.year, order: d.order.slice(), poolSize: d.poolSize, strategies: Object.fromEntries(state.teams.map(t => [t.id, t.strategy])),
    picks: d.picks.map(x => ({ no: x.no, round: x.round, inRound: x.inRound, teamId: x.teamId, origTeamId: x.origTeamId, aid: x.aid, name: x.name || null, pos: x.pos || null, type: x.type || null, passed: x.passed, status: x.aid ? 'pending' : 'passed', bonus: null }))
  };
}

// ---------------- 신인 계약 ----------------

export function rookieFund(state, team, year = state.draft?.year ?? state.year) {
  team.rookieFund ||= {};
  const f = team.rookieFund[year] ||= { budget: ruleValue(draftRules(state).budgetByWealth)[team.wealth || 'MID'], spent: 0, committed: 0 };
  return f;
}

/** 순번 기준 계약금 (게임 기본 규칙) */
export function slotBonus(state, pick) {
  const scale = ruleValue(draftRules(state).bonusScale);
  const n = state.teams.length;
  const base = scale[Math.min(scale.length - 1, pick.round - 1)];
  const pos = (pick.inRound - 1) / Math.max(1, n - 1);
  return base * (pick.round === 1 ? 1.25 - 0.5 * pos : 1.1 - 0.2 * pos);
}
/** 선수 희망 계약금: 순번 + 잠재력(시장 가치) + 개인 성향 */
export function rookieAsk(state, p, pick) {
  const slotPot = 80 - (pick.no - 1) * 0.18;
  const mkt = clamp(0.85 + (p.potential - slotPot) * 0.02, 0.8, 1.4);
  return Math.round(slotBonus(state, pick) * (p.amateur?.wantBonus ?? 1) * mkt / 100) * 100;
}

/**
 * 계약 제안에 대한 선수 반응. 금액만 올린다고 무조건 계약하지 않는다:
 * 프로 진출 의사가 낮은 선수(진학·해외 희망)는 수락 확률 상한이 낮고, 협상은 최대 3번.
 */
export function respondRookieOffer(state, rng, aid, bonus) {
  const d = state.draft;
  const sg = d?.signings?.[aid];
  if (!sg || sg.status !== 'pending') throw new Error('계약 협상 중인 지명 선수가 아닙니다.');
  const p = state.amateurs[aid];
  const team = teamOf(state, sg.teamId);
  const fund = rookieFund(state, team, d.year);
  bonus = Math.round(Number(bonus) || 0);
  if (bonus < 0) throw new Error('계약금은 0 이상이어야 합니다.');
  if (fund.spent + bonus > fund.budget) return { result: 'invalid', errors: [`신인 계약 예산 초과 (남은 예산 ${(fund.budget - fund.spent).toLocaleString()}만원)`] };
  sg.offers += 1; sg.lastOffer = bonus;
  const ratio = Math.min(1.3, bonus / Math.max(1, sg.ask));
  const intent = p.amateur.proIntent;
  let pr = clamp(0.1 + (ratio - 0.8) * 2.2 + (intent - 60) / 80, 0.02, 0.97);
  if (intent < 35) pr = Math.min(pr, 0.55);
  const roll = rng.next();
  let result;
  if (ratio < 0.6) result = 'reject';
  else if (roll < pr) result = 'accept';
  else result = 'counter';
  sg.history.push({ bonus, result });
  if (result === 'accept') { signRookie(state, sg.teamId, aid, { bonus }); return { result, sg }; }
  if (sg.offers >= 3) { refuseRookie(state, aid, '계약 거부'); return { result: 'refused', sg }; }
  if (result === 'counter') sg.ask = Math.round(sg.ask * 0.97 / 100) * 100;
  return { result, counter: sg.ask, sg };
}

export function refuseRookie(state, aid, why) {
  const sg = state.draft.signings[aid];
  sg.status = 'refused';
  const p = state.amateurs[aid];
  if (p) { setEarlyOutcome(p, 'refused', {}, state.draft.year); p.amateur.status = 'refused'; p.amateur.history.push({ year: state.draft.year, event: `${teamOf(state, sg.teamId).short} 입단 ${why}` }); }
  const h = state.draftHistory?.[state.draft.year]?.picks.find(x => x.aid === aid);
  if (h) h.status = 'refused';
}

/**
 * 계약 체결: 소속 변경 · 계약 ID 생성 · 재정 반영 · 통산 기록 생성 · 입단 예정 명단 등록(로스터 등록은 오프시즌 개장 시)
 * opts: { bonus, dev(육성 선수 계약) }
 */
export function signRookie(state, teamId, aid, { bonus = 0, dev = false } = {}) {
  const p = state.amateurs[aid];
  const team = teamOf(state, teamId);
  if (!p || !team) throw new Error('계약할 수 없는 선수입니다.');
  const year = state.draft?.year ?? state.year;
  const startYear = year + 1;
  const dr = draftRules(state);
  const sg = state.draft?.signings?.[aid];
  if (p.amateur.status === 'active') syncAmateurFields(state, p); // 육성 선수(미지명)는 계약 시점 값으로
  const careerType = p.amateur.amateurCareerType;
  delete state.amateurs[aid];
  state.players[aid] = p;
  p.amateur.status = 'signed';
  p.amateur.history.push({ year, event: dev ? `${team.short} 육성 선수 계약` : `${team.short} 입단 계약(계약금 ${bonus.toLocaleString()}만원)` });
  p.teamId = teamId;
  p.squad = '입단예정';
  p.joinYear = startYear;
  p.rookieYear = startYear;
  p.serviceYears = 0; p.faService = 0; p.regDays = 0; p.faCount = 0;
  p.career = p.career || [];
  p.devPlayer = dev;
  const a = p.amateur;
  p.education = AMATEUR_TYPES[careerType]?.education ?? (a.level === 'college' && a.grade >= 4 ? '대졸' : '고졸');
  a.amateurCareerType = careerType;
  a.graduationStatus = a.graduationStatus === 'expected' ? 'graduated' : a.graduationStatus === 'enrolled' ? 'left_early' : a.graduationStatus;
  if (a.earlyApplication && ['applied', 'drafted'].includes(a.earlyApplication.status)) { a.earlyApplication.status = 'signed'; setEarlyOutcome(p, 'signed', { bonus, teamId, ...(sg ? { round: sg.round, pickNo: sg.no } : { dev: true }) }, year); }
  p.teamHistory = [{ year, from: null, to: teamId, how: dev ? '육성 선수 입단' : '신인 드래프트 입단' }];
  p.draft = sg ? { year, round: sg.round, no: sg.no, teamId, bonus, type: state.draft?.picks?.find(x => x.aid === aid)?.type || state.draftHistory?.[year]?.picks.find(x => x.aid === aid)?.type || careerType || entryType(state, p) } : { year, round: null, no: null, teamId, bonus: 0, type: 'undrafted' };
  const years = ruleValue(dr.rookieContractYears) || 1;
  const c = createContract(state, { playerId: aid, teamId, type: dev ? 'develop' : 'rookie', startYear, years, aav: minSalary(state, startYear), signingBonus: bonus, origin: dev ? 'develop' : 'draft', note: dev ? '육성 선수 계약' : `${year} 신인 드래프트 ${sg?.round}라운드` });
  if (bonus) charge(state, teamId, 'bonus', bonus, `${p.name} 신인 계약금`, { year: state.year });
  if (sg) { sg.status = 'signed'; sg.bonus = bonus; sg.contractId = c.id; const f = rookieFund(state, team, year); f.spent += bonus; }
  const h = state.draftHistory?.[year]?.picks.find(x => x.aid === aid);
  if (h) { h.status = 'signed'; h.bonus = bonus; }
  (team.incoming ||= []).push(aid);
  (state.transactions ||= []).push({ year: state.year, date: state.schedule?.[state.dayIndex]?.date || `${state.year}`, type: dev ? 'dev-sign' : 'draft-sign', teamId, pids: [aid], names: [p.name], note: dev ? '육성 선수 계약' : `${sg?.round}라운드 지명 · 계약금 ${bonus.toLocaleString()}만원`, amount: bonus });
  return c;
}

/** AI 구단 신인 계약: 희망액 근처에서 시작해 최대 3번 제시 (재정 안정형은 낮게 시작) */
export function aiNegotiateRookies(state, rng, teamId) {
  const team = teamOf(state, teamId);
  const style = DRAFT_STYLE[team.strategy] || DRAFT_STYLE.balanced;
  for (const sg of Object.values(state.draft.signings).filter(s => s.teamId === teamId && s.status === 'pending')) {
    const fund = rookieFund(state, team, state.draft.year);
    const start = style.cost ? 0.9 : 0.97;
    const offer = Math.round(Math.min(fund.budget - fund.spent, sg.ask * (start + sg.offers * 0.05)) / 100) * 100;
    if (offer < sg.ask * 0.6) { refuseRookie(state, sg.aid, '협상 결렬(예산 부족)'); continue; }
    respondRookieOffer(state, rng, sg.aid, offer);
  }
}

// ---------------- 육성 선수(드래프트 미지명) ----------------

export function devRosterCount(state, team) {
  return (team.devRoster || []).length + (team.incoming || []).filter(id => state.players[id]?.devPlayer).length;
}
export function devCandidates(state) {
  if (state.draft?.status !== 'done') return [];
  return Object.values(state.amateurs).filter(p => p.amateur.status === 'active' && eligibility(state, p).ok);
}
export function signDevPlayer(state, teamId, aid) {
  const team = teamOf(state, teamId);
  const p = state.amateurs?.[aid];
  if (!p) throw new Error('존재하지 않는 선수입니다.');
  if (state.draft?.status !== 'done' || state.draft.year !== state.year || state.phase !== 'regular' && state.phase !== 'postseason') throw new Error('육성 선수 계약은 드래프트 종료 후 오프시즌 개장 전까지 할 수 있습니다.');
  if (!eligibility(state, p).ok || p.amateur.status !== 'active') throw new Error(`${p.name}: 육성 선수 계약 대상이 아닙니다.`);
  const max = ruleValue((state.rules?.development || DEFAULT_RULES.development).devRosterMax);
  if (devRosterCount(state, team) >= max) throw new Error(`육성 선수 보유 한도(${max}명)가 찼습니다.`);
  if (p.amateur.proIntent < 35) { p.amateur.status = 'refused'; p.amateur.history.push({ year: state.year, event: `${team.short} 육성 제안 거절` }); return { result: 'refused' }; }
  signRookie(state, teamId, aid, { bonus: 0, dev: true });
  state.draft.devSignings.push({ aid, teamId });
  return { result: 'signed' };
}
export function aiSignDevPlayers(state, teamId) {
  const team = teamOf(state, teamId);
  const want = { develop: 4, rebuild: 3, balanced: 2, contend: 1, frugal: 2 }[team.strategy] ?? 2;
  const max = ruleValue((state.rules?.development || DEFAULT_RULES.development).devRosterMax);
  const cands = devCandidates(state).map(p => ({ p, v: draftValue(state, team, p) })).sort((a, b) => b.v - a.v);
  let n = 0;
  for (const { p } of cands) {
    if (n >= want || devRosterCount(state, team) >= max) break;
    if (p.potential < 55 && !levelOf(team, p.id)) continue;
    try { if (signDevPlayer(state, teamId, p.id).result === 'signed') n++; } catch { /* 다음 후보 */ }
  }
  return n;
}

export { scoutingReport, AMATEUR_TYPES };
