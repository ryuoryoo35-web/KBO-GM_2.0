// 시뮬레이션 분포 점검: node scripts/calibrate.js [시즌수] [시드]
import { createNewGame } from '../src/core/game-state.js';
import { simDay, standings, simPostseasonGame, startNextSeason, leaders } from '../src/core/season.js';
import { leagueTotals, formatLeagueReport } from '../src/core/league-report.js';

const seasons = Number(process.argv[2] || 1);
const seed = Number(process.argv[3] || 12345);
const state = createNewGame({ seed, userTeamId: 'TWI' });
for (let s = 0; s < seasons; s++) {
  const t0 = Date.now();
  while (state.phase === 'regular') simDay(state);
  const rep = leagueTotals(state);
  console.log(`== ${state.year} (${Date.now() - t0}ms)`);
  console.log(formatLeagueReport(rep));
  const L = leaders(state);
  const nm = e => `${state.players[e.id].name} ${''}`;
  console.log(`  홈런왕 ${L.hr[0].bat.hr} · 타율1위 ${(L.avg[0].bat.h / L.avg[0].bat.ab).toFixed(3)} · 도루왕 ${L.sb[0].bat.sb} · 다승 ${L.w[0].pit.w} · 탈삼진 ${L.so[0].pit.so} · 세이브 ${L.sv[0].pit.sv} · 홀드 ${L.hld[0].pit.hld} · ERA1위 ${(L.era[0]?.pit.er * 27 / L.era[0]?.pit.outs).toFixed(2)}`);
  console.log('  순위', standings(state).map(r => `${r.team.short} ${r.w}-${r.l}-${r.t}`).join(' | '));
  while (state.phase === 'postseason') simPostseasonGame(state);
  if (s < seasons - 1) startNextSeason(state);
}
