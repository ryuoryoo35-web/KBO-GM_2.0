// 감독 투수 운용 성향별 비교: node scripts/manager.js [시즌수=10] [시드...]
// 성향(선발 신뢰형·균형형·빠른 교체형)별 선발 평균 이닝, 경기당 투수 수, 세이브 기회·블론세이브, 실점
import { createNewGame } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../src/core/season.js';
import { pitchingStyle } from '../src/engines/ai.js';
const args = process.argv.slice(2).map(Number);
const N = args[0] || 10, seeds = args.length > 1 ? args.slice(1) : [2027, 7, 99];
const agg = {};
for (const seed of seeds) {
  const s = createNewGame({ seed, userTeamId: 'TWI' });
  for (let y = 0; y < N; y++) {
    while (s.phase === 'regular') simDay(s);
    for (const b of Object.values(s.boxes)) for (const [side, opp] of [[b.home, b.away], [b.away, b.home]]) {
      const t = s.teams.find(x => x.id === side.teamId);
      const k = pitchingStyle(t.tactics.hook).label;
      const a = (agg[k] ||= { g: 0, spOuts: 0, pitchers: 0, sv: 0, bs: 0, ra: 0, w: 0, l: 0, hook: 0 });
      a.g++; a.spOuts += side.pitchers[0].outs; a.pitchers += side.pitchers.length; a.ra += opp.runs; a.hook += t.tactics.hook;
      for (const p of side.pitchers) { a.sv += p.sv; a.bs += p.bs; }
      if (side.runs > opp.runs) a.w++; else if (side.runs < opp.runs) a.l++;
    }
    let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
    if (y < N - 1) startNextSeason(s);
  }
}
const f = (v, d = 2) => v.toFixed(d);
console.log('성향 | 팀·경기 수 | 평균 교체성향 | 선발 평균 이닝 | 경기당 투수 수 | 팀·경기당 세이브 기회 | 블론/팀·경기 | 세이브 성공률 | 실점/경기 | 승률');
for (const [k, a] of Object.entries(agg)) console.log(`${k} | ${a.g} | ${f(a.hook / a.g, 0)} | ${f(a.spOuts / a.g / 3)} | ${f(a.pitchers / a.g)} | ${f((a.sv + a.bs) / a.g, 3)} | ${f(a.bs / a.g, 3)} | ${f(a.sv / (a.sv + a.bs) * 100, 1)}% | ${f(a.ra / a.g)} | ${f(a.w / (a.w + a.l), 3)}`);
