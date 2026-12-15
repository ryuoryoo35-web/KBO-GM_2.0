// v0.6 장기 시뮬레이션: 감독 성향 · 전술 · 코치 효과 (기본 12시즌)
// 사용: node scripts/manager-sim.js [seed] [seasons]
// 모든 수치는 경기 엔진이 실제로 남긴 기록(box.tac · 투수 등판 · 성장 이력)에서 계산한다. 사용자 구단(TWI)도 감독 AI 기본 운영.
import { createNewGame } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../src/core/season.js';
import { finishOffseason } from '../src/core/front-office.js';
import { managerOf, personOf, expectedPct, coachGrowthContext } from '../src/core/coaching.js';
import { COACH_KEYS } from '../src/data/manager-data.js';
import { createRng } from '../src/core/rng.js';
import { simulateGame, makeWeather } from '../src/engines/match.js';
import { gamePlan, pickStarter, buildDepth } from '../src/engines/ai.js';
import { getStadium } from '../src/data/stadiums.js';
import { personalityTactics, normalizeTactics } from '../src/engines/tactics.js';
import { recentUsage } from '../src/engines/ai.js';
import { PERSONALITIES } from '../src/data/manager-data.js';

const seed = Number(process.argv[2] || 61), seasons = Number(process.argv[3] || 12);
const s = createNewGame({ seed, userTeamId: 'TWI' });
const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '-');
const rows = [];       // 구단 시즌
const growth = [];     // 젊은 선수 성장 vs 담당 코치
const arsenal = [];    // 젊은 투수 구종 발전 vs 구종 지도 능력
const yearly = [];
let mgrChanges = 0;
for (let y = 0; y < seasons; y++) {
  const year = s.year;
  const startMgr = Object.fromEntries(s.teams.map(t => [t.id, managerOf(s, t)?.id]));
  const exp = Object.fromEntries(s.teams.map(t => [t.id, expectedPct(s, t)]));
  let over3 = 0, relApps = 0, fatSum = 0, fatN = 0;
  while (s.phase === 'regular') {
    simDay(s);
    const d = s.dayNo || 0;
    for (const t of s.teams) for (const id of t.roster) {
      const p = s.players[id];
      if (!p?.isPitcher || p.squad !== '1군') continue;
      const u = (p.usage || []).find(x => x.d === d - 1 && !x.gs);
      if (u) { relApps++; if (recentUsage(p, d).consecutive >= 3) over3++; }
      fatSum += p.fatigue || 0; fatN++;
    }
  }
  // 정규시즌 종료 시점 기록
  const injDays = Object.values(s.players).filter(p => p.teamId).reduce((a, p) => a + (p.seasonInjDays || 0), 0);
  const coachNow = {};
  for (const t of s.teams) {
    const m = managerOf(s, t);
    const ts = t.tacSeason || {};
    const pc = Object.values(ts.pc || {}).reduce((a, b) => a + b, 0);
    rows.push({ year, team: t.id, user: t.id === s.userTeamId, style: m?.style, mgr: m?.id, w: t.record.w, l: t.record.l, rs: t.record.rs, ra: t.record.ra, exp: exp[t.id], ...ts, pcTotal: pc, tac: { ...t.tactics } });
    if (managerOf(s, t)?.id !== startMgr[t.id]) mgrChanges++;
  }
  // 담당 코치 능력(성장 계산과 같은 값: 1군 타자 컨택·투수 구위 담당 코치)
  for (const t of s.teams) for (const id of t.roster) { const p = s.players[id]; if (p && p.age <= 25 && p.squad === '1군') { const w = coachGrowthContext(s, t, p)?.w; coachNow[id] = p.isPitcher ? (w.stuff.c + w.movement.c) / 2 : w.contact.c; } }
  // 구종(보조 구종 평균 위력·구종 수) — 오프시즌 성장 전 기록
  const ars0 = {};
  for (const t of s.teams) for (const id of t.roster) { const p = s.players[id]; if (p?.isPitcher && coachNow[id] != null) { const sec = p.pitch.pitches.filter(x => x.type !== 'FB'); ars0[id] = { pow: mean(sec.map(x => x.power)), n: p.pitch.pitches.length, coach: coachGrowthContext(s, t, p).arsenal, ids: sec.map(x => x.type) }; } }
  // 포스트시즌 → 시즌 마감(오프시즌 성장·지도자 처리)
  let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
  const offMgr = Object.fromEntries(s.teams.map(t => [t.id, managerOf(s, t)?.id]));
  // 성장(오프시즌 반영) — 1군 25세 이하, 성장 이력의 올해 기록
  for (const t of s.teams) for (const id of t.roster) {
    const p = s.players[id];
    const h = p?.devHistory?.find(x => x.year === year);
    if (!h || coachNow[id] == null) continue;
    const sec = p.isPitcher ? (h.diff.stuff || 0) + (h.diff.movement || 0) : (h.diff.contact || 0) + (h.diff.power || 0);
    const room = h.pot[0] - h.ovr[0];
    growth.push({ pit: p.isPitcher, coach: coachNow[id], d: sec, room, adj: sec / Math.min(1.4, Math.max(0.1, room / 15)) });
  }
  for (const [id, a] of Object.entries(ars0)) { const p = s.players[id]; if (!p || p.retired) continue; const same = p.pitch.pitches.filter(x => a.ids.includes(x.type)); if (!same.length) continue; arsenal.push({ coach: a.coach, d: mean(same.map(x => x.power)) - a.pow, np: p.pitch.pitches.length > a.n ? 1 : 0 }); }
  yearly.push({ year, over3, relApps, fat: fatSum / Math.max(1, fatN), injDays, offChanges: s.teams.filter(t => offMgr[t.id] !== startMgr[t.id]).length });
  finishOffseason(s);
  startNextSeason(s);
}

console.log(`시드 ${seed} · ${seasons}시즌 · 구단 시즌 ${rows.length}개`);
// 1) 감독 성향별
console.log('\n[감독 성향별] 구단시즌 · 승률 · 기대 대비 · 경기당 득점/실점 · 도루 시도/성공률 · 희생번트 시도/성공률 · 기습번트 · 대타 출루율 · 시프트 타석 · 대수비 · 경기당 투수 교체');
const byStyle = {};
for (const r of rows) (byStyle[r.style] ||= []).push(r);
for (const [st, rs] of Object.entries(byStyle).sort()) {
  const G = rs.reduce((a, r) => a + (r.g || 0), 0);
  const tot = k => rs.reduce((a, r) => a + (r[k] || 0), 0);
  const wp = tot('w') / (tot('w') + tot('l'));
  console.log(`${(PERSONALITIES[st]?.label || st).padEnd(6)} ${String(rs.length).padStart(3)} ${wp.toFixed(3)} ${(wp - mean(rs.map(r => r.exp))).toFixed(3).padStart(6)} ${(tot('rs') / G).toFixed(2)}/${(tot('ra') / G).toFixed(2)} ${(tot('sbAtt') / G).toFixed(2)}/${pct(tot('sb'), tot('sbAtt'))} ${(tot('buntAtt') / G).toFixed(2)}/${pct(tot('buntOk'), tot('buntAtt'))} ${(tot('bhAtt') / G).toFixed(2)}/${pct(tot('bh'), tot('bhAtt'))} ${(tot('phOB') / Math.max(1, tot('phPA'))).toFixed(3)}(${tot('phPA')}) ${(tot('shiftPA') / G).toFixed(1)} ${(tot('defSub') / G).toFixed(2)} ${(tot('pcTotal') / G).toFixed(2)}`);
}
// 2) 전술 강도별: 도루 성향 상·중·하 구단 시즌의 득점
console.log('\n[전술 강도별 득점] 구단 전술 값 3구간(하위 1/3 · 중간 · 상위 1/3)별 경기당 득점 · 승률 — 한 전술이 항상 유리하면 상위 구간 승률이 뚜렷이 높아진다');
for (const k of ['steal', 'bunt', 'hitAndRun', 'shift', 'hook', 'bullpenEarly', 'pinchHit']) {
  const sorted = rows.slice().sort((a, b) => (a.tac[k] ?? 50) - (b.tac[k] ?? 50));
  const n = Math.floor(sorted.length / 3);
  const parts = [sorted.slice(0, n), sorted.slice(n, 2 * n), sorted.slice(2 * n)];
  const line = parts.map(p => { const G = p.reduce((a, r) => a + (r.g || 0), 0); const w = p.reduce((a, r) => a + r.w, 0), l = p.reduce((a, r) => a + r.l, 0); return `${Math.round(mean(p.map(r => r.tac[k] ?? 50)))}: 득점 ${(p.reduce((a, r) => a + r.rs, 0) / G).toFixed(2)} 실점 ${(p.reduce((a, r) => a + r.ra, 0) / G).toFixed(2)} 승률 ${(w / (w + l)).toFixed(3)} 기대 대비 ${(w / (w + l) - mean(p.map(r => r.exp))).toFixed(3)}`; });
  console.log(`${k.padEnd(13)} ${line.join(' | ')}`);
}
// 3) 투수 교체 시점 · 불펜 혹사 · 피로 · 부상
console.log('\n[투수 운용·피로·부상] 연도 · 구원 등판 · 3연투 이상 등판(비율) · 1군 투수 평균 피로 · 부상 일수(선수·일) · 오프시즌 감독 교체 구단');
for (const y of yearly) console.log(`${y.year} ${String(y.relApps).padStart(6)} ${String(y.over3).padStart(4)} (${pct(y.over3, y.relApps)}) ${y.fat.toFixed(1).padStart(5)} ${String(y.injDays).padStart(6)} ${y.offChanges}`);
const pcAll = {};
for (const r of rows) for (const [k, v] of Object.entries(r.pc || {})) pcAll[k] = (pcAll[k] || 0) + v;
console.log('투수 교체 사유(전 시즌 합계):', Object.entries(pcAll).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · '));
// 4) 코치 능력별 젊은 선수 성장
console.log('\n[코치 능력별 성장] 1군 25세 이하 · 시즌 성장(타자: 컨택+장타, 투수: 구위+변화구) — 담당 코치 능력 3구간');
for (const pit of [false, true]) {
  const g = growth.filter(x => x.pit === pit).sort((a, b) => a.coach - b.coach);
  const n = Math.floor(g.length / 3);
  const parts = [g.slice(0, n), g.slice(n, 2 * n), g.slice(2 * n)];
  console.log(`${pit ? '투수' : '타자'} ` + parts.map(p => `코치 ${Math.round(mean(p.map(x => x.coach)))}: 성장 ${mean(p.map(x => x.d)).toFixed(2)} · 잠재력 여유 보정 ${mean(p.map(x => x.adj)).toFixed(2)} (n=${p.length}, 여유 ${mean(p.map(x => x.room)).toFixed(1)})`).join(' | '));
}
{
  const g = arsenal.slice().sort((a, b) => a.coach - b.coach);
  const n = Math.floor(g.length / 3);
  console.log('구종 ' + [g.slice(0, n), g.slice(n, 2 * n), g.slice(2 * n)].map(p => `구종 지도 ${Math.round(mean(p.map(x => x.coach)))}: 보조 구종 위력 ${mean(p.map(x => x.d)).toFixed(2)} · 새 구종 ${pct(p.reduce((a, x) => a + x.np, 0), p.length)} (n=${p.length})`).join(' | '));
}
// 5) 사용자 구단 vs AI
const U = rows.filter(r => r.user), A = rows.filter(r => !r.user);
const rate = (rs, k) => rs.reduce((a, r) => a + (r[k] || 0), 0) / rs.reduce((a, r) => a + (r.g || 0), 0);
console.log('\n[사용자 구단(감독 AI 기본 운영) vs AI 구단] 경기당 도루 시도 · 번트 · 시프트 · 투수 교체 · 승률');
for (const [nm, rs] of [['사용자', U], ['AI', A]]) console.log(`${nm} ${rate(rs, 'sbAtt').toFixed(2)} ${rate(rs, 'buntAtt').toFixed(2)} ${rate(rs, 'shiftPA').toFixed(1)} ${rate(rs, 'pcTotal').toFixed(2)} ${(rs.reduce((a, r) => a + r.w, 0) / rs.reduce((a, r) => a + r.w + r.l, 0)).toFixed(3)}`);
console.log(`\n시즌 중 감독 교체: ${mgrChanges}건 · 전체 지도자 ${Object.keys(s.people).length}명(현역 ${Object.values(s.people).filter(p => p.status === 'active').length} · FA ${Object.values(s.people).filter(p => p.status === 'free').length} · 은퇴 ${Object.values(s.people).filter(p => p.status === 'retired').length}) · 선수 출신 지도자 ${Object.values(s.people).filter(p => p.player).length}명`);

// 6) 통제 실험: 같은 선수단(첫 시즌 개막 시점 TWI vs LIO)으로 감독 성향·전술 값만 바꿔 경기 수 N
{
  const base = createNewGame({ seed, userTeamId: 'TWI' });
  const N = Number(process.env.N || 600);
  const clone = o => JSON.parse(JSON.stringify(o));
  const T = (st, id) => st.teams.find(t => t.id === id);
  const series = setup => {
    const st = clone(base); setup(st);
    const h = T(st, 'TWI'), a = T(st, 'LIO');
    let rs = 0, ra = 0, w = 0, l = 0;
    for (let i = 0; i < N; i++) {
      for (const id of [...h.roster, ...a.roster]) { const p = st.players[id]; p.fatigue = 0; p.usage = []; }
      h.depth = buildDepth(h, st.players); a.depth = buildDepth(a, st.players); h.depth.rotationIdx = i % 5; a.depth.rotationIdx = i % 5;
      const spH = pickStarter(h, st.players, 0), spA = pickStarter(a, st.players, 0);
      const rng = createRng(77000 + i); const sd = getStadium(h.stadium);
      const b = simulateGame({ home: gamePlan(h, st.players, spH, st.players[spA].throws, 0, { state: st }), away: gamePlan(a, st.players, spA, st.players[spH].throws, 0, { state: st }), players: st.players, rng, stadium: sd, weather: makeWeather(rng, sd, 6), log: false });
      rs += b.home.runs; ra += b.away.runs; if (b.home.runs > b.away.runs) w++; else if (b.home.runs < b.away.runs) l++;
    }
    return `득점 ${(rs / N).toFixed(2)} 실점 ${(ra / N).toFixed(2)} 승률 ${(w / (w + l)).toFixed(3)}`;
  };
  console.log(`\n[통제 실험] 같은 선수단·같은 경기 난수로 ${N}경기 — 감독 성향만 바꿈 (TWI 홈 vs LIO)`);
  for (const st of Object.keys(PERSONALITIES)) console.log(`${PERSONALITIES[st].label.padEnd(6)} ${series(x => { const t = T(x, 'TWI'); managerOf(x, t).style = st; t.tactics = personalityTactics(st, { hook: 50 }, 0.6); })}`);
  console.log(`[통제 실험] 전술 값 하나만 0 / 50 / 100 (나머지 기본값)`);
  for (const k of ['steal', 'bunt', 'hitAndRun', 'running', 'pinchHit', 'shift', 'defSub', 'hook', 'bullpenEarly', 'holdRunners']) {
    console.log(`${k.padEnd(13)} ` + [0, 50, 100].map(v => `${v}: ${series(x => { const t = T(x, 'TWI'); managerOf(x, t).style = 'balanced'; t.tactics = normalizeTactics({ [k]: v }); })}`).join(' | '));
  }
}

// 7) 통제 실험: 첫 시즌 정규시즌 종료 상태에서 모든 구단의 타격·투수 코치(1·2군) 능력만 25 / 50 / 85로 바꾸고 시즌 마감(성장)
{
  const s0 = createNewGame({ seed, userTeamId: 'TWI' });
  while (s0.phase === 'regular') simDay(s0);
  const clone = o => JSON.parse(JSON.stringify(o));
  console.log('\n[통제 실험] 코치 능력만 바꾼 같은 시즌의 25세 이하 선수 성장(타자: 컨택+장타, 투수: 구위+변화구, 보조 구종 위력, 새 구종 습득)');
  for (const v of [25, 50, 85]) {
    const st = clone(s0);
    for (const t of st.teams) for (const r of ['pitching', 'farmPitching', 'hitting', 'farmHitting']) { const p = personOf(st, t, r); if (p) for (const k of COACH_KEYS) p.c[k] = v; }
    const young = Object.values(st.players).filter(p => p.teamId && p.age <= 25);
    const b = Object.fromEntries(young.map(p => [p.id, p.isPitcher ? { a: p.pitch.stuff + p.pitch.movement, sec: mean(p.pitch.pitches.filter(x => x.type !== 'FB').map(x => x.power)), n: p.pitch.pitches.length } : { a: p.bat.contact + p.bat.power }]));
    let g = 0; while (st.phase === 'postseason' && g++ < 40) simPostseasonGame(st);
    const P = [], H = [], S = []; let np = 0, npN = 0;
    for (const p of young) {
      const q = st.players[p.id]; if (q.retired) continue;
      if (q.isPitcher) { P.push(q.pitch.stuff + q.pitch.movement - b[p.id].a); const sec = q.pitch.pitches.slice(0, b[p.id].n).filter(x => x.type !== 'FB'); if (sec.length) S.push(mean(sec.map(x => x.power)) - b[p.id].sec); npN++; if (q.pitch.pitches.length > b[p.id].n) np++; }
      else H.push(q.bat.contact + q.bat.power - b[p.id].a);
    }
    console.log(`코치 능력 ${v}: 타자 ${mean(H).toFixed(2)} (n=${H.length}) · 투수 ${mean(P).toFixed(2)} (n=${P.length}) · 보조 구종 위력 ${mean(S).toFixed(2)} · 새 구종 ${pct(np, npN)}`);
  }
}
