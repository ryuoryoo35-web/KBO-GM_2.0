// v0.5 장기 재정 시뮬레이션: 수입·지출·평균 연봉·손익·현금·부채·관중·입장권 가격·스폰서 규모·시설 레벨·구단 간 재정 격차 (기본 12시즌)
// 사용: node scripts/finance-sim.js [seed] [seasons]
// 사용자 구단(기본 HER)도 별도 조작 없이 기본값(기본 예산안·가격 유지·스폰서 자동 체결)으로 운영된다.
import { createNewGame } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../src/core/season.js';
import { finishOffseason } from '../src/core/front-office.js';
import { debtOf } from '../src/engines/finance.js';

const seed = Number(process.argv[2] || 101), seasons = Number(process.argv[3] || 12);
const s = createNewGame({ seed });
const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const eok = v => (v / 10000).toFixed(0); // 만원 → 억원
const rows = [];
for (let y = 0; y < seasons; y++) {
  while (s.phase === 'regular') simDay(s);
  let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
  const year = s.year;
  const H = s.teams.map(t => ({ t, h: t.club.history.find(x => x.year === year) }));
  const players = Object.values(s.players).filter(p => p.teamId && !p.retired);
  const avgSalary = mean(players.map(p => p.salary || 0));
  const inc = H.map(x => x.h.income), exp = H.map(x => x.h.expense);
  rows.push({
    year, inc: mean(inc), exp: mean(exp), net: mean(H.map(x => x.h.net)), avgSalary, payroll: mean(H.map(x => x.h.payroll)),
    cash: mean(H.map(x => x.h.cash)), debt: mean(H.map(x => x.h.debt)), att: mean(H.map(x => x.h.avgAttendance)), occ: mean(H.map(x => x.h.occupancy)),
    price: mean(H.map(x => x.h.ticketPrice)), sponsor: mean(H.map(x => x.h.sponsors)), fac: mean(H.map(x => Object.values(x.h.facilities).reduce((a, b) => a + b, 0) / 8)),
    gap: Math.max(...inc) / Math.min(...inc), surplus: H.filter(x => x.h.net > 0).length, bailouts: H.filter(x => x.h.bailout).length,
    trust: mean(H.map(x => x.h.trust)), loans: H.filter(x => x.h.debt > 0).length
  });
  finishOffseason(s);
  startNextSeason(s);
}
console.log(`시드 ${seed} · ${seasons}시즌 · 금액 단위 억원 (구단 평균)`);
console.log('연도  수입  지출  손익  평균연봉(만) 선수단연봉 현금  부채  평균관중 점유율 입장권  스폰서 시설Lv 매출격차 흑자구단 차입구단 증자 신뢰');
for (const r of rows) {
  console.log(`${r.year} ${eok(r.inc).padStart(5)} ${eok(r.exp).padStart(5)} ${eok(r.net).padStart(5)} ${Math.round(r.avgSalary).toLocaleString().padStart(10)} ${eok(r.payroll).padStart(9)} ${eok(r.cash).padStart(5)} ${eok(r.debt).padStart(5)} ${Math.round(r.att).toLocaleString().padStart(8)} ${(r.occ * 100).toFixed(0).padStart(5)}% ${Math.round(r.price).toLocaleString().padStart(7)} ${eok(r.sponsor).padStart(6)} ${r.fac.toFixed(2).padStart(6)} ${r.gap.toFixed(2).padStart(7)} ${String(r.surplus).padStart(6)} ${String(r.loans).padStart(7)} ${String(r.bailouts).padStart(4)} ${r.trust.toFixed(0).padStart(4)}`);
}
console.log('\n구단별: 흑자 시즌 수 / 적자 시즌 수 · 누적 손익 · 최종 현금 · 최종 부채 · 시설 레벨 합 · 최종 인기도 · 우승');
for (const t of s.teams) {
  const hs = t.club.history;
  const champs = hs.filter(h => h.champion).length;
  console.log(`${t.id} (${t.wealth}, ${t.club.owner.type.padEnd(9)}) 흑자 ${hs.filter(h => h.net > 0).length} / 적자 ${hs.filter(h => h.net <= 0).length} · 누적 ${eok(hs.reduce((a, h) => a + h.net, 0)).padStart(5)}억 · 현금 ${eok(t.club.cash).padStart(5)}억 · 부채 ${eok(debtOf(t)).padStart(4)}억 · 시설 ${Object.values(t.club.facilities).reduce((a, b) => a + b, 0)} · 인기 ${Math.round(t.club.popularity)} · 우승 ${champs}`);
}
console.log(`\n저장 크기 약 ${(JSON.stringify(s).length / 1e6).toFixed(1)}MB`);
