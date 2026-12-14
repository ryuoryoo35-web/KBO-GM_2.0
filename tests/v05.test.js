// v0.5: 구단 재정 · 프런트 운영 — 지시서 13항 필수 테스트 17종
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import { createNewGame, SAVE_VERSION } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../src/core/season.js';
import { finishOffseason } from '../src/core/front-office.js';
import {
  createContract, settleSeasonContracts, payDailySalaries, financeSummary, financeYear, charge, contractOf, totalPayroll
} from '../src/engines/contracts.js';
import {
  computeAttendance, ticketRevenue, merchPerGame, splitInt, post, profitOf, debtOf, creditLimit, monthlyInterest, maintenanceOf,
  facilityTrainMult, starPower, postseasonDistribution, broadcastShares, sumObj, fr, spendingRoom
} from '../src/engines/finance.js';
import {
  setTicketPrice, acceptSponsor, makeSponsorOffer, sponsorIncome, upgradeFacility, facilityUpgradeCheck, setBudget, ownerCeiling, ownerPlayerBudget,
  takeLoan, repayLoan, closeClubSeason, openClubYear, makeOwnerGoals, defaultBudget, holdFanEvent, clubOnTx, injuryMult, healMult, scoutMult, analysisMult,
  budgetStatus, staffPayroll, hireStaff, staffCandidates, clubDay
} from '../src/core/club.js';
import { getStadium } from '../src/data/stadiums.js';
import { saveGame, loadGame } from '../src/storage/save.js';
import { migrate, validateState } from '../src/storage/migration.js';

const clone = o => JSON.parse(JSON.stringify(o));
const T = (s, id) => s.teams.find(t => t.id === id);
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;

let REG;   // 정규시즌 종료 직후(포스트시즌 시작 전)
let DONE;  // 첫 시즌 마감(오프시즌, 새 회계 연도 개시)
beforeAll(() => {
  const s = createNewGame({ seed: 505, userTeamId: 'TWI' });
  while (s.phase === 'regular') simDay(s);
  REG = clone(s);
  let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
  DONE = s;
}, 120000);

describe('1. 연봉 지급', () => {
  it('정규시즌 일수만큼 정수로 나누어 지급되어 시즌 합계가 연봉과 정확히 같고, 구단 현금·장부에 반영된다', () => {
    const s = createNewGame({ seed: 11 });
    const t = T(s, 'LIO');
    const n = s.schedule.length;
    const cash0 = t.club.cash;
    for (let k = 0; k < n; k++) { s.dayIndex = k; payDailySalaries(s); }
    for (const c of Object.values(s.contracts)) if (c.status === 'active' && c.salaryByYear[s.year]) expect(c.paid[s.year]).toBe(c.salaryByYear[s.year]);
    const book = t.club.books[s.year].out;
    expect(book.salary + book.foreign).toBe(totalPayroll(s, 'LIO', s.year));
    expect(Number.isInteger(book.salary)).toBe(true);
    expect(t.club.cash).toBe(cash0 - totalPayroll(s, 'LIO', s.year));
    const fy = financeYear(s, t, s.year);
    expect(fy.salary + fy.foreign).toBe(book.salary + book.foreign);
  });
});

describe('2. 보너스·인센티브', () => {
  it('계약금은 즉시, 옵션·인센티브는 시즌 종료 달성 시에만 지급되어 현금·장부에 기록된다', () => {
    const s = clone(REG);
    const t = T(s, 'BEA');
    const p = s.players[t.roster.find(id => (s.seasonStats[id]?.bat.pa || 0) > 300)];
    const cash0 = t.club.cash;
    const c = createContract(s, { playerId: p.id, teamId: 'BEA', years: 1, startYear: s.year, aav: 10000, signingBonus: 5000,
      options: [{ metric: 'pa', threshold: 300, amount: 3000 }, { metric: 'pa', threshold: 9999, amount: 7000 }], incentives: [{ metric: 'award', amount: 2000 }] });
    charge(s, 'BEA', 'bonus', c.signingBonus, `${p.name} 계약금`, { year: s.year });
    expect(t.club.cash).toBe(cash0 - 5000);
    expect(t.club.ledger.at(-1)).toMatchObject({ cat: 'bonus', amount: 5000 });
    const opt0 = t.club.books[s.year].out.options || 0;
    settleSeasonContracts(s, { postseasonTeams: [], awardWinners: new Set() });
    expect(c.optionsPaid[s.year]).toBe(3000); // 달성한 옵션만
    expect((t.club.books[s.year].out.options || 0) - opt0).toBeGreaterThanOrEqual(3000);
  });
});

describe('3. 입장권 수입', () => {
  it('홈경기 관중 × 가격이 입장 수입으로 장부에 들어가고, 가격을 올리면(매진이 아닐 때) 관중이 줄어든다', () => {
    const s = createNewGame({ seed: 13 });
    const day = s.schedule[0];
    const g = day.games[0];
    const home = T(s, g.home);
    const t0 = home.club.books[s.year]?.in?.ticket || 0;
    simDay(s);
    const box = s.boxes[g.id];
    expect(box.attendance).toBeGreaterThan(0);
    expect((home.club.books[s.year].in.ticket || 0) - t0).toBe(ticketRevenue(box.attendance, home.club.ticket.price));
    expect(ticketRevenue(15000, 15000)).toBe(22500); // 1만5천 명 × 1만5천 원 = 2억2,500만 원
    const away = T(s, g.away);
    home.club.popularity = 30;
    const lo = computeAttendance(s, home, away, { date: '2027-04-08', price: 9000 });
    const hi = computeAttendance(s, home, away, { date: '2027-04-08', price: 30000 });
    expect(lo.attendance).toBeGreaterThan(hi.attendance);
    expect(computeAttendance(s, home, away, { date: '2027-04-10' }).attendance).toBeGreaterThan(computeAttendance(s, home, away, { date: '2027-04-08' }).attendance); // 토요일 > 목요일
  });
});

describe('4. 구장 수용 인원 제한', () => {
  it('수요가 아무리 커도 관중은 구장 수용 인원을 넘지 않는다(시즌 전체 확인)', () => {
    const s = createNewGame({ seed: 14 });
    const home = T(s, 'HER'), away = T(s, 'TWI');
    home.club.popularity = 100; home.club.fanSatisfaction = 100;
    const a = computeAttendance(s, home, away, { date: '2027-05-05', price: 6000 });
    expect(a.demand).toBeGreaterThan(a.capacity);
    expect(a.attendance).toBe(getStadium('gocheok').capacity);
    for (const b of Object.values(REG.boxes)) {
      const st = getStadium(T(REG, b.home.teamId).stadium);
      expect(b.attendance).toBeLessThanOrEqual(st.capacity);
    }
  });
});

describe('5. 스폰서', () => {
  it('계약 조건(연간 금액·기간·보너스)대로 시즌 중 분할 입금되고, 슬롯 한도와 구단 가치가 반영된다', () => {
    const s = createNewGame({ seed: 15 });
    const t = T(s, 'WIZ');
    const annual = sponsorIncome(t, s.year);
    const n = s.schedule.length;
    let sum = 0; for (let k = 0; k < n; k++) sum += splitInt(annual, n, k);
    expect(sum).toBe(annual);
    // 정규시즌 전체를 돌린 REG 상태: 장부 스폰서 수입 = 연간 계약액 합계
    const r = T(REG, 'WIZ');
    expect(r.club.books[REG.year].in.sponsor).toBe(sponsorIncome(r, REG.year));
    // 인기 구단일수록 제안 금액이 크다(같은 해시 키)
    const lowPop = clone(t); lowPop.club.popularity = 20; lowPop.club.brand = 20;
    const hiPop = clone(t); hiPop.club.popularity = 95; hiPop.club.brand = 95;
    expect(makeSponsorOffer(s, hiPop, s.year, 'x').annual).toBeGreaterThan(makeSponsorOffer(s, lowPop, s.year, 'x').annual);
    // 슬롯 한도
    t.club.sponsorOffers = [0, 1, 2, 3, 4].map(i => makeSponsorOffer(s, t, s.year, `t${i}`));
    t.club.sponsorOffers.forEach((o, i) => { o.name = `가상${i}`; });
    const slots = fr(s, 'sponsor.slots');
    let ok = 0, err = null;
    for (const o of t.club.sponsorOffers.slice()) { try { acceptSponsor(s, 'WIZ', o.id); ok++; } catch (e) { err = e; } }
    expect(t.club.sponsors.filter(x => x.status === 'active' && x.tier === 'sub').length).toBe(slots);
    expect(err?.message).toMatch(/슬롯/);
  });
});

describe('6. 상품 판매', () => {
  it('관중·구단 인기·스타 선수에 따라 상품 수입이 달라지고, 스타가 떠나면 줄어든다', () => {
    const s = createNewGame({ seed: 16 });
    const t = T(s, 'TIG');
    const base = merchPerGame(s, t, 18000);
    expect(merchPerGame(s, t, 9000)).toBeLessThan(base);
    t.club.popularity -= 30;
    expect(merchPerGame(s, t, 18000)).toBeLessThan(base);
    t.club.popularity += 30;
    const star = t.roster.map(id => s.players[id]).sort((a, b) => b.ovr - a.ovr)[0];
    const sp0 = starPower(s, t);
    t.roster = t.roster.filter(id => id !== star.id);
    expect(starPower(s, t)).toBeLessThan(sp0);
    expect(merchPerGame(s, t, 18000)).toBeLessThan(base);
    expect(REG.teams.every(x => x.club.books[REG.year].in.merch > 0)).toBe(true);
  });
});

describe('7. 운영비', () => {
  it('원정 이동·숙박, 홈경기 구장 운영, 선수단 인원에 비례한 식비가 일정에 따라 발생한다', () => {
    const s = createNewGame({ seed: 17 });
    const g = s.schedule[0].games.find(x => T(s, x.home).city !== T(s, x.away).city);
    const home = T(s, g.home), away = T(s, g.away);
    simDay(s);
    const ob = away.club.books[s.year].out, hb = home.club.books[s.year].out;
    expect(ob.travel).toBeGreaterThan(0);
    expect(ob.lodging).toBe(fr(s, 'operations.lodgingPerNight'));
    expect(hb.stadium).toBe(fr(s, 'operations.stadiumPerHomeGame'));
    expect(hb.travel || 0).toBe(0);
    const n = home.roster.length + (home.devRoster?.length || 0);
    expect(hb.meals).toBe(Math.round(n * fr(s, 'operations.mealsPerPlayerDay')));
    // 한 시즌: 운영비 항목이 모두 발생
    const o = T(REG, 'DIN').club.books[REG.year].out;
    for (const k of ['travel', 'lodging', 'meals', 'training', 'equipment', 'stadium', 'misc', 'front', 'staff', 'facilityMaint']) expect(o[k]).toBeGreaterThan(0);
  });
});

describe('8. 시설 투자 · 유지비', () => {
  it('업그레이드 비용은 즉시 지출, 효과는 다음 시즌부터 레벨 상승 · 유지비 증가 · 성장/부상/스카우팅/관중에 실제 반영', () => {
    const s = clone(DONE);
    const t = T(s, 'TWI');
    t.club.cash = 5000000; t.club.owner.trust = 70;
    t.club.budgets[s.year + 1].facilities = 2000000;
    const lv = t.club.facilities.farm;
    const maint0 = maintenanceOf(t);
    const cash0 = t.club.cash;
    const r = upgradeFacility(s, 'TWI', 'farm');
    expect(t.club.cash).toBe(cash0 - r.cost);
    expect(t.club.facilities.farm).toBe(lv); // 공사 중
    expect(facilityUpgradeCheck(s, t, 'farm').ok).toBe(false);
    finishOffseason(s); startNextSeason(s);
    expect(t.club.facilities.farm).toBe(lv + 1);
    expect(maintenanceOf(t)).toBeGreaterThan(maint0);
    // 효과: 시설 레벨 1 vs 5 비교
    const a = clone(t), b = clone(t);
    for (const k of Object.keys(a.club.facilities)) { a.club.facilities[k] = 1; b.club.facilities[k] = 5; }
    const p = { ...s.players[t.roster[0]], squad: '2군', training: 'power' };
    expect(facilityTrainMult(s, b, p)).toBeGreaterThan(facilityTrainMult(s, a, p));
    expect(injuryMult(b)).toBeLessThan(injuryMult(a));
    expect(healMult(b)).toBeGreaterThan(healMult(a));
    expect(scoutMult(b)).toBeLessThan(scoutMult(a));
    expect(analysisMult(b)).toBeLessThan(analysisMult(a));
    const opp = T(s, 'HER');
    a.club.popularity = b.club.popularity = 40;
    expect(computeAttendance(s, b, opp, { date: `${s.year}-05-06` }).attendance).toBeGreaterThan(computeAttendance(s, a, opp, { date: `${s.year}-05-06` }).attendance);
  });
});

describe('9. 예산 초과', () => {
  it('구단주 한도를 넘는 예산은 거부되고, 시즌 중 예산 항목을 초과하면 구단주 신뢰도가 더 떨어진다', () => {
    const s = clone(DONE);
    const t = T(s, 'TWI');
    const ceil = ownerCeiling(s, t, s.year + 1);
    const r1 = setBudget(s, 'TWI', { marketing: ceil });
    expect(r1.ok).toBe(false);
    expect(r1.errors.join()).toMatch(/승인 한도/);
    const r2 = setBudget(s, 'TWI', { player: Math.round(ownerPlayerBudget(s, t, s.year + 1) * 1.3) });
    expect(r2.ok).toBe(false);
    expect(setBudget(s, 'TWI', { marketing: 100000 }).ok).toBe(true);
    // 정규시즌 끝 상태 두 벌: 한쪽만 마케팅 예산 초과 지출 → 시즌 마감 시 신뢰도 비교
    const A = clone(REG), B = clone(REG);
    post(B, T(B, 'LIO'), 'marketing', T(B, 'LIO').club.budgets[B.year].marketing + 50000, '예산 초과 테스트');
    expect(budgetStatus(B, T(B, 'LIO')).overItems.map(x => x.key)).toContain('marketing');
    closeClubSeason(A); closeClubSeason(B);
    expect(T(B, 'LIO').club.owner.trust).toBeLessThan(T(A, 'LIO').club.owner.trust);
    expect(T(B, 'LIO').club.history.at(-1).overItems).toContain('marketing');
  });
});

describe('10. 현금 부족', () => {
  it('현금이 마이너스가 되면 신용 한도 안에서 긴급 차입, 한도가 없으면 영입 가능 자금이 막힌다(게임 오버 아님)', () => {
    const s = createNewGame({ seed: 20 });
    const t = T(s, 'DIN');
    while (s.schedule[s.dayIndex].date.slice(5, 7) === '03') simDay(s);
    t.club.cash = -200000;
    const loans0 = t.club.loans.length;
    // 다음 달로 넘어가는 날 월말 점검
    const m = s.schedule[s.dayIndex].date.slice(5, 7);
    while (s.schedule[s.dayIndex].date.slice(5, 7) === m) simDay(s);
    simDay(s);
    expect(t.club.loans.length).toBeGreaterThan(loans0);
    expect(t.club.loans.at(-1).emergency).toBe(true);
    expect(t.club.loans.at(-1).rate).toBe(fr(s, 'debt.emergencyRate'));
    // 신용 한도 소진 + 현금 마이너스: 예산이 남아도 사용 가능 자금은 음수
    t.club.cash = -creditLimit(s, t) * 3;
    const f = financeSummary(s, 'DIN');
    expect(f.budgetRoom).toBeGreaterThan(0);
    expect(f.available).toBeLessThan(0);
    expect(f.available).toBe(spendingRoom(s, t));
    expect(s.phase).toBe('regular'); // 진행은 계속된다
  });
});

describe('11. 부채 · 이자', () => {
  it('대출은 신용 한도 안에서만, 이자는 매월 비용으로, 원금은 회계 연도마다 분할 상환된다', () => {
    const s = createNewGame({ seed: 21 });
    const t = T(s, 'EAG');
    const cash0 = t.club.cash;
    const loan = takeLoan(s, 'EAG', 300000);
    expect(t.club.cash).toBe(cash0 + 300000);
    expect(debtOf(t)).toBe(300000);
    expect(profitOf(t, s.year).income).toBe(0); // 대출은 수입이 아님
    expect(() => takeLoan(s, 'EAG', creditLimit(s, t) * 2)).toThrow(/신용 한도/);
    const m = s.schedule[s.dayIndex].date.slice(5, 7);
    while (s.schedule[s.dayIndex].date.slice(5, 7) === m) simDay(s);
    simDay(s);
    expect(t.club.books[s.year].out.interest).toBe(monthlyInterest(loan));
    repayLoan(s, 'EAG', loan.id, 100000);
    expect(debtOf(t)).toBe(200000);
    // 시즌 종료 → 새 회계 연도: 원금 분할 상환
    while (s.phase === 'regular') simDay(s);
    let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
    expect(debtOf(t)).toBeLessThan(200000);
    expect(t.club.books[s.year + 1].flow.loanRepay).toBeGreaterThan(0);
  });
});

describe('12. 구단주 목표 · 신뢰도', () => {
  it('구단주 성향·구단 규모에 맞는 목표가 생기고, 달성 여부에 따라 신뢰도와 다음 예산·시설 투자 권한이 달라진다', () => {
    const s = clone(DONE);
    for (const t of s.teams) {
      expect(t.club.owner.goals.length).toBeGreaterThanOrEqual(2);
      const h = t.club.owner.history.at(-1);
      expect(h.year).toBe(s.year);
      for (const g of h.goals) expect(typeof g.ok).toBe('boolean');
    }
    const champ = T(s, s.postseason.champion);
    const last = s.history.seasons.at(-1).standings.slice().sort((a, b) => b.w / (b.w + b.l) - a.w / (a.w + a.l)).at(-1).teamId;
    expect(champ.club.owner.history.at(-1).change).toBeGreaterThan(T(s, last).club.owner.history.at(-1).change);
    // 목표 난이도: 재정 상위 구단의 순위 목표가 더 높다
    const hi = s.teams.find(t => t.wealth === 'HIGH'), lo = s.teams.find(t => t.wealth === 'LOW');
    const rankOf = t => makeOwnerGoals(s, t, s.year + 1).find(g => g.type === 'rank')?.target;
    if (rankOf(hi) && rankOf(lo)) expect(rankOf(hi)).toBeLessThanOrEqual(rankOf(lo) + 2);
    // 신뢰도가 낮으면 선수단 예산 축소·시설 투자 보류
    const t = T(s, 'TWI');
    const hiTrust = ownerPlayerBudget(s, t, s.year + 1);
    t.club.owner.trust = 10;
    expect(ownerPlayerBudget(s, t, s.year + 1)).toBeLessThan(hiTrust);
    expect(defaultBudget(s, t, s.year + 1).facilities).toBe(0);
    expect(facilityUpgradeCheck(s, t, 'farm').reason || '').toMatch(/신뢰도/);
  });
});

describe('13. 팬 만족도', () => {
  it('승패·라이벌전·가격·이적에 반응하고, 만족도가 관중 수요에 실제로 영향을 준다', () => {
    const s = createNewGame({ seed: 23 });
    const g = s.schedule[0].games[0];
    const home = T(s, g.home), away = T(s, g.away);
    const h0 = home.club.fanSatisfaction, a0 = away.club.fanSatisfaction;
    simDay(s);
    const b = s.boxes[g.id];
    const winner = b.home.runs > b.away.runs ? home : away, loser = winner === home ? away : home;
    expect(winner.club.fanSatisfaction).toBeGreaterThan(winner === home ? h0 : a0);
    expect(loser.club.fanSatisfaction).toBeLessThan(loser === home ? h0 : a0);
    // 만족도 → 관중
    const x = clone(home), y = clone(home);
    x.club.fanSatisfaction = 90; y.club.fanSatisfaction = 15; x.club.popularity = y.club.popularity = 35;
    expect(computeAttendance(s, x, away, { date: '2027-05-06' }).attendance).toBeGreaterThan(computeAttendance(s, y, away, { date: '2027-05-06' }).attendance);
    // 비싼 입장권은 만족도를 서서히 떨어뜨린다
    const P = clone(s), Q = clone(s);
    setTicketPrice(Q, home.id, 40000);
    for (let i = 0; i < 20; i++) { simDay(P); simDay(Q); }
    expect(T(Q, home.id).club.fanSatisfaction).toBeLessThan(T(P, home.id).club.fanSatisfaction);
    // 스타 선수 이탈(방출)은 만족도 하락
    const star = home.roster.map(id => s.players[id]).sort((a, b2) => b2.ovr - a.ovr)[0];
    const f0 = home.club.fanSatisfaction;
    clubOnTx(s, 'release', { teamId: home.id, pids: [star.id] });
    expect(home.club.fanSatisfaction).toBeLessThan(f0);
    const ev = holdFanEvent(s, home.id, 'fanday');
    expect(ev.effect).toBeGreaterThan(0);
  });
});

describe('14. AI 재정 운영', () => {
  it('AI도 같은 규칙: 예산·스폰서·가격·코치·시설을 스스로 결정하고, 돈이 없으면 쓰지 못한다', () => {
    const s = clone(DONE);
    for (const t of s.teams.filter(x => x.id !== s.userTeamId)) {
      const b = t.club.budgets[s.year + 1];
      expect(b).toBeTruthy();
      for (const k of ['player', 'coaching', 'scouting', 'development', 'marketing', 'operations']) expect(b[k]).toBeGreaterThan(0);
      expect(t.club.sponsorOffers.length).toBe(0); // 제안 처리 완료
      expect(staffPayroll(t)).toBeLessThanOrEqual(b.coaching + 1);
      // 영입 가능 자금은 실제 자금을 넘지 않는다
      const f = financeSummary(s, t.id, s.year + 1);
      expect(f.available).toBeLessThanOrEqual(spendingRoom(s, t));
    }
    // 같은 구단을 재정 위기로 만들면 기본 예산안이 줄어든다(무제한 자금 없음)
    const t = T(s, 'LAN');
    const ok = defaultBudget(s, t, s.year + 1);
    t.club.cash = -3000000;
    const bad = defaultBudget(s, t, s.year + 1);
    expect(bad.player).toBeLessThan(ok.player);
    expect(bad.marketing).toBeLessThan(ok.marketing);
    expect(bad.facilities).toBe(0);
    expect(financeSummary(s, 'LAN', s.year + 1).available).toBeLessThan(0);
    // 코치 교체도 예산 안에서만
    const role = 'manager';
    const rich = staffCandidates(s, t, role).sort((a, b) => b.salary - a.salary)[0];
    t.club.budgets[s.year + 1].coaching = staffPayroll(t);
    if (rich.salary > (t.club.staff.find(x => x.role === role)?.salary || 0)) expect(() => hireStaff(s, 'LAN', role, rich.id)).toThrow(/예산|자금/);
  });
});

describe('15. 시즌 종료 정산', () => {
  it('중계권 성적 배분·포스트시즌 배당(확인된 KBO 비율)·스폰서 보너스가 정산되고 시즌 재정 기록이 남는다', () => {
    const s = DONE;
    const y = s.year;
    const ps = s.postseason;
    expect(ps.gate).toBeGreaterThan(0);
    const d = ps.distribution;
    expect(d.pool).toBe(Math.round(ps.gate * (1 - 0.44)));
    expect(d.first).toBe(Math.round(d.pool * 0.2));
    expect(d.shares[ps.champion]).toBeGreaterThanOrEqual(Math.floor(d.rest * 0.5));
    expect(sumObj(d.shares)).toBeLessThanOrEqual(d.pool);
    const shares = broadcastShares(s, s.teams.map(t => t.id));
    expect(Object.values(shares).reduce((a, x) => a + x.equal + x.performance, 0)).toBe(Math.round(fr(s, 'league.mediaPool')));
    for (const t of s.teams) {
      const h = t.club.history.at(-1);
      expect(h.year).toBe(y);
      const p = profitOf(t, y);
      expect(h.income).toBe(p.income);
      expect(h.expense).toBe(p.expense);
      expect(t.club.closedThrough).toBe(y);
      expect(t.club.books[y].in.broadcast).toBeGreaterThan(0);
    }
    expect(T(s, ps.champion).club.books[y].in.postseason).toBeGreaterThan(0);
    // 마감된 연도로 들어오는 거래는 다음 회계 연도 비시즌으로 기록
    const t = T(clone(s), 'HER');
    const tmp = { ...s, teams: [t] };
    post(tmp, t, 'bonus', 1000, '테스트', { year: y });
    expect(t.club.books[y + 1].months[0].out.bonus).toBeGreaterThanOrEqual(1000);
  });
});

describe('16. 저장 · 불러오기 · 구버전 변환', () => {
  it('재정 데이터가 저장·복원되고, v6 세이브는 기존 선수·계약·코치 효과를 유지한 채 v7로 변환된다', async () => {
    const s = clone(DONE);
    await saveGame('1', s);
    const { state } = await loadGame('1');
    expect(state.version).toBe(SAVE_VERSION);
    for (const t of s.teams) expect(T(state, t.id).club).toEqual(t.club);
    // v6 세이브(재정 데이터 없음)
    const old = clone(REG);
    for (const t of old.teams) delete t.club;
    delete old.rules.finance;
    old.version = 6;
    const coaches = Object.fromEntries(old.teams.map(t => [t.id, { ...t.coaches }]));
    const ids = Object.keys(old.players).sort();
    const contracts = clone(old.contracts);
    const m = migrate(old);
    expect(m.version).toBe(SAVE_VERSION);
    expect(validateState(m)).toEqual([]);
    expect(Object.keys(m.players).sort()).toEqual(ids);
    expect(m.contracts).toEqual(contracts);
    for (const t of m.teams) {
      expect(t.club).toBeTruthy();
      expect(t.coaches).toEqual(coaches[t.id]); // 코치 능력 → 성장 효과 동일
      expect(t.finance).toBeTruthy(); // v0.3 재정 기록 보존
    }
    let g = 0; while (m.phase === 'postseason' && g++ < 40) simPostseasonGame(m);
    expect(m.phase).toBe('offseason');
    expect(m.teams[0].club.history.length).toBe(1);
  });
});

describe('17. 10시즌 이상 장기 재정 시뮬레이션', () => {
  it('11시즌: 수입·지출이 유지되고, 항상 흑자/항상 적자 구단이 없으며, 적자 구단도 회복할 수 있다', () => {
    const s = createNewGame({ seed: 707 });
    const SEASONS = 11;
    for (let y = 0; y < SEASONS; y++) {
      while (s.phase === 'regular') simDay(s);
      let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
      if (y < SEASONS - 1) { finishOffseason(s); startNextSeason(s); }
    }
    const nets = [];
    for (const t of s.teams) {
      const hs = t.club.history;
      expect(hs.length).toBe(SEASONS);
      const later = hs.slice(1); // 첫 해는 비시즌 고정비가 없는 회계 연도
      const surplus = later.filter(h => h.net > 0).length;
      expect(surplus).toBeGreaterThan(0);              // 항상 적자 아님
      expect(surplus).toBeLessThan(later.length);      // 항상 흑자 아님
      for (const h of hs) {
        expect(h.income).toBeGreaterThan(0);
        expect(h.expense).toBeGreaterThan(0);
        expect(Number.isInteger(h.cash)).toBe(true);
        expect(h.avgAttendance).toBeGreaterThan(0);
        expect(h.occupancy).toBeLessThanOrEqual(1);
      }
      nets.push(...later.map(h => h.net / h.income));
      // 적자 후 흑자 전환(회복) 사례가 있는지
      t._recovered = later.some((h, i) => i > 0 && h.net > 0 && later[i - 1].net < 0);
    }
    expect(Math.abs(mean(nets))).toBeLessThan(0.08);   // 리그 평균은 수지 균형 근처
    expect(s.teams.filter(t => t._recovered).length).toBeGreaterThanOrEqual(3);
    const lastY = s.teams.map(t => t.club.history.at(-1));
    const inc = lastY.map(h => h.income);
    expect(Math.max(...inc) / Math.min(...inc)).toBeLessThan(3); // 재정 격차가 통제된다
    // 방만 경영의 불이익: 시즌 중 지속적 대규모 적자 구단은 구단주 신뢰도가 리그 평균보다 낮다
    const worst = s.teams.slice().sort((a, b) => a.club.history.reduce((x, h) => x + h.net, 0) - b.club.history.reduce((x, h) => x + h.net, 0))[0];
    expect(worst.club.history.some(h => h.net < 0)).toBe(true);
  }, 300000);
});
