// 타구 진단: node scripts/bip-diag.js [경기수] — 타구 유형 비율, 유형별 안타율, 홈런/뜬공 비율, 평균 타구속도·비거리
import { createNewGame } from '../src/core/game-state.js';
import { createRng } from '../src/core/rng.js';
import { simulateGame, makeWeather } from '../src/engines/match.js';
import { gamePlan, pickStarter } from '../src/engines/ai.js';
import { getStadium } from '../src/data/stadiums.js';

const N = Number(process.argv[2] || 300);
const st = createNewGame({ seed: 77 });
const rng = createRng(78);
const agg = {};
let ev = 0, n = 0;
for (let g = 0; g < N; g++) {
  const h = st.teams[g % 10], a = st.teams[(g * 3 + 1) % 10 === g % 10 ? (g + 1) % 10 : (g * 3 + 1) % 10];
  for (const p of Object.values(st.players)) p.fatigue = 0;
  const sh = pickStarter(h, st.players), sa = pickStarter(a, st.players);
  const stad = getStadium(h.stadium);
  const box = simulateGame({ home: gamePlan(h, st.players, sh, st.players[sa].throws), away: gamePlan(a, st.players, sa, st.players[sh].throws), players: st.players, rng, stadium: stad, weather: makeWeather(rng, stad, 6), log: false, trace: true });
  for (const pa of box.pas) {
    if (!pa.bb) continue;
    const t = pa.bb.type; agg[t] ||= { n: 0, hit: 0, hr: 0, dist: 0 };
    agg[t].n++; agg[t].dist += pa.bb.dist; ev += pa.bb.ev; n++;
    if (['1b', '2b', '3b', 'hr'].includes(pa.res)) agg[t].hit++;
    if (pa.res === 'hr') agg[t].hr++;
  }
}
console.log('타구', n, '평균 타구속도', (ev / n).toFixed(1));
for (const [t, x] of Object.entries(agg)) console.log(t, `비율 ${(x.n / n * 100).toFixed(1)}%`, `안타율 ${(x.hit / x.n).toFixed(3)}`, `홈런 ${(x.hr / x.n * 100).toFixed(1)}%`, `평균비거리 ${(x.dist / x.n).toFixed(0)}m`);
const hrTotal = Object.values(agg).reduce((a, x) => a + x.hr, 0);
const hitTotal = Object.values(agg).reduce((a, x) => a + x.hit, 0);
console.log(`팀·경기당 홈런 ${(hrTotal / N / 2).toFixed(2)}, 인플레이 타구 안타율(홈런 제외) ${((hitTotal - hrTotal) / (n - hrTotal)).toFixed(3)}`);
