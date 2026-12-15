// 여러 시드 장기 추세: node scripts/trend.js [시즌수=10] [시드...]
// 시즌별 리그 득점·ERA 평균과 초반 3시즌 대비 후반 3시즌 차이, 시즌별 득점의 선형 기울기
import { createNewGame } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../src/core/season.js';
import { leagueTotals } from '../src/core/league-report.js';
const args = process.argv.slice(2).map(Number);
const N = args[0] || 10, seeds = args.length > 1 ? args.slice(1) : [2027, 7, 99];
const per = Array.from({ length: N }, () => ({ r: 0, era: 0, sv: 0, bs: 0, g: 0 }));
for (const seed of seeds) {
  const s = createNewGame({ seed, userTeamId: 'TWI' });
  for (let y = 0; y < N; y++) {
    while (s.phase === 'regular') simDay(s);
    const L = leagueTotals(s);
    per[y].r += L.runsPerTeamGame; per[y].era += L.era;
    for (const b of Object.values(s.boxes)) { per[y].g++; for (const side of [b.home, b.away]) for (const p of side.pitchers) { per[y].sv += p.sv; per[y].bs += p.bs; } }
    let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
    if (y < N - 1) startNextSeason(s);
  }
}
const k = seeds.length;
const runs = per.map(x => x.r / k);
per.forEach((x, i) => console.log(`시즌 ${i + 1}: 득점 ${(x.r / k).toFixed(2)} ERA ${(x.era / k).toFixed(2)} 세이브 기회 ${((x.sv + x.bs) / k).toFixed(0)} 성공률 ${(x.sv / (x.sv + x.bs) * 100).toFixed(1)}% 블론/경기 ${(x.bs / x.g).toFixed(3)}`));
const mean = a => a.reduce((p, c) => p + c, 0) / a.length;
const xs = runs.map((_, i) => i), mx = mean(xs), my = mean(runs);
const slope = xs.reduce((a, x, i) => a + (x - mx) * (runs[i] - my), 0) / xs.reduce((a, x) => a + (x - mx) ** 2, 0);
console.log(`시드 ${seeds.join(',')} · 초반 3시즌 ${mean(runs.slice(0, 3)).toFixed(2)} → 후반 3시즌 ${mean(runs.slice(-3)).toFixed(2)} · 기울기 ${slope >= 0 ? '+' : ''}${slope.toFixed(3)}점/시즌`);
