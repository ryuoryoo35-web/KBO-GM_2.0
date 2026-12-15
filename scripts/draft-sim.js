// v0.4 장기 시뮬레이션: 신인 생성 · 드래프트 · 신인 계약 · 2군 · 성장 · AI 육성 지표 (기본 12시즌)
// 사용: node scripts/draft-sim.js [seed] [seasons]
import { createNewGame } from '../src/core/game-state.js';
import { TYPE_ORDER, AMATEUR_TYPES } from '../src/data/amateur.js';
import { simDay, simPostseasonGame, startNextSeason } from '../src/core/season.js';
import { finishOffseason } from '../src/core/front-office.js';

const seed = Number(process.argv[2] || 101), seasons = Number(process.argv[3] || 12);
const s = createNewGame({ seed });
const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const sd = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
const f1 = v => (Number.isFinite(v) ? v.toFixed(1) : '-');
const rows = [];
const champs = {};
const newAmateurs = [];
for (let y = 0; y < seasons; y++) {
  const before = Object.keys(s.amateurs).length;
  while (s.phase === 'regular') simDay(s);
  let runs = 0, games = 0; const pct = [];
  for (const t of s.teams) { runs += t.record.rs; games += t.record.w + t.record.l + t.record.t; pct.push(t.record.w / (t.record.w + t.record.l)); }
  const first = s.teams.flatMap(t => t.roster.map(id => s.players[id]).filter(p => p.squad === '1군'));
  let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
  champs[s.postseason.champion] = (champs[s.postseason.champion] || 0) + 1;
  const year = s.year;
  const h = s.draftHistory[year];
  const picked = h.picks.filter(x => x.aid);
  const signed = picked.filter(x => x.status === 'signed');
  const types = {};
  for (const x of picked) types[x.type] = (types[x.type] || 0) + 1;
  const prospects = s.teams.map(t => [...t.roster, ...t.devRoster].map(id => s.players[id]).filter(p => p.age <= 24 && p.potential >= 65).length);
  rows.push({
    year, rpg: (runs / games).toFixed(2), winSD: sd(pct).toFixed(3), hOvr: f1(mean(first.filter(p => !p.isPitcher).map(p => p.ovr))), pOvr: f1(mean(first.filter(p => p.isPitcher).map(p => p.ovr))),
    pool: h.poolSize, picks: picked.length, passed: h.picks.filter(x => x.passed).length, signRate: `${Math.round(signed.length / picked.length * 100)}%`,
    HS: types.high_school || 0, JC: types.junior_college || 0, UNI: types.four_year_college || 0, EARLY: types.early_draft_entry || 0, IND: types.independent_league || 0, INTL: types.international || 0,
    dev: s.teams.reduce((a, t) => a + t.devRoster.length, 0), roster: f1(mean(s.teams.map(t => t.roster.length))),
    prospMin: Math.min(...prospects), prospMax: Math.max(...prospects)
  });
  finishOffseason(s);
  startNextSeason(s);
  newAmateurs.push(Object.keys(s.amateurs).length - before);
}
console.log(`seed ${seed} · ${seasons}시즌`);
console.table(rows);

// 드래프트 출신 선수 추적
const drafted = Object.values(s.players).filter(p => p.draft && p.draft.year <= s.year - 3);
const debut = p => (p.career || []).filter(c => (c.bat?.g || 0) + (c.pit?.g || 0) > 0);
const byRound = {};
for (const p of drafted) {
  const r = p.draft.round ? (p.draft.round <= 1 ? '1R' : p.draft.round <= 3 ? '2-3R' : p.draft.round <= 6 ? '4-6R' : '7-11R') : '육성';
  (byRound[r] ||= []).push(p);
}
const roundRows = Object.entries(byRound).map(([r, list]) => {
  const deb = list.filter(p => debut(p).length);
  const firstYear = deb.map(p => debut(p)[0].year - p.draft.year - 1);
  const grow = list.map(p => { const yrs = Math.max(1, s.year - p.draft.year); const h0 = p.devHistory?.[0]; return h0 ? (p.ovr - h0.ovr[0]) / Math.min(yrs, p.devHistory.length) : null; }).filter(x => x != null);
  const alive = list.filter(p => !p.retired && p.teamId);
  const reg = list.filter(p => debut(p).some(c => (c.bat?.pa || 0) >= 300 || (c.pit?.outs || 0) >= 300));
  return { 구분: r, 선수: list.length, '1군 데뷔율': `${Math.round(deb.length / list.length * 100)}%`, '데뷔까지(년)': f1(mean(firstYear)), '주전급(300타석/100이닝)': `${Math.round(reg.length / list.length * 100)}%`, '연평균 성장': f1(mean(grow)), '현재 소속 유지': `${Math.round(alive.length / list.length * 100)}%` };
});
console.log('드래프트 출신 추적 (지명 후 3년 이상 지난 선수)');
console.table(roundRows);

// 유형별 지명·성과 (전체 시즌)
const allDrafted = Object.values(s.players).filter(p => p.draft?.round);
const typeRows = TYPE_ORDER.map(k => {
  const list = allDrafted.filter(p => p.draft.type === k);
  const old = list.filter(p => p.draft.year <= s.year - 3);
  const deb = old.filter(p => debut(p).length);
  const r1 = list.filter(p => p.draft.round === 1).length;
  return { 유형: AMATEUR_TYPES[k].label, 지명: list.length, 비율: `${Math.round(list.length / Math.max(1, allDrafted.length) * 100)}%`, '1R': r1, '평균 순번': f1(mean(list.map(p => p.draft.no))), '입단 나이': f1(mean(list.map(p => p.age - (s.year - p.draft.year)))), '3년+ 데뷔율': old.length ? `${Math.round(deb.length / old.length * 100)}%` : '-', '현재 OVR': f1(mean(list.filter(p => !p.retired).map(p => p.ovr))) };
});
console.log('유형별 지명 결과');
console.table(typeRows);
const byStrat = {};
for (const p of allDrafted) { const st = (s.draftHistory?.[p.draft.year]?.strategies?.[p.draft.teamId]) || s.teams.find(t => t.id === p.draft.teamId)?.strategy; const o = (byStrat[st] ||= {}); o[p.draft.type] = (o[p.draft.type] || 0) + 1; }
console.log('운영 방향별 유형 지명(지명 당시 운영 방향)', JSON.stringify(byStrat));

// 포지션 수급
const posCount = {};
for (const p of Object.values(s.players).filter(p => p.draft)) posCount[p.draft.round ? p.pos : `${p.pos}`] = (posCount[p.pos] || 0) + 1;
console.log('드래프트 출신 포지션 분포', JSON.stringify(posCount));
const shortage = s.teams.map(t => { const ps = t.roster.map(id => s.players[id]); return { team: t.short, C: ps.filter(p => p.pos === 'C').length, SS: ps.filter(p => p.pos === 'SS').length, CF: ps.filter(p => p.pos === 'CF').length, P: ps.filter(p => p.isPitcher).length }; });
console.log('마지막 시즌 구단별 포지션 인원', JSON.stringify(shortage));

// AI 육성 성과: 육성 품질(육성 코치+시설)과 구단 드래프트 출신 성장량
const teamDev = s.teams.map(t => {
  const ps = Object.values(s.players).filter(p => p.draft?.teamId === t.id && p.devHistory?.length >= 2);
  const g = mean(ps.map(p => (p.devHistory.at(-1).ovr[1] - p.devHistory[0].ovr[0]) / p.devHistory.length));
  return { team: t.short, strategy: t.strategy, quality: Math.round(((t.coaches.development ?? 50) + (t.facilities?.training ?? 50)) / 2), n: ps.length, growth: f1(g) };
}).sort((a, b) => b.quality - a.quality);
console.table(teamDev);
const q = teamDev.map(x => x.quality), gr = teamDev.map(x => Number(x.growth));
const corr = (() => { const mq = mean(q), mg = mean(gr); const c = mean(q.map((v, i) => (v - mq) * (gr[i] - mg))); return c / (sd(q) * sd(gr)); })();
console.log('육성 품질-성장량 상관계수', corr.toFixed(2));
console.log('우승 횟수', JSON.stringify(champs));
console.log('연간 새 아마추어 유입(순증 포함)', newAmateurs.join(','));
console.log('세이브 크기(KB)', Math.round(JSON.stringify(s).length / 1024));
