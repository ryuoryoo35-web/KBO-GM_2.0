// 트레이드: 가치 평가 · AI 판단 · 검증 · 실행
// 가치 평가 요소: 현재 능력, 잠재력, 나이, 포지션 희소성, 최근 성적, 계약 기간·연봉(잔여 계약 대비 가치), 부상·부상 이력,
// 팀의 현재 전력(포지션 필요도), 구단 운영 전략(우승 도전형은 즉시 전력, 리빌딩·육성형은 젊은 선수 선호).
import { clamp } from '../core/rng.js';
import { contractOf, marketValue, remainingGuaranteed, yearsLeft, perfScore, rulesOf, financeSummary, contractYear } from './contracts.js';
import { emptyBatStats, emptyPitStats } from './player.js';
import { autoAssignSquads } from './ai.js';
import { ruleValue } from '../data/league-rules.js';
import { pickValue, draftRules } from './draft.js';
import { recordMove } from '../core/league-history.js';
import { perceivedPotential } from './scouting.js';

// 전략별 가중치: now(즉시 전력), future(미래 가치), money(잔여 계약 부담에 대한 민감도)
export const STRATEGY_WEIGHTS = {
  contend: { now: 1.0, future: 0.25, money: 0.5 },
  balanced: { now: 0.75, future: 0.55, money: 0.8 },
  rebuild: { now: 0.35, future: 1.0, money: 1.0 },
  develop: { now: 0.45, future: 1.15, money: 0.9 },
  frugal: { now: 0.6, future: 0.6, money: 1.7 }
};
const SCARCITY = { C: 1.15, SS: 1.1, CF: 1.05, '2B': 1.03, '3B': 1.0, SP: 1.08, RP: 0.8, CL: 0.85, '1B': 0.92, LF: 0.95, RF: 0.95, DH: 0.85 };
const curve = o => Math.pow(Math.max(0, o - 38), 2) / 10;
export const TRADE_COOLDOWN_DAYS = 30;

/** 포지션 필요도: 해당 팀 같은 포지션 최고 선수보다 나으면 가점, 뎁스가 넘치면 감점 */
function needFactor(state, p, teamId, excluding = []) {
  const t = state.teams.find(x => x.id === teamId);
  const ex = new Set([p.id, ...excluding]);
  const mates = t.roster.map(id => state.players[id]).filter(q => q && !q.retired && !ex.has(q.id));
  if (p.isPitcher) {
    const same = mates.filter(q => (p.pos === 'SP' ? q.pos === 'SP' : q.isPitcher && q.pos !== 'SP')).map(q => q.ovr).sort((a, b) => b - a);
    const slot = p.pos === 'SP' ? 4 : 6;
    const ref = same[slot] ?? 40;
    return p.ovr > ref + 3 ? 1.15 : p.ovr < ref - 5 ? 0.85 : 1;
  }
  const same = mates.filter(q => !q.isPitcher && q.pos === p.pos).map(q => q.ovr).sort((a, b) => b - a);
  const best = same[0] ?? 40;
  return p.ovr > best + 2 ? 1.2 : same.length >= 3 && p.ovr < (same[1] ?? 40) ? 0.82 : 1;
}

/** teamId 구단이 보는 선수 p 의 트레이드 가치 */
export function playerTradeValue(state, p, teamId, opts = {}) {
  const team = state.teams.find(t => t.id === teamId);
  const w = STRATEGY_WEIGHTS[team?.strategy] || STRATEGY_WEIGHTS.balanced;
  const perf = perfScore(state, p);
  const now = curve(p.ovr + perf * 2);
  const youth = p.age <= 22 ? 0.8 : p.age <= 25 ? 0.6 : p.age <= 27 ? 0.3 : 0;
  const peak = p.ovr + Math.max(0, perceivedPotential(state, teamId, p) - p.ovr) * youth - Math.max(0, p.age - 30) * 1.5;
  const future = curve(peak);
  let v = (w.now * now + w.future * future) * (SCARCITY[p.pos] ?? 1);
  if (p.age >= 33) v *= team?.strategy === 'contend' ? 0.9 : 0.7;
  // 부상: 현재 부상 기간·누적 부상 이력
  if (p.injury) v *= 1 - Math.min(0.5, p.injury.days / 200);
  v *= 1 - Math.min(0.15, (p.injuryHistory?.length || 0) * 0.03);
  v *= needFactor(state, p, teamId, opts.excluding);
  // 계약: 남은 기간 동안 (시장 가치 - 연봉) 잉여가 크면 가치 ↑, 고액 장기 계약이면 ↓
  const c = contractOf(state, p);
  const yl = Math.max(1, yearsLeft(state, c) || 1);
  const owed = remainingGuaranteed(state, c) || (c?.salaryByYear?.[contractYear(state)] ?? 0);
  const surplus = marketValue(state, p) * Math.min(yl, 3) - owed;
  v += w.money * surplus / 4000;
  if (p.foreign && yl <= 1) v *= 0.85; // 외국인 단년 계약은 시즌 후 이탈 가능성
  return Math.round(v * 10) / 10;
}

/** 여러 명을 받을 때 수량 할인: 가장 좋은 선수 1.0, 이후 0.7·0.5·0.35… (잡다한 선수 여러 명으로 스타를 사는 것 방지) */
export function packageValue(values) {
  const sorted = values.slice().sort((a, b) => b - a);
  const mult = [1, 0.7, 0.5, 0.35, 0.25];
  return sorted.reduce((a, v, i) => a + (v > 0 ? v * (mult[i] ?? 0.2) : v), 0);
}

export function tradeWindowOpen(state) {
  if (state.phase === 'offseason') return { open: true };
  if (state.phase === 'postseason') return { open: false, reason: '포스트시즌 중에는 트레이드할 수 없습니다.' };
  const day = state.schedule?.[state.dayIndex];
  const deadline = ruleValue(rulesOf(state).tradeDeadline);
  if (day && day.date.slice(5) > deadline) return { open: false, reason: `트레이드 마감일(${deadline.replace('-', '월 ')}일)이 지났습니다.` };
  return { open: true };
}

/**
 * 트레이드 검증: 존재하지 않는 선수, 중복, 소속 불일치, 최근 이적, 로스터·외국인 한도
 * deal: { a: teamId, b: teamId, aGives: [pid], bGives: [pid] }
 */
export function validateTrade(state, deal) {
  const errors = [];
  const win = tradeWindowOpen(state);
  if (!win.open) errors.push(win.reason);
  if (deal.a === deal.b) errors.push('같은 구단끼리는 트레이드할 수 없습니다.');
  const ta = state.teams.find(t => t.id === deal.a), tb = state.teams.find(t => t.id === deal.b);
  if (!ta || !tb) { errors.push('존재하지 않는 구단입니다.'); return errors; }
  const all = [...deal.aGives, ...deal.bGives];
  const aP = deal.aPicks || [], bP = deal.bPicks || [];
  if ((!deal.aGives.length && !aP.length) || (!deal.bGives.length && !bP.length)) errors.push(aP.length || bP.length ? '양쪽 모두 선수 또는 지명권을 1개 이상 포함해야 합니다.' : '양쪽 모두 1명 이상 포함해야 합니다.');
  if (new Set(all).size !== all.length) errors.push('같은 선수가 중복으로 포함되어 있습니다.');
  // v0.4: 신인 지명권 (설정에서 허용할 때만, 아직 행사하지 않은 지명권만)
  if (aP.length || bP.length) {
    if (!draftRules(state).pickTrading) errors.push('지명권 트레이드가 허용되지 않는 설정입니다.');
    for (const [team, list] of [[ta, aP], [tb, bP]]) for (const k of list) {
      const y = Number(String(k).split(':')[0]);
      if (state.draftPicks?.[k] !== team.id) errors.push(`${team.short}: 보유하지 않은 지명권입니다 (${k}).`);
      else if (y < state.year || (y === state.year && state.draft?.year === y && state.draft.status !== 'upcoming')) errors.push(`이미 행사된(또는 진행 중인) 드래프트의 지명권입니다 (${k}).`);
    }
    if (new Set([...aP, ...bP]).size !== aP.length + bP.length) errors.push('같은 지명권이 중복으로 포함되어 있습니다.');
  }
  const dayNo = state.dayNo || 0;
  for (const [team, list] of [[ta, deal.aGives], [tb, deal.bGives]]) {
    for (const id of list) {
      const p = state.players[id];
      if (!p) { errors.push(`존재하지 않는 선수(${id})입니다.`); continue; }
      if (p.retired) errors.push(`${p.name}: 은퇴 선수입니다.`);
      if (p.teamId !== team.id || !team.roster.includes(id)) errors.push(`${p.name}: ${team.short} 소속이 아닙니다.`);
      if (p.lastTradedDay != null && dayNo - p.lastTradedDay < TRADE_COOLDOWN_DAYS) errors.push(`${p.name}: 최근 트레이드된 선수는 ${TRADE_COOLDOWN_DAYS}일 동안 다시 트레이드할 수 없습니다.`);
      if (state.market?.waivers?.some(w => w.pid === id)) errors.push(`${p.name}: 웨이버 공시 중인 선수입니다.`);
    }
  }
  if (errors.length) return errors;
  const r = rulesOf(state);
  const max = ruleValue(r.rosterMax);
  for (const [team, out, inn] of [[ta, deal.aGives, deal.bGives], [tb, deal.bGives, deal.aGives]]) {
    const after = team.roster.filter(id => !out.includes(id)).concat(inn).map(id => state.players[id]);
    if (after.length > max) errors.push(`${team.short}: 보유 한도(${max}명)를 넘습니다.`);
    const fr = after.filter(p => p.foreign && !p.asia).length, as = after.filter(p => p.foreign && p.asia).length;
    if (fr > r.foreign.maxForeign) errors.push(`${team.short}: 외국인 선수 보유 한도(${r.foreign.maxForeign}명)를 넘습니다.`);
    if (as > r.foreign.maxAsia) errors.push(`${team.short}: 아시아쿼터 한도(${r.foreign.maxAsia}명)를 넘습니다.`);
    if (after.filter(p => p.isPitcher).length < 16) errors.push(`${team.short}: 투수가 16명 미만이 됩니다.`);
    if (after.filter(p => !p.isPitcher && (p.pos === 'C' || p.field?.positions?.C)).length < 2) errors.push(`${team.short}: 포수가 2명 미만이 됩니다.`);
    if (after.filter(p => !p.isPitcher).length < 15) errors.push(`${team.short}: 야수가 15명 미만이 됩니다.`);
  }
  return errors;
}

/**
 * AI 판단. aiTeam 입장에서 받는 선수(incoming)와 주는 선수(outgoing)의 가치를 비교한다.
 * 결과: accept | counter | reject (+ 이유, 역제안)
 */
export function evaluateTrade(state, aiTeamId, incoming, outgoing, { margin = 0.06, inPicks = [], outPicks = [] } = {}) {
  const val = id => playerTradeValue(state, state.players[id], aiTeamId, { excluding: outgoing });
  const inVals = [...incoming.map(val), ...inPicks.map(k => pickValue(state, k, aiTeamId))];
  const outVals = [...outgoing.map(id => playerTradeValue(state, state.players[id], aiTeamId)), ...outPicks.map(k => pickValue(state, k, aiTeamId))];
  const gain = packageValue(inVals), loss = packageValue(outVals);
  const team = state.teams.find(t => t.id === aiTeamId);
  const reasons = [];
  // 재정: 받는 연봉이 예산 여유를 넘으면 거절 (재정 안정형은 더 엄격)
  const salIn = incoming.reduce((a, id) => a + (contractOf(state, state.players[id])?.salaryByYear?.[contractYear(state)] || 0), 0);
  const salOut = outgoing.reduce((a, id) => a + (contractOf(state, state.players[id])?.salaryByYear?.[contractYear(state)] || 0), 0);
  const fin = financeSummary(state, aiTeamId);
  const slack = team.strategy === 'frugal' ? 0.5 : 1;
  if (salIn - salOut > Math.max(0, fin.available) * slack) reasons.push('연봉 부담이 예산 여유를 넘습니다');
  const need = loss * (1 + margin) + 1.5;
  let result;
  if (reasons.length) result = 'reject';
  else if (gain >= need) { result = 'accept'; reasons.push('가치가 균형 이상입니다'); }
  else if (gain >= need * 0.72) { result = 'counter'; reasons.push('조금 더 보태면 고려하겠습니다'); }
  else { result = 'reject'; reasons.push(gain < loss * 0.5 ? '가치 차이가 너무 큽니다' : '제안 가치가 부족합니다'); }
  const st = team.strategy;
  if (st === 'rebuild' || st === 'develop') { if (incoming.some(id => state.players[id].age >= 32)) reasons.push('고연령 선수는 선호하지 않습니다'); }
  if (st === 'contend' && incoming.length && incoming.every(id => state.players[id].ovr < 50)) reasons.push('즉시 전력감을 원합니다');
  return { result, gain: round1(gain), loss: round1(loss), need: round1(need), reasons, inVals, outVals };
}
const round1 = v => Math.round(v * 10) / 10;

/** 역제안: 부족한 가치를 채울 상대(사용자) 선수 1명을 추가로 요구하거나, 내주기로 한 선수 1명을 뺀다 */
export function counterProposal(state, aiTeamId, otherTeamId, incoming, outgoing) {
  const ev = evaluateTrade(state, aiTeamId, incoming, outgoing);
  const gap = ev.need - ev.gain;
  const other = state.teams.find(t => t.id === otherTeamId);
  const cands = other.roster.filter(id => !incoming.includes(id)).map(id => ({ id, v: playerTradeValue(state, state.players[id], aiTeamId, { excluding: outgoing }) }))
    .filter(x => x.v > 0).sort((a, b) => a.v - b.v);
  for (const c of cands) {
    const trial = evaluateTrade(state, aiTeamId, [...incoming, c.id], outgoing);
    if (trial.result === 'accept' && validateTrade(state, { a: otherTeamId, b: aiTeamId, aGives: [...incoming, c.id], bGives: outgoing }).length === 0) {
      return { type: 'add', pid: c.id, incoming: [...incoming, c.id], outgoing, gap: round1(gap) };
    }
  }
  if (outgoing.length > 1) {
    const sorted = outgoing.slice().sort((a, b) => playerTradeValue(state, state.players[b], aiTeamId) - playerTradeValue(state, state.players[a], aiTeamId));
    const out2 = outgoing.filter(id => id !== sorted[0]);
    const trial = evaluateTrade(state, aiTeamId, incoming, out2);
    if (trial.result === 'accept') return { type: 'remove', pid: sorted[0], incoming, outgoing: out2, gap: round1(gap) };
  }
  return null;
}

// ---------------- 실행 ----------------

const subtract = (a, b) => { const o = {}; for (const k of Object.keys(a)) o[k] = (a[k] || 0) - (b?.[k] || 0); return o; };
const addTo = (a, b) => { for (const k of Object.keys(b)) if (typeof b[k] === 'number') a[k] = (a[k] || 0) + b[k]; return a; };

/**
 * 시즌 중 이적 시 기록 분리: 이전 소속팀 기간 기록을 state.stints 에 스냅샷으로 남긴다.
 * seasonStats[pid] 는 선수의 시즌 전체 합계(개인 기록·타이틀용)로 유지되고, 팀 기록·커리어는 구간별로 나뉜다.
 */
export function recordStint(state, pid, fromTeamId) {
  const s = state.seasonStats?.[pid];
  if (!s) return;
  state.stints ||= {};
  const prev = state.stints[pid] || [];
  const before = prev.reduce((acc, x) => ({ bat: addTo(acc.bat, x.bat), pit: addTo(acc.pit, x.pit) }), { bat: emptyBatStats(), pit: emptyPitStats() });
  const part = { teamId: fromTeamId, bat: subtract(s.bat, before.bat), pit: subtract(s.pit, before.pit) };
  if (part.bat.g || part.pit.g) prev.push(part);
  state.stints[pid] = prev;
}

/** 선수 시즌 기록을 구단별 구간으로 분리 (팀 기록·커리어 저장용) */
export function seasonSplits(state, pid) {
  const s = state.seasonStats?.[pid];
  if (!s) return [];
  const stints = state.stints?.[pid] || [];
  if (!stints.length) return [{ teamId: s.teamId, bat: s.bat, pit: s.pit }];
  const before = stints.reduce((acc, x) => ({ bat: addTo(acc.bat, x.bat), pit: addTo(acc.pit, x.pit) }), { bat: emptyBatStats(), pit: emptyPitStats() });
  const last = { teamId: s.teamId, bat: subtract(s.bat, before.bat), pit: subtract(s.pit, before.pit) };
  return [...stints, ...(last.bat.g || last.pit.g ? [last] : [])];
}

/** 선수 한 명을 다른 구단으로 이동 (트레이드·웨이버 클레임 공용) — 계약은 그대로 승계 */
export function movePlayer(state, pid, toTeamId, how, date = null) {
  const p = state.players[pid];
  const from = p.teamId && state.teams.find(t => t.id === p.teamId);
  if (from) {
    from.roster = from.roster.filter(id => id !== pid);
    if (state.phase === 'regular') recordStint(state, pid, from.id);
  }
  const to = state.teams.find(t => t.id === toTeamId);
  if (!to.roster.includes(pid)) to.roster.push(pid);
  p.lastTeamId = from ? from.id : p.lastTeamId;
  p.teamId = toTeamId;
  if (state.seasonStats?.[pid]) state.seasonStats[pid].teamId = toTeamId;
  (p.teamHistory ||= []).push({ year: state.year, date, from: from?.id || null, to: toTeamId, how });
  const c = contractOf(state, p);
  if (c && c.status === 'active') { c.teamId = toTeamId; c.history.push({ year: state.year, date, event: how, teamId: toTeamId, note: `${from?.short || '자유계약'} → ${to.short}` }); }
}

/** 트레이드 실행 (검증 통과 후). 선수 id·기록·부상 상태는 그대로, 소속·계약 구단만 바뀐다. */
export function executeTrade(state, deal, { date = null } = {}) {
  const errors = validateTrade(state, deal);
  if (errors.length) throw new Error(errors.join(' / '));
  for (const id of deal.aGives) movePlayer(state, id, deal.b, '트레이드', date);
  for (const id of deal.bGives) movePlayer(state, id, deal.a, '트레이드', date);
  const dayNo = state.dayNo || 0;
  for (const id of [...deal.aGives, ...deal.bGives]) state.players[id].lastTradedDay = dayNo;
  for (const k of deal.aPicks || []) state.draftPicks[k] = deal.b;
  for (const k of deal.bPicks || []) state.draftPicks[k] = deal.a;
  for (const t of [deal.a, deal.b]) autoAssignSquads(state.teams.find(x => x.id === t), state.players);
  const rec = { id: `T${(state.seq.trade = (state.seq?.trade || 0) + 1)}`, year: state.year, date, phase: state.phase, a: deal.a, b: deal.b, aGives: deal.aGives.slice(), bGives: deal.bGives.slice(), names: Object.fromEntries([...deal.aGives, ...deal.bGives].map(id => [id, state.players[id].name])) };
  if (deal.aPicks?.length || deal.bPicks?.length) { rec.aPicks = (deal.aPicks || []).slice(); rec.bPicks = (deal.bPicks || []).slice(); }
  (state.tradeHistory ||= []).push(rec);
  recordMove(state, 'trade', { teamId: deal.a, otherTeamId: deal.b, aGives: deal.aGives, bGives: deal.bGives, aPicks: deal.aPicks, bPicks: deal.bPicks, tradeId: rec.id }); // v0.7: 영구 이적 역사
  return rec;
}

/** 서로 보완되는 두 구단 사이 AI 트레이드 후보 찾기 (오프시즌용, 소수만 성사) */
export function findAiTrade(state, rng, aId, bId) {
  const a = state.teams.find(t => t.id === aId), b = state.teams.find(t => t.id === bId);
  const pickFrom = (team, forTeam) => team.roster.map(id => state.players[id]).filter(p => p && !p.retired && (p.lastTradedDay == null || (state.dayNo || 0) - p.lastTradedDay >= TRADE_COOLDOWN_DAYS))
    .map(p => ({ p, gain: playerTradeValue(state, p, forTeam.id) - playerTradeValue(state, p, team.id) }))
    .filter(x => x.gain > 2).sort((x, y) => y.gain - x.gain).slice(0, 4);
  const aWants = pickFrom(b, a), bWants = pickFrom(a, b);
  if (!aWants.length || !bWants.length) return null;
  const x = rng.pick(aWants).p, y = rng.pick(bWants).p;
  const deal = { a: aId, b: bId, aGives: [y.id], bGives: [x.id] };
  if (validateTrade(state, deal).length) return null;
  const evA = evaluateTrade(state, aId, [x.id], [y.id], { margin: 0.02 });
  const evB = evaluateTrade(state, bId, [y.id], [x.id], { margin: 0.02 });
  return evA.result === 'accept' && evB.result === 'accept' ? deal : null;
}
