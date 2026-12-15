// v0.3 장기 시뮬레이션: 10시즌 동안 계약·재정·이적 시장 지표와 득점 환경 확인
// 사용: node scripts/front-sim.js [seed] [seasons]
import { createNewGame } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../src/core/season.js';
import { capPayroll, financeSummary } from '../src/engines/contracts.js';
import { capFor } from '../src/data/league-rules.js';

const seed = Number(process.argv[2] || 101), seasons = Number(process.argv[3] || 10);
const s = createNewGame({ seed });
const rows = [];
for (let y = 0; y < seasons; y++) {
  while (s.phase === 'regular') simDay(s);
  let runs = 0, games = 0;
  for (const t of s.teams) { runs += t.record.rs; games += t.record.w + t.record.l + t.record.t; }
  while (s.phase === 'postseason') simPostseasonGame(s);
  const year = s.year;
  const capRatio = s.teams.map(t => t.finance.capHistory.at(-1).used / t.finance.capHistory.at(-1).cap);
  const over = s.teams.filter(t => t.finance.capHistory.at(-1).over > 0).length;
  const fa = s.market.fa.length;
  startNextSeason(s);
  const tx = s.transactions.filter(x => x.year === year);
  const c = k => tx.filter(x => x.type === k).length;
  const overBudget = s.teams.filter(t => financeSummary(s, t.id, s.year).available < 0).length;
  const ovr = s.teams.map(t => t.roster.map(id => s.players[id].ovr).sort((a, b) => b - a).slice(0, 25).reduce((a, b) => a + b, 0) / 25);
  rows.push({
    year, rpg: (runs / games).toFixed(2), capAvg: (capRatio.reduce((a, b) => a + b, 0) / 10 * 100).toFixed(0) + '%',
    capMax: (Math.max(...capRatio) * 100).toFixed(0) + '%', capOver: over, faDeclared: fa, faSigned: c('fa-sign'), trades: c('trade'),
    foreign: c('foreign-sign'), released: c('release'), claims: c('claim'), overBudget, free: s.market.freeAgents.length,
    players: Object.keys(s.players).length, ovrSpread: (Math.max(...ovr) - Math.min(...ovr)).toFixed(1)
  });
}
console.table(rows);
