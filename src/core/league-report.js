// 리그 전체 기록 집계 (밸런스 점검·테스트·UI 공용)
import { emptyBatStats, emptyPitStats } from '../engines/player.js';
import { addInto, avg, obp, slg, era, whip } from './stats.js';

export function leagueTotals(state) {
  const bat = emptyBatStats(), pit = emptyPitStats();
  for (const s of Object.values(state.seasonStats)) { addInto(bat, s.bat); addInto(pit, s.pit); }
  const games = Object.keys(state.results).length;
  const teamGames = games * 2;
  const sbAtt = bat.sb + bat.cs;
  let errors = 0, ties = 0, extra = 0;
  for (const b of Object.values(state.boxes)) { if (!b.postseason) { errors += b.home.errors + b.away.errors; if (b.tie) ties += 1; if (b.innings > 9) extra += 1; } }
  return {
    games, teamGames, bat, pit,
    runsPerTeamGame: teamGames ? bat.r / teamGames : 0,
    avg: avg(bat), obp: obp(bat), slg: slg(bat),
    kPct: bat.pa ? bat.so / bat.pa : 0, bbPct: bat.pa ? bat.bb / bat.pa : 0,
    hrPerTeamGame: teamGames ? bat.hr / teamGames : 0,
    sbPerTeamGame: teamGames ? bat.sb / teamGames : 0, sbPct: sbAtt ? bat.sb / sbAtt : 0,
    errPerTeamGame: teamGames ? errors / teamGames : 0,
    era: era(pit), whip: whip(pit), pitchesPerTeamGame: teamGames ? pit.pitches / teamGames : 0,
    tieRate: games ? ties / games : 0, extraRate: games ? extra / games : 0,
    babip: (bat.h - bat.hr) / Math.max(1, bat.ab - bat.so - bat.hr + bat.sf)
  };
}

export function formatLeagueReport(r) {
  const f = (v, d = 3) => v.toFixed(d);
  return [
    `  경기 ${r.games} · 팀당 득점 ${f(r.runsPerTeamGame, 2)} · 타율 ${f(r.avg)} 출루율 ${f(r.obp)} 장타율 ${f(r.slg)} BABIP ${f(r.babip)}`,
    `  삼진율 ${f(r.kPct * 100, 1)}% · 볼넷율 ${f(r.bbPct * 100, 1)}% · 팀당 홈런 ${f(r.hrPerTeamGame, 2)} · 도루 ${f(r.sbPerTeamGame, 2)} (성공률 ${f(r.sbPct * 100, 0)}%) · 실책 ${f(r.errPerTeamGame, 2)}`,
    `  ERA ${f(r.era, 2)} · WHIP ${f(r.whip, 2)} · 팀당 투구수 ${f(r.pitchesPerTeamGame, 0)} · 무승부 ${f(r.tieRate * 100, 1)}% · 연장 ${f(r.extraRate * 100, 1)}%`
  ].join('\n');
}
