// v0.3: 계약 · FA · 트레이드 · 외국인 · 방출/웨이버 · 재정 · AI 운영
import { describe, it, expect, beforeAll } from 'vitest';
import { createNewGame, SAVE_VERSION } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason, teamStats } from '../src/core/season.js';
import {
  createContract, contractOf, remainingGuaranteed, validateContractSpec, faEligible, faRequiredSeasons, faGrade, totalPayroll,
  capPayroll, financeSummary, charge, settleSeasonContracts, salaryIn, activeContracts, marketValue, releasePreview, minSalary
} from '../src/engines/contracts.js';
import { offerUtility, playerAsk, chooseOffer, teamPower } from '../src/engines/negotiation.js';
import { evaluateTrade, validateTrade, executeTrade, playerTradeValue, seasonSplits } from '../src/engines/trade.js';
import { foreignSlots, validateForeignOffer, scoutedOvr } from '../src/engines/foreign.js';
import {
  advanceOffseasonDay, finishOffseason, userRenewalOffer, submitOffer, userProposeTrade, confirmTrade, waivePlayer, claimWaiver,
  processWaivers, releasePlayerNow, STRATEGY_FA, scoutPlayer
} from '../src/core/front-office.js';
import { migrate } from '../src/storage/migration.js';
import { capFor, DEFAULT_RULES } from '../src/data/league-rules.js';

function playSeason(s) {
  while (s.phase === 'regular') simDay(s);
  let g = 0;
  while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
  return s;
}
const team = (s, id) => s.teams.find(t => t.id === id);
const roster = (s, id) => team(s, id).roster.map(x => s.players[x]);
const clone = o => JSON.parse(JSON.stringify(o));

let OFF;          // 1시즌 진행 후 오프시즌 개장 직후 상태 (seed 11)
let OFF_BEFORE;   // 시즌 시작 시점 FA 등록 시즌 수
beforeAll(() => {
  const s = createNewGame({ seed: 11 });
  OFF_BEFORE = Object.fromEntries(Object.values(s.players).map(p => [p.id, p.faService]));
  playSeason(s);
  OFF = s;
});

// ---------------------------------------------------------------- 계약
describe('계약', () => {
  it('새 게임: 모든 소속 선수에게 독립 계약(계약 ID)이 있고 선수 ID로 연결된다', () => {
    const s = createNewGame({ seed: 3 });
    expect(s.version).toBe(SAVE_VERSION);
    for (const t of s.teams) for (const id of t.roster) {
      const c = contractOf(s, s.players[id]);
      expect(c).toBeTruthy();
      expect(c.playerId).toBe(id);
      expect(c.teamId).toBe(t.id);
      expect(c.status).toBe('active');
      expect(c.id).not.toBe(id);
    }
    const types = new Set(Object.values(s.contracts).map(c => c.type));
    for (const k of ['rookie', 'salary', 'fa', 'foreign']) expect(types.has(k)).toBe(true);
  });

  it('신규 계약: 연도별 연봉·계약금·보장액·총액(옵션 포함)이 계산되고 이전 계약은 종료된다', () => {
    const s = createNewGame({ seed: 3 });
    const p = roster(s, 'TWI')[0];
    const old = contractOf(s, p);
    const c = createContract(s, { playerId: p.id, teamId: 'TWI', type: 'multi', years: 3, aav: 20000, signingBonus: 6000, options: [{ metric: 'pa', threshold: 400, amount: 2000 }], incentives: [{ metric: 'postseason', amount: 1000 }] });
    expect(Object.keys(c.salaryByYear)).toEqual(['2027', '2028', '2029']);
    expect(c.guaranteed).toBe(66000);
    expect(c.totalValue).toBe(66000 + 3 * 3000);
    expect(c.endYear).toBe(2029);
    expect(p.contractId).toBe(c.id);
    expect(old.status).toBe('expired');
    expect(p.contractHistory).toContain(c.id);
  });

  it('계약 기간·금액 검증', () => {
    const s = createNewGame({ seed: 3 });
    expect(validateContractSpec(s, { years: 0, aav: 5000 }).length).toBeGreaterThan(0);
    expect(validateContractSpec(s, { years: 1.5, aav: 5000 }).length).toBeGreaterThan(0);
    expect(validateContractSpec(s, { years: 5, aav: 5000, type: 'fa' }).length).toBeGreaterThan(0); // FA 최대 4년(게임 기본값)
    expect(validateContractSpec(s, { years: 2, aav: 1000 }).length).toBeGreaterThan(0);           // 최저 연봉 미만
    expect(validateContractSpec(s, { years: 4, aav: 50000, type: 'fa' })).toEqual([]);
  });

  it('잔여 연봉: 시즌 절반이 지나면 올해 연봉의 절반 + 이후 연도 연봉', () => {
    const s = createNewGame({ seed: 3 });
    const p = roster(s, 'LIO')[3];
    const c = createContract(s, { playerId: p.id, teamId: 'LIO', years: 3, aav: 10000 });
    expect(remainingGuaranteed(s, c)).toBe(30000);
    s.dayIndex = s.schedule.length / 2;
    expect(remainingGuaranteed(s, c)).toBe(5000 + 20000);
  });

  it('시즌 종료 시 만료 계약 정리: 오프시즌 개장 후 만료 연도가 지난 활성 계약이 없다', () => {
    const s = OFF;
    expect(s.phase).toBe('offseason');
    const bad = Object.values(s.contracts).filter(c => c.status === 'active' && c.endYear <= s.year);
    expect(bad).toEqual([]);
    expect(Object.values(s.contracts).filter(c => c.status === 'expired').length).toBeGreaterThan(100);
  });

  it('갱신: AI 구단 보류 선수는 같은 협상 규칙으로 다음 시즌 계약을 맺는다(타결 또는 연봉 조정)', () => {
    const s = OFF;
    const renewed = Object.values(s.contracts).filter(c => c.startYear === s.year + 1 && (c.origin === 'renewal' || c.origin === 'arbitration') && c.teamId !== s.userTeamId);
    expect(renewed.length).toBeGreaterThan(150);
    expect(renewed.filter(c => c.origin === 'renewal').length).toBeGreaterThan(renewed.filter(c => c.origin === 'arbitration').length);
  });

  it('연봉 변경: 사용자 연봉 협상 타결 시 새 연봉으로 계약되고 선수 연봉 표시도 바뀐다', () => {
    const s = clone(OFF);
    const pid = s.market.renewals.find(id => s.market.negotiations[id].kind === 'renewal');
    const neg = s.market.negotiations[pid];
    const res = userRenewalOffer(s, pid, { years: 1, aav: Math.round(neg.ask.aav * 1.25 / 100) * 100 });
    expect(res.result).toBe('accept');
    const c = contractOf(s, s.players[pid]);
    expect(c.startYear).toBe(s.year + 1);
    expect(c.salaryByYear[s.year + 1]).toBe(Math.round(neg.ask.aav * 1.25 / 100) * 100);
    expect(neg.status).toBe('signed');
  });

  it('연봉 협상: 낮은 제시는 거절·재협상되고 인내심이 바닥나면 결렬된다 (금액만으로 결정되지 않음)', () => {
    const s = clone(OFF);
    const pid = s.market.renewals.find(id => s.market.negotiations[id].kind === 'renewal' && s.market.negotiations[id].ask.aav > 8000);
    const neg = s.market.negotiations[pid];
    const results = [];
    for (let i = 0; i < 6 && neg.status === 'open'; i++) results.push(userRenewalOffer(s, pid, { years: 1, aav: Math.max(3000, Math.round(neg.ask.aav * 0.5 / 100) * 100) }).result);
    expect(results[0]).toBe('reject');
    expect(results).not.toContain('accept');
    expect(['holdout', 'declaredFA']).toContain(neg.status);
    expect(() => userRenewalOffer(s, pid, { years: 1, aav: neg.ask.aav * 3 })).toThrow();
  });
});

// ---------------------------------------------------------------- FA
describe('FA', () => {
  it('자격: 고졸 8시즌·대졸 7시즌, FA 계약 후에는 4시즌 뒤 재자격', () => {
    const s = createNewGame({ seed: 4 });
    const p = Object.values(s.players).find(x => !x.foreign);
    p.faCount = 0; p.education = '고졸'; p.faService = 7;
    expect(faEligible(s, p)).toBe(false);
    p.faService = 8; expect(faEligible(s, p)).toBe(true);
    p.education = '대졸'; p.faService = 7; expect(faEligible(s, p)).toBe(true);
    p.faCount = 1; p.faServiceAtLast = 8; p.faService = 11;
    expect(faRequiredSeasons(s, p)).toBe(12);
    expect(faEligible(s, p)).toBe(false);
    const f = Object.values(s.players).find(x => x.foreign);
    f.faService = 20; expect(faEligible(s, f)).toBe(false);
  });

  it('등록일수: 1군 등록 145일 이상인 시즌만 FA 시즌으로 인정된다', () => {
    const s = OFF;
    let credited = 0, notCredited = 0;
    for (const p of Object.values(s.players)) {
      if (OFF_BEFORE[p.id] == null || p.lastRegDays == null || p.retired) continue;
      const diff = p.faService - OFF_BEFORE[p.id];
      if (p.lastRegDays >= 145) { expect(diff).toBe(1); credited++; } else { expect(diff).toBe(0); notCredited++; }
    }
    expect(credited).toBeGreaterThan(100);
    expect(notCredited).toBeGreaterThan(100);
  });

  it('FA 공시: 선언 선수는 무소속이 되고 등급·원소속 구단·요구 조건이 기록된다', () => {
    const s = OFF;
    expect(s.market.fa.length).toBeGreaterThan(5);
    for (const id of s.market.fa) {
      const p = s.players[id], st = s.market.status[id];
      expect(p.teamId).toBe(null);
      expect(['A', 'B', 'C']).toContain(st.grade);
      expect(st.prevTeam).toBeTruthy();
      expect(team(s, st.prevTeam).roster).not.toContain(id);
      expect(st.ask.aav).toBeGreaterThan(0);
    }
  });

  it('FA 등급: 만 35세 이상 신규 FA는 C등급', () => {
    const s = createNewGame({ seed: 4 });
    const p = Object.values(s.players).filter(x => !x.foreign && x.teamId).sort((a, b) => b.salary - a.salary)[0];
    p.faCount = 0; p.age = 30;
    expect(faGrade(s, p)).toBe('A');
    p.age = 35;
    expect(faGrade(s, p)).toBe('C');
  });

  it('다수 제안 · 선택: 결정일에 여러 구단 제안을 비교해 효용이 가장 높은 구단과 계약하고 로스터·보상금에 반영', () => {
    const s = clone(OFF);
    const m = s.market;
    const id = m.fa.slice().sort((a, b) => s.players[b].ovr - s.players[a].ovr)[0];
    const st = m.status[id];
    const prev = st.prevTeam;
    // v0.5: 결정 시점에 자금을 다시 확인하므로, 제안액을 감당할 수 있는 구단만 제안자로 고른다
    const bidders = s.teams.filter(t => t.id !== prev && t.roster.length < 55 && financeSummary(s, t.id).available >= st.ask.aav * 1.2).slice(0, 3).map(t => t.id);
    expect(bidders.length).toBe(3);
    m.offers[id] = bidders.map((tid, i) => ({ teamId: tid, years: st.ask.years, aav: Math.round(st.ask.aav * (1.05 + i * 0.05) / 100) * 100, signingBonus: 0, options: [], incentives: [], day: 0 }));
    st.decisionDay = 1;
    const recvBefore = financeSummary(s, prev, s.year + 1).spent.compRecv;
    advanceOffseasonDay(s);
    const p = s.players[id];
    expect(st.open).toBe(false);
    expect(p.teamId).toBe(st.signedWith);
    expect(st.choice.length).toBeGreaterThanOrEqual(3);
    expect(st.choice[0].teamId).toBe(st.signedWith);
    expect(team(s, p.teamId).roster).toContain(id);
    expect(team(s, prev).roster).not.toContain(id);
    const c = contractOf(s, p);
    expect(c.type).toBe('fa');
    expect(c.teamId).toBe(p.teamId);
    expect(p.faCount).toBeGreaterThanOrEqual(1);
    expect(financeSummary(s, prev, s.year + 1).spent.compRecv).toBeGreaterThan(recvBefore);
    expect(s.transactions.some(x => x.type === 'fa-sign' && x.pids.includes(id))).toBe(true);
  });

  it('돈만으로 결정되지 않음: 우승을 중시하는 선수는 약간 더 많은 금액보다 강팀을 고른다', () => {
    const s = clone(OFF);
    const id = s.market.fa[0];
    const p = s.players[id];
    p.prefs = { ...p.prefs, money: 1, winning: 1.7, playing: 0, loyalty: 0, region: 0, homeCity: '없음' };
    p.lastTeamId = null; p.releasedBy = null;
    const power = Object.fromEntries(s.teams.map(t => [t.id, teamPower(s, t.id).rank01]));
    const sorted = s.teams.slice().sort((a, b) => power[b.id] - power[a.id]);
    const strong = sorted[0].id, weak = sorted[sorted.length - 1].id;
    const ask = playerAsk(s, p, null, 'fa');
    const offers = [{ teamId: weak, years: ask.years, aav: Math.round(ask.aav * 1.15), signingBonus: 0 }, { teamId: strong, years: ask.years, aav: Math.round(ask.aav * 1.12), signingBonus: 0 }];
    const ch = chooseOffer(s, p, offers, ask, { day: 5 });
    expect(ch.offer.teamId).toBe(strong);
    // 같은 조건이면 비금전 요소(전력)가 효용 차이를 만든다
    const uS = offerUtility(s, p, strong, offers[1], ask, { kind: 'fa' }).u, uW = offerUtility(s, p, weak, offers[1], ask, { kind: 'fa' }).u;
    expect(uS).toBeGreaterThan(uW);
  });

  it('협상 거부: 모욕적인 제안을 반복하면 해당 구단과는 협상하지 않는다', () => {
    const s = clone(OFF);
    const id = s.market.fa.find(x => s.market.status[x].ask.aav > 10000);
    let last;
    for (let i = 0; i < 4; i++) last = submitOffer(s, id, { years: 1, aav: minSalary(s) });
    expect(last.status).toBe('refused');
    expect(s.market.status[id].blocked).toContain(s.userTeamId);
  });

  it('시장 마감: 계약하지 못한 FA는 자유계약 선수로 남고, 모든 구단 로스터는 한도 이내', () => {
    const s = clone(OFF);
    finishOffseason(s);
    expect(s.offseason.done).toBe(true);
    expect(s.market.fa).toEqual([]);
    for (const id of s.market.freeAgents) expect(s.players[id].teamId).toBe(null);
    for (const t of s.teams) expect(t.roster.length).toBeLessThanOrEqual(DEFAULT_RULES.rosterMax.value);
    const signed = s.transactions.filter(x => x.type === 'fa-sign' && x.year === s.year);
    expect(signed.length).toBeGreaterThan(3);
    // AI 구단은 전략별 영입 한도를 넘지 않는다
    for (const t of s.teams) if (t.id !== s.userTeamId) expect(signed.filter(x => x.teamId === t.id).length).toBeLessThanOrEqual(STRATEGY_FA[t.strategy].max);
  });
});

// ---------------------------------------------------------------- 트레이드
describe('트레이드', () => {
  const pickPair = (s, a, b) => {
    const pa = roster(s, a).filter(p => !p.foreign).sort((x, y) => y.ovr - x.ovr)[2];
    const pb = roster(s, b).filter(p => !p.foreign).sort((x, y) => y.ovr - x.ovr)[25];
    return [pa, pb];
  };

  it('단일 트레이드: AI 판단 → 최종 승인 → 소속·계약 이전, 선수 ID·부상 상태 유지', () => {
    const s = createNewGame({ seed: 21, userTeamId: 'TIG' });
    const [mine, theirs] = pickPair(s, 'TIG', 'TWI');
    mine.injury = { name: '햄스트링 부상', part: '햄스트링', days: 12, total: 20, phase: '치료' };
    const cBefore = contractOf(s, mine);
    const sal = salaryIn(cBefore, s.year);
    const res = userProposeTrade(s, 'TWI', [mine.id], [theirs.id]);
    expect(res.result).toBe('accept');
    confirmTrade(s);
    expect(mine.teamId).toBe('TWI');
    expect(theirs.teamId).toBe('TIG');
    expect(team(s, 'TWI').roster).toContain(mine.id);
    expect(team(s, 'TIG').roster).not.toContain(mine.id);
    const c = contractOf(s, mine);
    expect(c.id).toBe(cBefore.id);
    expect(c.teamId).toBe('TWI');
    expect(salaryIn(c, s.year)).toBe(sal);
    expect(c.history.some(h => h.event === '트레이드')).toBe(true);
    expect(mine.injury.days).toBe(12);
    expect(s.players[mine.id]).toBe(mine);
    expect(s.tradeHistory.length).toBe(1);
    expect(s.transactions.some(x => x.type === 'trade')).toBe(true);
  });

  it('다대다 트레이드와 로스터 검증', () => {
    const s = createNewGame({ seed: 22 });
    const a = roster(s, 'LAN').filter(p => !p.foreign).slice(0, 2).map(p => p.id);
    const b = roster(s, 'EAG').filter(p => !p.foreign).slice(10, 13).map(p => p.id);
    const deal = { a: 'LAN', b: 'EAG', aGives: a, bGives: b };
    expect(validateTrade(s, deal)).toEqual([]);
    executeTrade(s, deal);
    expect(team(s, 'LAN').roster.length).toBe(54);
    expect(team(s, 'EAG').roster.length).toBe(52);
    for (const id of a) expect(s.players[id].teamId).toBe('EAG');
    for (const id of b) expect(s.players[id].teamId).toBe('LAN');
  });

  it('AI 판단: 저가치 선수 여러 명으로 핵심 선수를 요구하면 거절 / 전략에 따라 가치가 다르다', () => {
    const s = createNewGame({ seed: 23, userTeamId: 'HER' });
    const junk = roster(s, 'HER').filter(p => !p.foreign).sort((x, y) => x.ovr - y.ovr).slice(0, 3).map(p => p.id);
    const star = roster(s, 'TIG').filter(p => !p.foreign).sort((x, y) => y.ovr - x.ovr)[0].id;
    const ev = evaluateTrade(s, 'TIG', junk, [star]);
    expect(ev.result).toBe('reject');
    // 리빌딩 구단은 우승 도전 구단보다 어린 유망주를, 우승 도전 구단은 노장 주전을 상대적으로 높게 본다
    const young = Object.values(s.players).filter(p => !p.foreign && p.age <= 22 && p.potential - p.ovr >= 12)[0];
    const vet = Object.values(s.players).filter(p => !p.foreign && p.age >= 32 && p.ovr >= 56)[0];
    team(s, 'HER').strategy = 'rebuild'; team(s, 'TWI').strategy = 'contend';
    const rY = playerTradeValue(s, young, 'HER') / playerTradeValue(s, vet, 'HER');
    const cY = playerTradeValue(s, young, 'TWI') / playerTradeValue(s, vet, 'TWI');
    expect(rY).toBeGreaterThan(cY);
  });

  it('역제안: 조금 부족한 제안에는 추가 선수를 요구한다', () => {
    const s = createNewGame({ seed: 24, userTeamId: 'TIG' });
    let found = null;
    const mine = roster(s, 'TIG').filter(p => !p.foreign).sort((x, y) => y.ovr - x.ovr);
    const theirs = roster(s, 'LIO').filter(p => !p.foreign).sort((x, y) => y.ovr - x.ovr);
    for (const g of mine.slice(3, 20)) { for (const t of theirs.slice(0, 12)) { const r = userProposeTrade(s, 'LIO', [g.id], [t.id]); if (r.result === 'counter' && r.counter) { found = r; break; } } if (found) break; }
    expect(found).toBeTruthy();
    expect(found.counter.incoming.length + found.counter.outgoing.length).toBeGreaterThan(1);
  });

  it('중복·오류 방지: 없는 선수, 중복 포함, 소속 불일치, 최근 이적, 같은 날 같은 제안', () => {
    const s = createNewGame({ seed: 25, userTeamId: 'TIG' });
    const a = roster(s, 'TIG').filter(p => !p.foreign)[5], b = roster(s, 'TWI').filter(p => !p.foreign)[5];
    expect(validateTrade(s, { a: 'TIG', b: 'TWI', aGives: ['nope'], bGives: [b.id] }).join()).toMatch(/존재하지 않는/);
    expect(validateTrade(s, { a: 'TIG', b: 'TWI', aGives: [a.id, a.id], bGives: [b.id] }).join()).toMatch(/중복/);
    expect(validateTrade(s, { a: 'TIG', b: 'TWI', aGives: [b.id], bGives: [a.id] }).join()).toMatch(/소속이 아닙니다/);
    executeTrade(s, { a: 'TIG', b: 'TWI', aGives: [a.id], bGives: [b.id] });
    expect(validateTrade(s, { a: 'TWI', b: 'TIG', aGives: [a.id], bGives: [b.id] }).join()).toMatch(/최근 트레이드/);
    const c = roster(s, 'TIG').filter(p => !p.foreign).sort((x, y) => x.ovr - y.ovr)[0];
    const d = roster(s, 'TWI').filter(p => !p.foreign).sort((x, y) => y.ovr - x.ovr)[0];
    const r1 = userProposeTrade(s, 'TWI', [c.id], [d.id]);
    expect(r1.result).toBe('reject');
    expect(userProposeTrade(s, 'TWI', [c.id], [d.id]).result).toBe('duplicate');
  });

  it('시즌 중 트레이드: 이전 구단 기간 기록은 이전 구단에 남고 선수 시즌 합계는 유지된다', () => {
    const s = createNewGame({ seed: 26 });
    for (let i = 0; i < 25; i++) simDay(s);
    const p = roster(s, 'BEA').filter(x => !x.isPitcher && !x.foreign && (s.seasonStats[x.id]?.bat.pa || 0) > 40)[0];
    const q = roster(s, 'WIZ').filter(x => !x.isPitcher && !x.foreign)[8];
    const before = clone(s.seasonStats[p.id]);
    const beaBefore = teamStats(s).BEA.bat.pa;
    executeTrade(s, { a: 'BEA', b: 'WIZ', aGives: [p.id], bGives: [q.id] });
    for (let i = 0; i < 15; i++) simDay(s);
    const parts = seasonSplits(s, p.id);
    expect(parts[0].teamId).toBe('BEA');
    expect(parts[0].bat.pa).toBe(before.bat.pa);
    const tot = parts.reduce((a, x) => a + x.bat.pa, 0);
    expect(tot).toBe(s.seasonStats[p.id].bat.pa);
    expect(teamStats(s).BEA.bat.pa).toBeGreaterThanOrEqual(beaBefore);
    if (parts.length > 1) expect(parts[1].teamId).toBe('WIZ');
  });
});

// ---------------------------------------------------------------- 외국인
describe('외국인 선수', () => {
  it('보유 한도: 외국인 3명 + 아시아쿼터 1명, 아시아쿼터 금액 상한', () => {
    const s = createNewGame({ seed: 31 });
    for (const t of s.teams) { const sl = foreignSlots(s, t.id); expect(sl.regular).toBe(3); expect(sl.openRegular).toBe(0); expect(sl.openAsia).toBe(1); }
    const asia = { asia: true };
    expect(validateForeignOffer(s, asia, 200000)).toEqual([]);
    expect(validateForeignOffer(s, asia, 250000).length).toBe(1);
    expect(validateForeignOffer(s, asia, 260000, { renewalFrom: 150000 }).length).toBe(1);
    expect(validateForeignOffer(s, asia, 250000, { renewalFrom: 150000 })).toEqual([]);
  });

  it('외국인 시장: 후보 풀 생성, 슬롯이 찬 구단의 일반 외국인 제안은 거부, 스카우팅으로 오차 감소', () => {
    const s = clone(OFF);
    const m = s.market;
    expect(m.foreignPool.length).toBeGreaterThanOrEqual(20);
    const cand = m.foreignPool.map(id => s.players[id]).find(p => !p.asia && !p.kboExperience);
    for (const k of ['nationality', 'age', 'pos', 'bats', 'throws', 'lastLeague', 'askUsd', 'wantYears', 'adaptability', 'injuryProne', 'personality']) expect(cand[k]).toBeDefined();
    // 사용자 구단 외국인 3명(재계약 협상 중 포함) → 일반 외국인 추가 불가
    // (v0.6: 시즌 결과에 따라 사용자 구단 외국인이 은퇴할 수 있어, 일반 외국인 슬롯이 찬 구단을 사용자 구단으로 지정해 확인)
    if (foreignSlots(s, s.userTeamId).openRegular > 0) s.userTeamId = s.teams.find(t => foreignSlots(s, t.id).openRegular === 0).id;
    const r = submitOffer(s, cand.id, { years: 1, usd: cand.askUsd });
    expect(r.status).toBe('invalid');
    const before = scoutedOvr(s, cand, s.userTeamId);
    scoutPlayer(s, cand.id); scoutPlayer(s, cand.id); scoutPlayer(s, cand.id);
    const after = scoutedOvr(s, cand, s.userTeamId);
    expect(before.level).toBe(0);
    expect(after.level).toBe(3);
    expect(after.est).toBe(cand.ovr);
    expect(() => scoutPlayer(s, cand.id)).toThrow();
  });

  it('종료 · 재계약 · 방출: 만료된 외국인은 재계약(새 계약)하거나 시장으로 나간다', () => {
    const s = OFF;
    const year = s.year;
    const foreignC = Object.values(s.contracts).filter(c => c.type === 'foreign' && c.endYear === year);
    expect(foreignC.length).toBeGreaterThan(5);
    let renewed = 0, released = 0, pendingUser = 0, other = 0;
    for (const c of foreignC) {
      expect(c.status).not.toBe('active');
      const p = s.players[c.playerId];
      const now = contractOf(s, p);
      if (now && now.status === 'active' && now.startYear === year + 1) { renewed++; expect(now.type).toBe('foreign'); expect(now.origin).toBe('renewal'); }
      else if (c.status === 'retired' || c.history.some(h => h.note === '외국인 교체(장기 부상)')) other++; // 은퇴·시즌 중 교체 방출 (v0.4: 시나리오에 따라 발생)
      else if (c.teamId === s.userTeamId) pendingUser++;
      else { released++; expect(p.teamId).toBe(null); expect(s.market.foreignPool).toContain(p.id); }
    }
    expect(renewed).toBeGreaterThan(0);
    expect(renewed + released + pendingUser + other).toBe(foreignC.length);
    // 사용자 구단 외국인은 재계약 협상 대상
    for (const id of s.market.renewals) if (s.players[id].foreign) expect(s.market.negotiations[id].kind).toBe('foreignRenew');
  });

  it('시즌 중 영입: 아시아쿼터 즉시 계약, 연간 교체 횟수 제한, 첫 시즌 적응 패널티', () => {
    const s = clone(OFF);
    finishOffseason(s);
    startNextSeason(s);
    const me = s.userTeamId;
    const sl = foreignSlots(s, me);
    expect(sl.openAsia).toBeGreaterThanOrEqual(0);
    // 아시아 슬롯을 비운 상태에서 후보 2명을 시장에 추가
    for (const id of team(s, me).roster.filter(id => s.players[id].asia)) releasePlayerNow(s, me, id, '테스트');
    const pool = s.market.foreignPool.map(id => s.players[id]).filter(p => p.asia && !p.teamId && s.market.status[p.id]?.open);
    expect(pool.length).toBeGreaterThanOrEqual(2);
    const r1 = submitOffer(s, pool[0].id, { years: 1, usd: 200000 });
    expect(r1.status).toBe('signed');
    const p = pool[0];
    expect(p.teamId).toBe(me);
    expect(contractOf(s, p).type).toBe('foreign');
    expect(p.adapt.year).toBe(s.year);
    releasePlayerNow(s, me, p.id, '테스트');
    const r2 = submitOffer(s, pool[1].id, { years: 1, usd: 200000 });
    expect(r2.status).toBe('invalid');
    expect(r2.errors.join()).toMatch(/교체 가능 횟수/);
  });
});

// ---------------------------------------------------------------- 방출 · 웨이버
describe('방출 · 웨이버', () => {
  it('방출 비용: 아무도 클레임하지 않으면 원소속 구단이 잔여 보장액을 지급하고 선수는 자유계약 선수가 된다', () => {
    const s = createNewGame({ seed: 41 });
    const p = roster(s, 'TWI').filter(x => !x.foreign).sort((a, b) => a.ovr - b.ovr)[0];
    createContract(s, { playerId: p.id, teamId: 'TWI', years: 3, aav: 30000 }); // 고액 장기 계약 → 클레임 대상 아님
    for (let i = 0; i < 30; i++) simDay(s);
    const pv = releasePreview(s, p);
    expect(pv.claimLikely).toBe(false);
    const releaseBefore = financeSummary(s, 'TWI').spent.release;
    waivePlayer(s, 'TWI', p.id);
    expect(team(s, 'TWI').roster).not.toContain(p.id);
    for (let i = 0; i < 7; i++) processWaivers(s);
    expect(p.teamId).toBe(null);
    expect(contractOf(s, p).status).toBe('released');
    const paid = financeSummary(s, 'TWI').spent.release - releaseBefore;
    expect(paid).toBeGreaterThan(30000 + 30000);  // 올해 남은 연봉 + 이후 2년
    expect(Math.abs(paid - pv.remaining)).toBeLessThan(200);
    expect(s.market.freeAgents).toContain(p.id);
  });

  it('웨이버 클레임: 클레임 구단이 계약을 승계하고 원소속 구단은 비용을 내지 않는다', () => {
    const s = createNewGame({ seed: 42, userTeamId: 'HER' });
    const p = roster(s, 'TWI').filter(x => !x.foreign).sort((a, b) => b.ovr - a.ovr)[6];
    const c = contractOf(s, p);
    const before = financeSummary(s, 'TWI').spent.release;
    waivePlayer(s, 'TWI', p.id);
    claimWaiver(s, 'HER', p.id);
    for (let i = 0; i < 7; i++) processWaivers(s);
    expect(p.teamId).not.toBe('TWI');
    expect(p.teamId).toBeTruthy();
    expect(contractOf(s, p).id).toBe(c.id);
    expect(contractOf(s, p).teamId).toBe(p.teamId);
    expect(financeSummary(s, 'TWI').spent.release).toBe(before);
    expect(() => claimWaiver(s, 'HER', 'none')).toThrow();
  });
});

// ---------------------------------------------------------------- 재정
describe('재정', () => {
  it('총 연봉·보장액: 활성 계약 합계와 일치하고 옵션은 보장액에 포함되지 않는다', () => {
    const s = createNewGame({ seed: 51 });
    for (const t of s.teams) {
      const sum = activeContracts(s, t.id).reduce((a, c) => a + (c.salaryByYear[s.year] || 0), 0);
      expect(totalPayroll(s, t.id, s.year)).toBe(Math.round(sum / 100) * 100);
      const f = financeSummary(s, t.id);
      expect(f.payroll).toBe(f.domestic + f.foreign);
    }
    const p = roster(s, 'BEA')[0];
    const c = createContract(s, { playerId: p.id, teamId: 'BEA', years: 2, aav: 10000, options: [{ metric: 'pa', threshold: 300, amount: 5000 }] });
    expect(c.guaranteed).toBe(20000);
  });

  it('연봉 지급: 정규시즌 하루마다 연봉이 나누어 지급된다', () => {
    const s = createNewGame({ seed: 52 });
    const total = totalPayroll(s, 'LIO', s.year);
    for (let i = 0; i < 12; i++) simDay(s);
    const f = financeSummary(s, 'LIO');
    expect(f.spent.salary + f.spent.foreign).toBeCloseTo(total * 12 / s.schedule.length, -2);
  });

  it('예산 초과: 사용 가능 예산이 음수면 FA 제안과 AI의 연봉 유입 트레이드가 막힌다', () => {
    const s = clone(OFF);
    const me = s.userTeamId;
    charge(s, me, 'release', financeSummary(s, me).budget * 2, '테스트용 대규모 지출');
    expect(financeSummary(s, me).available).toBeLessThan(0);
    const id = s.market.fa[0];
    const r = submitOffer(s, id, { years: 1, aav: s.market.status[id].ask.aav });
    expect(r.status).toBe('invalid');
    expect(r.errors.join()).toMatch(/예산/);
    const ai = s.teams.find(t => t.id !== me);
    charge(s, ai.id, 'release', financeSummary(s, ai.id).budget * 2, '테스트');
    const big = Object.values(s.players).filter(p => p.teamId === me && !p.foreign).sort((a, b) => (contractOf(s, b)?.salaryByYear[s.year + 1] || 0) - (contractOf(s, a)?.salaryByYear[s.year + 1] || 0))[0];
    const cheap = roster(s, ai.id).filter(p => !p.foreign).sort((a, b) => a.ovr - b.ovr)[0];
    const ev = evaluateTrade(s, ai.id, [big.id], [cheap.id]);
    expect(ev.result).toBe('reject');
    expect(ev.reasons.join()).toMatch(/예산/);
  });

  it('샐러리캡: 외국인·신인 제외 상위 40명, 초과 시 50% → 연속 초과 시 100% 제재금', () => {
    const s = createNewGame({ seed: 53 });
    expect(capFor(s.rules, 2027)).toBe(DEFAULT_RULES.salaryCap.byYear[2027]);
    expect(capFor(s.rules, 2029)).toBe(Math.round(DEFAULT_RULES.salaryCap.byYear[2028] * 1.05));
    const t = team(s, 'TIG');
    const fBefore = capPayroll(s, 'TIG', s.year);
    const f = t.roster.map(id => s.players[id]).find(p => p.foreign);
    createContract(s, { playerId: f.id, teamId: 'TIG', type: 'foreign', years: 1, aav: 500000 });
    expect(capPayroll(s, 'TIG', s.year)).toBe(fBefore); // 외국인은 제외
    const dom = t.roster.map(id => s.players[id]).filter(p => !p.foreign && p.rookieYear !== s.year).slice(0, 10);
    for (const p of dom) createContract(s, { playerId: p.id, teamId: 'TIG', years: 2, aav: 170000 });
    const used = capPayroll(s, 'TIG', s.year);
    const over = used - capFor(s.rules, s.year);
    expect(over).toBeGreaterThan(0);
    s.postseason = { seeds: [] };
    settleSeasonContracts(s);
    expect(t.finance.capHistory.at(-1).penalty).toBe(Math.round(over * 0.5 / 100) * 100);
    s.year += 1;
    settleSeasonContracts(s);
    const h = t.finance.capHistory.at(-1);
    expect(h.streak).toBe(2);
    expect(h.penalty).toBe(Math.round(h.over * 1.0 / 100) * 100);
  });

  it('옵션·인센티브: 조건 달성 시에만 지급된다', () => {
    const s = createNewGame({ seed: 54 });
    const [a, b] = roster(s, 'LAN').filter(p => !p.isPitcher && !p.foreign);
    createContract(s, { playerId: a.id, teamId: 'LAN', years: 1, aav: 10000, options: [{ metric: 'pa', threshold: 100, amount: 2000 }], incentives: [{ metric: 'postseason', amount: 1000 }] });
    createContract(s, { playerId: b.id, teamId: 'LAN', years: 1, aav: 10000, options: [{ metric: 'pa', threshold: 100, amount: 2000 }] });
    s.seasonStats[a.id] = { teamId: 'LAN', bat: { pa: 150, g: 40 }, pit: { outs: 0, g: 0 } };
    s.seasonStats[b.id] = { teamId: 'LAN', bat: { pa: 50, g: 20 }, pit: { outs: 0, g: 0 } };
    settleSeasonContracts(s, { postseasonTeams: ['LAN'] });
    expect(contractOf(s, a).optionsPaid[s.year]).toBe(3000);
    expect(contractOf(s, b).optionsPaid[s.year]).toBeUndefined();
  });
});

// ---------------------------------------------------------------- AI 운영 · 세이브
describe('AI 구단 운영 · 데이터 안정성', () => {
  it('AI 구단: 오프시즌에 같은 규칙으로 FA·외국인·재계약을 처리하고 한도를 지킨다', () => {
    const s = clone(OFF);
    finishOffseason(s);
    const y = s.year;
    const tx = s.transactions.filter(x => x.year === y);
    const types = new Set(tx.map(x => x.type));
    for (const k of ['fa-declare', 'renew', 'fa-sign', 'foreign-sign']) expect(types.has(k)).toBe(true);
    for (const t of s.teams) {
      const sl = foreignSlots(s, t.id);
      expect(sl.regular).toBeLessThanOrEqual(3);
      expect(sl.asia).toBeLessThanOrEqual(1);
    }
    startNextSeason(s);
    for (const t of s.teams) for (const id of t.roster) {
      const c = contractOf(s, s.players[id]);
      expect(c?.status).toBe('active');
      expect(c.teamId).toBe(t.id);
      expect(c.salaryByYear[s.year]).toBeGreaterThan(0);
    }
  });

  it('결정성: 같은 시드는 같은 오프시즌 결과를 만든다', () => {
    const a = clone(OFF), b = clone(OFF);
    finishOffseason(a); finishOffseason(b);
    expect(a.transactions.map(x => x.type + x.pids.join())).toEqual(b.transactions.map(x => x.type + x.pids.join()));
  });

  it('커리어 기록: 오프시즌·이적 후에도 이전 시즌 기록은 원래 구단으로 남는다', () => {
    const s = clone(OFF);
    finishOffseason(s);
    const moved = s.transactions.find(x => x.type === 'fa-sign' && x.otherTeamId && x.year === s.year);
    const p = s.players[moved.pids[0]];
    const last = p.career.find(r => r.year === s.year);
    expect(last.teamId).toBe(moved.otherTeamId);
    expect(p.teamId).toBe(moved.teamId);
    expect(p.teamHistory.some(h => h.how === 'FA 계약')).toBe(true);
  });

  it('세이브 v3 → v4 마이그레이션: 계약·재정·규정·시장 생성 후 정상 진행', () => {
    const s = createNewGame({ seed: 61 });
    for (let i = 0; i < 5; i++) simDay(s);
    const old = clone(s);
    old.version = 3;
    for (const k of ['contracts', 'rules', 'market', 'seq', 'transactions', 'tradeHistory', 'stints', 'offseason', 'foRngState']) delete old[k];
    for (const t of old.teams) delete t.finance;
    for (const p of Object.values(old.players)) for (const k of ['contractId', 'contractHistory', 'prefs', 'faService', 'education', 'satisfaction', 'teamHistory', 'regDays']) delete p[k];
    const m = migrate(old);
    expect(m.version).toBe(SAVE_VERSION); // v0.4: v3 → v4 → v5 연속 변환
    expect(m.rules.salaryCap.topN).toBe(40);
    for (const t of m.teams) { expect(t.finance).toBeTruthy(); for (const id of t.roster) expect(contractOf(m, m.players[id])).toBeTruthy(); }
    expect(team(m, 'GIA').strategy).toBe('frugal');
    for (let i = 0; i < 3; i++) simDay(m);
    expect(m.dayIndex).toBe(8);
  });

  it('여러 시즌 진행: 계약·연봉 총액이 폭주하지 않는다 (3시즌)', () => {
    const s = createNewGame({ seed: 71 });
    for (let y = 0; y < 3; y++) { playSeason(s); startNextSeason(s); }
    const ratios = s.teams.map(t => capPayroll(s, t.id, s.year) / capFor(s.rules, s.year));
    const avg = ratios.reduce((a, b) => a + b, 0) / ratios.length;
    expect(avg).toBeGreaterThan(0.3);
    expect(avg).toBeLessThan(1.0);
    for (const t of s.teams) { expect(t.roster.length).toBeGreaterThanOrEqual(50); expect(t.roster.length).toBeLessThanOrEqual(DEFAULT_RULES.rosterMax.value); }
    expect(Object.keys(s.players).length).toBeLessThan(53 * 10 * 3);
  }, 30000);
});
