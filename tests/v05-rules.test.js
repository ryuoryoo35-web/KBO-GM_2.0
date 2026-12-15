// v0.5 보강: 재정 규칙 설정값 · 영입 자금 재확인(사용자·AI 공통)
import { describe, it, expect, beforeAll } from 'vitest';
import { createNewGame } from '../src/core/game-state.js';
import { simDay, simPostseasonGame } from '../src/core/season.js';
import { advanceOffseasonDay } from '../src/core/front-office.js';
import { financeSummary } from '../src/engines/contracts.js';
import { computeAttendance, upgradeCost, maintenanceOf, fr } from '../src/engines/finance.js';
import { financeRuleRows, setFinanceRule, resetFinanceRules } from '../src/core/club.js';
import { FINANCE_RULES } from '../src/data/finance-rules.js';

const clone = o => JSON.parse(JSON.stringify(o));
const T = (s, id) => s.teams.find(t => t.id === id);

describe('재정 규칙 설정값', () => {
  it('확인된 실제 규정은 고정, 나머지는 세이브별 설정값으로 바꿀 수 있고 계산에 바로 반영된다', () => {
    const s = createNewGame({ seed: 41, userTeamId: 'TWI' });
    const rows = financeRuleRows(s);
    expect(rows.length).toBeGreaterThan(60);
    expect(rows.filter(r => r.verified).every(r => r.path.startsWith('league.postseasonShare'))).toBe(true);
    expect(rows.some(r => r.path === 'ticket.basePrice' && !r.verified)).toBe(true);
    // 확인된 값은 바꿀 수 없다
    expect(() => setFinanceRule(s, 'league.postseasonShare.champion', 0.9)).toThrow();
    // 잘못된 값 거부
    expect(() => setFinanceRule(s, 'ticket.basePrice', -5)).toThrow();
    expect(() => setFinanceRule(s, 'ticket.basePrice', 'abc')).toThrow();
    expect(() => setFinanceRule(s, 'nope.value', 1)).toThrow();

    const home = T(s, 'TWI'), away = T(s, 'LIO');
    const date = s.schedule[0].date;
    const before = computeAttendance(s, home, away, { date, price: 20000 }).demand;
    // 인기 가중치·기준 관중률을 바꾸면 관중 수요가 달라진다
    home.club.popularity = 80;
    const popHi = computeAttendance(s, home, away, { date, price: 20000 }).demand;
    setFinanceRule(s, 'attendance.popularityWeight', 0);
    const popOff = computeAttendance(s, home, away, { date, price: 20000 }).demand;
    expect(popHi).toBeGreaterThan(popOff);
    setFinanceRule(s, 'ticket.baseOccupancy', 0.3);
    expect(computeAttendance(s, home, away, { date, price: 20000 }).demand).toBeLessThan(popOff);
    // 시설 공사비·유지비 배율
    const c0 = upgradeCost('stadium', 4, s), m0 = maintenanceOf(home, s);
    setFinanceRule(s, 'facilities.costScale', 2);
    setFinanceRule(s, 'facilities.maintScale', 0.5);
    expect(upgradeCost('stadium', 4, s)).toBe(c0 * 2);
    expect(Math.abs(maintenanceOf(home, s) - m0 / 2)).toBeLessThanOrEqual(1);
    // 세이브(JSON)로 저장돼도 유지되고, 다른 세이브의 기본값은 바뀌지 않는다
    const s2 = clone(s);
    expect(fr(s2, 'facilities.costScale')).toBe(2);
    expect(FINANCE_RULES.facilities.costScale.value).toBe(1);
    // 기본값으로 되돌리기
    resetFinanceRules(s);
    expect(fr(s, 'ticket.baseOccupancy')).toBe(FINANCE_RULES.ticket.baseOccupancy.value);
    home.club.popularity = 50;
    expect(computeAttendance(s, home, away, { date, price: 20000 }).demand).toBeGreaterThan(0);
    expect(before).toBeGreaterThan(0);
  });
});

describe('영입 자금 재확인', () => {
  let OFF;
  beforeAll(() => {
    const s = createNewGame({ seed: 77, userTeamId: 'TWI' });
    while (s.phase === 'regular') simDay(s);
    let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
    OFF = s;
  }, 120000);

  it('제안 뒤 구단 자금이 부족해지면 결정일에 그 제안은 무효가 되어 계약되지 않는다(사용자·AI 공통)', () => {
    const s = clone(OFF);
    const m = s.market;
    const id = m.fa.slice().sort((a, b) => s.players[b].ovr - s.players[a].ovr)[0];
    const st = m.status[id];
    const [rich, broke] = s.teams.filter(t => t.id !== st.prevTeam && financeSummary(s, t.id).available >= st.ask.aav * 1.5).map(t => t.id);
    expect(broke).toBeTruthy();
    m.offers[id] = [
      { teamId: broke, years: st.ask.years, aav: Math.round(st.ask.aav * 1.4 / 100) * 100, signingBonus: 0, options: [], incentives: [], day: 0 },
      { teamId: rich, years: st.ask.years, aav: Math.round(st.ask.aav * 1.05 / 100) * 100, signingBonus: 0, options: [], incentives: [], day: 0 }
    ];
    st.decisionDay = 1;
    // 제안 이후 돈이 빠져나간 상황: 현금이 크게 마이너스, 신용 한도도 소진
    const b = T(s, broke);
    b.club.cash = -50000000;
    expect(financeSummary(s, broke).available).toBeLessThan(m.offers[id][0].aav);
    advanceOffseasonDay(s);
    expect(s.players[id].teamId).not.toBe(broke);
    expect(st.open).toBe(false);
    expect(s.players[id].teamId).toBe(rich);
  });

  it('AI FA 제안은 사용자와 같은 기준(첫해 연봉 + 계약금)으로 예산 여유 안에서만 나간다', () => {
    const s = clone(OFF);
    const m = s.market;
    let checked = 0;
    for (let d = 0; d < 22 && s.phase === 'offseason'; d++) {
      advanceOffseasonDay(s);
      const totals = {};
      for (const [pid, list] of Object.entries(m.offers)) for (const o of list) if (m.status[pid]?.open && o.teamId !== s.userTeamId) totals[o.teamId] = (totals[o.teamId] || 0) + o.aav + (o.signingBonus || 0);
      for (const [tid, sum] of Object.entries(totals)) {
        const avail = financeSummary(s, tid).available;
        // 진행 중인 제안 총액(연봉 + 계약금 전액)이 현재 가용 자금을 넘지 않는다
        expect(sum).toBeLessThanOrEqual(Math.max(0, avail));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
});
