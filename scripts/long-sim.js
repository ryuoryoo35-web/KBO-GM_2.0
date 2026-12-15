// v0.9 장기 통합 시뮬레이션: 10개 구단 리그를 N시즌 진행하며 매 시즌 무결성 검사·지표 수집
// 사용: node scripts/long-sim.js [--seeds 101,202,303,404,505] [--seasons 30] [--user] [--out docs/v09-sim.json] [--repro]
//   기본은 10개 구단 모두 자동 운영(state.settings.autoGM = true). --user 를 주면 사용자 구단은 아무것도 하지 않는 상태로 둔다.
//   --repro: 첫 시드를 한 번 더 돌려 시즌마다 상태 해시가 같은지 확인
import { writeFileSync } from 'node:fs';
import { createNewGame } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason, standings } from '../src/core/season.js';
import { checkIntegrity, checkCareerMatchesSeason, careerLeagueTotals } from '../src/core/integrity.js';
import { serialize, exportState, importState } from '../src/storage/save.js';
import { profitOf } from '../src/engines/finance.js';
import { financeSummary } from '../src/engines/contracts.js';
import { avg, obp, slg, era, whip } from '../src/core/stats.js';
import { emptyBatStats, emptyPitStats } from '../src/engines/player.js';
import { addInto } from '../src/core/stats.js';
import { ruleValue, DEFAULT_RULES } from '../src/data/league-rules.js';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const SEEDS = arg('--seeds', '101,202,303,404,505').split(',').map(Number);
const SEASONS = Number(arg('--seasons', 30));
const USER = process.argv.includes('--user');
const OUT = arg('--out', null);
const REPRO = process.argv.includes('--repro');
const DUMP = arg('--dump', ''); // 마지막 상태를 seed별 JSON으로 저장할 폴더(분석용)

const hash = str => { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); };
const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const sd = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
const r2 = v => Math.round(v * 100) / 100, r3 = v => Math.round(v * 1000) / 1000;

/** 두 값의 첫 차이 경로(키 순서 무시). 같으면 null */
function firstDiff(a, b, path = '') {
  if (a === b) return null;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return `${path || '/'}: ${JSON.stringify(a)?.slice(0, 40)} ≠ ${JSON.stringify(b)?.slice(0, 40)}`;
  if (Array.isArray(a) !== Array.isArray(b)) return `${path}: 배열/객체 다름`;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return `${path}: 키 수 ${ka.length} ≠ ${kb.length}`;
  for (const k of ka) { if (!(k in b)) return `${path}/${k}: 없음`; const d = firstDiff(a[k], b[k], `${path}/${k}`); if (d) return d; }
  return null;
}

/** 정규시즌 경기 지표(박스스코어에서) */
function gameMetrics(s) {
  const boxes = Object.values(s.boxes).filter(b => !b.postseason);
  const bat = emptyBatStats(), pit = emptyPitStats();
  let games = 0, extra = 0, shutout = 0, cg = 0, walkoff = 0, blowout = 0, comeback = 0, tens = 0;
  let spOuts = 0, spER = 0, rpOuts = 0, rpER = 0, relievers = 0, ties = 0;
  for (const b of boxes) {
    games++;
    if (b.innings > 9) extra++;
    if (b.tie) ties++;
    for (const side of [b.home, b.away]) {
      for (const l of side.batters) addInto(bat, { pa: l.pa, ab: l.ab, h: l.h, d2: l.d2, d3: l.d3, hr: l.hr, r: l.r, rbi: l.rbi, bb: l.bb, so: l.so, sb: l.sb, hbp: l.hbp || 0, sf: l.sf || 0, gidp: l.gidp || 0, cs: l.cs || 0 });
      for (const l of side.pitchers) addInto(pit, { outs: l.outs, h: l.h, er: l.er, r: l.r, bb: l.bb, so: l.so, hr: l.hr, sv: l.sv ? 1 : 0, hld: l.hld ? 1 : 0, bs: l.bs ? 1 : 0 });
      const sp = side.pitchers[0];
      spOuts += sp.outs; spER += sp.er;
      for (const l of side.pitchers.slice(1)) { rpOuts += l.outs; rpER += l.er; relievers++; }
      if (side.pitchers.length === 1 && sp.outs >= 27) cg++;
      if (side.runs >= 10) tens++;
    }
    if (b.home.runs === 0 || b.away.runs === 0) shutout++;
    if (Math.abs(b.home.runs - b.away.runs) >= 8) blowout++;
    // 이닝별 점수로 역전·끝내기 판정
    const A = b.away.line.map(Number), H = b.home.line.map(x => Number(x) || 0);
    let a = 0, h = 0, awayLed = false, homeLed = false;
    for (let i = 0; i < A.length; i++) {
      a += A[i] || 0; if (a > h) awayLed = true; else if (h > a) homeLed = true;
      if (i < H.length) { const before = h; h += H[i]; if (h > a) homeLed = true; else if (a > h) awayLed = true;
        if (i >= 8 && i === H.length - 1 && b.home.runs > b.away.runs && before <= a) walkoff++; }
    }
    if ((b.home.runs > b.away.runs && awayLed) || (b.away.runs > b.home.runs && homeLed)) comeback++;
  }
  const tg = games * 2;
  return {
    games, rpg: r2((bat.r) / tg), avg: r3(avg(bat)), obp: r3(obp(bat)), slg: r3(slg(bat)), ops: r3(obp(bat) + slg(bat)),
    hrPg: r2(bat.hr / tg), d2Pg: r2(bat.d2 / tg), d3Pg: r2(bat.d3 / tg), bbPct: r3(bat.bb / bat.pa), kPct: r3(bat.so / bat.pa), sbPg: r2(bat.sb / tg), gidpPg: r2(bat.gidp / tg),
    era: r2(era(pit)), whip: r2(whip(pit)), k9: r2(pit.so * 27 / pit.outs), bb9: r2(pit.bb * 27 / pit.outs), hr9: r2(pit.hr * 27 / pit.outs), h9: r2(pit.h * 27 / pit.outs),
    svPg: r2(pit.sv / games), hldPg: r2(pit.hld / games), bsPg: r2(pit.bs / games),
    spIP: r2(spOuts / tg / 3), spERA: r2(spER * 27 / spOuts), rpERA: r2(rpER * 27 / rpOuts), rpPerTeamGame: r2(relievers / tg),
    extraPct: r3(extra / games), tiePct: r3(ties / games), shutoutPct: r3(shutout / games), cgPct: r3(cg / tg), walkoffPct: r3(walkoff / games),
    blowout8Pct: r3(blowout / games), team10Pct: r3(tens / tg), comebackPct: r3(comeback / games)
  };
}

function lifeMetrics(s, year) {
  const act = Object.values(s.players).filter(p => p.teamId && !p.retired);
  const retiredNow = Object.values(s.players).filter(p => p.retired && p.retiredYear === year);
  const byAge = {};
  for (const p of act) { const k = Math.min(40, Math.max(18, p.age)); (byAge[k] ||= []).push(p.ovr); }
  const curve = Object.entries(byAge).map(([a, v]) => [Number(a), mean(v), v.length]).filter(x => x[2] >= 8);
  const peak = curve.sort((x, y) => y[1] - x[1])[0];
  return {
    active: act.length, meanAge: r2(mean(act.map(p => p.age))), ovr70: act.filter(p => p.ovr >= 70).length, topOvr: Math.round(Math.max(...act.map(p => p.ovr))),
    peakAge: peak ? peak[0] : null, retired: retiredNow.length, retAgeMean: r2(mean(retiredNow.map(p => p.age))),
    retAgeMin: retiredNow.length ? Math.min(...retiredNow.map(p => p.age)) : null, retAgeMax: retiredNow.length ? Math.max(...retiredNow.map(p => p.age)) : null,
    retAge34plus: retiredNow.filter(p => p.age >= 34).length, foreign: act.filter(p => p.foreign).length,
    injured: act.filter(p => p.injury).length
  };
}

function marketMetrics(s, year) {
  const tx = (s.transactions || []).filter(x => x.year === year);
  const c = k => tx.filter(x => x.type === k).length;
  const dh = s.draftHistory?.[year];
  const types = {};
  let dupPick = 0;
  if (dh) { const seen = new Set(); for (const p of dh.picks) { if (!p.aid) continue; if (seen.has(p.aid)) dupPick++; seen.add(p.aid); types[p.type || '?'] = (types[p.type || '?'] || 0) + 1; } }
  const tradeTeams = {};
  for (const x of tx.filter(x => x.type === 'trade')) { tradeTeams[x.teamId] = 1; tradeTeams[x.otherTeamId] = 1; }
  return {
    faDeclare: c('fa-declare'), faSign: c('fa-sign'), trade: c('trade'), tradeTeams: Object.keys(tradeTeams).filter(k => k !== 'null').length, foreignSign: c('foreign-sign'), freeSign: c('free-sign'),
    release: c('release'), waiver: c('waiver'), claim: c('claim'), nonTender: c('non-tender'), renew: c('renew'),
    drafted: dh ? dh.picks.filter(p => p.aid).length : 0, draftTypes: types, dupPick
  };
}

// 선수 id에는 생성 시각이 들어가므로(engines/player.js newPlayerId) 재현성 비교 때는
// 생성 순서 기반 번호로 바꾸고, 생성·저장 시각 필드는 뺀다.
function canonicalJson(s) {
  const map = new Map();
  for (const id of [...Object.keys(s.players), ...Object.keys(s.amateurs || {})]) if (!map.has(id)) map.set(id, `#${map.size}`);
  return serialize(s).json.replace(/\bp[0-9a-z]{5,}\b/g, m => map.get(m) ?? m).replace(/"(createdAt|savedAt)":"[^"]*"/g, '');
}

function runSeed(seed, seasons, { onSeason } = {}) {
  const s = createNewGame({ seed, userTeamId: arg('--team', 'TWI') });
  if (!USER) s.settings.autoGM = true;
  const rows = [];
  const issues = [];
  const seasonTotals = {}; // year → 시즌 종료 시점 리그 합계(기록 보존 검사용)
  const hashes = [];
  const minRoster = ruleValue((s.rules?.development || DEFAULT_RULES.development).emergencyRosterMin);
  let mgrAtStart = Object.fromEntries(s.teams.map(t => [t.id, t.club?.staff.find(x => x.role === 'manager')?.id || null]));
  for (let y = 0; y < seasons; y++) {
    const t0 = Date.now();
    let guard = 0;
    while (s.phase === 'regular' && guard++ < 400) {
      const before = s.dayIndex;
      simDay(s);
      if (s.phase === 'regular' && s.dayIndex !== before + 1) issues.push({ year: s.year, code: 'day-skip', msg: `${before}→${s.dayIndex}` });
    }
    const gm = gameMetrics(s);
    const mid = checkIntegrity(s);
    for (const x of mid) issues.push({ year: s.year, when: 'regular-end', ...x });
    const st = standings(s);
    let g = 0;
    while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
    if (s.phase !== 'offseason') { issues.push({ year: s.year, code: 'postseason-stuck', msg: s.phase }); break; }
    const year = s.year;
    for (const x of checkCareerMatchesSeason(s)) issues.push({ year, when: 'season-end', ...x });
    for (const x of checkIntegrity(s)) issues.push({ year, when: 'season-end', ...x });
    // 리그 합계 기록(나중에 커리어 합과 비교)
    let hr = 0, h = 0, so = 0, outs = 0;
    for (const v of Object.values(s.seasonStats)) { hr += v.bat.hr; h += v.bat.h; so += v.pit.so; outs += v.pit.outs; }
    seasonTotals[year] = { hr, h, so, outs };
    const hist = s.history.seasons.at(-1);
    const teams = s.teams.map(t => {
      const pr = profitOf(t, year);
      const fs = financeSummary(s, t.id, year);
      const loans = (t.club?.loans || []).reduce((a, l) => a + (l.balance ?? l.amount ?? 0), 0);
      const r = st.find(x => x.team.id === t.id);
      return { id: t.id, rank: r.rank, pct: r3(r.pct), rs: r.rs, ra: r.ra, strategy: t.strategy, cash: Math.round(t.club?.cash ?? 0), income: Math.round(pr.income), expense: Math.round(pr.expense), net: Math.round(pr.net), loans: Math.round(loans), payroll: Math.round((t.club?.books?.[year]?.out?.salary || 0) + (t.club?.books?.[year]?.out?.foreign || 0)), ownerReturn: Math.round(t.club?.books?.[year + 1]?.flow?.ownerReturn || t.club?.books?.[year]?.flow?.ownerReturn || 0), budget: Math.round(fs.budget), roster: t.roster.length, manager: t.club?.staff.find(x => x.role === 'manager')?.id || null, trust: t.club?.owner?.trust ?? null };
    });
    const life = lifeMetrics(s, year);
    // 오프시즌·다음 시즌
    const shortBefore = s.teams.reduce((a, t) => a + Math.max(0, minRoster - t.roster.length), 0);
    startNextSeason(s);
    const mk = marketMetrics(s, year);
    const after = checkIntegrity(s);
    for (const x of after) issues.push({ year: s.year, when: 'new-season', ...x });
    // 감독 교체: 이전 시즌 감독과 비교
    const mgrNow = Object.fromEntries(s.teams.map(t => [t.id, t.club?.staff.find(x => x.role === 'manager')?.id || null]));
    const mgrChanges = s.teams.filter(t => mgrNow[t.id] !== mgrAtStart[t.id]).length; // 시즌 개막 기준 감독이 바뀐 구단 수(시즌 중·오프시즌 포함)
    mgrAtStart = mgrNow;
    const row = {
      year, champion: hist?.champion, regular: hist?.regularChampion || st[0].team.id, ms: Date.now() - t0,
      pctSd: r3(sd(st.map(r => r.pct))), pctMax: r3(st[0].pct), pctMin: r3(st.at(-1).pct),
      ...gm, life, market: { ...mk, mgrChanges, emergencyFill: shortBefore }, teams,
      players: Object.keys(s.players).length, amateurs: Object.keys(s.amateurs || {}).length, people: Object.keys(s.people || {}).length
    };
    rows.push(row);
    if (REPRO || onSeason) hashes.push(hash(canonicalJson(s)));
    // 10시즌마다 세이브 파일로 내보냈다 다시 불러와 같은지
    if ((y + 1) % 10 === 0) {
      // 값 비교(객체 키 순서는 무시: 은퇴 선수 기록 압축 복원 시 키 순서만 바뀔 수 있음)
      const diff = firstDiff(JSON.parse(serialize(s).json), JSON.parse(serialize(importState(exportState(s))).json));
      if (diff) issues.push({ year: s.year, code: 'save-roundtrip', msg: `세이브 왕복 후 값이 다름: ${diff}` });
    }
    onSeason && onSeason(row, s);
  }
  // 은퇴·압축 이후에도 연도별 리그 합계 = 선수 커리어 합
  const ct = careerLeagueTotals(s);
  for (const [y, t] of Object.entries(seasonTotals)) for (const k of ['hr', 'h', 'so', 'outs']) if ((ct[y]?.[k] || 0) !== t[k]) issues.push({ year: Number(y), code: 'career-total', msg: `${y} ${k} 시즌 ${t[k]} ≠ 커리어 합 ${ct[y]?.[k]}` });
  const size = serialize(s).json.length;
  return { seed, rows, issues, hashes, size, final: s };
}

const all = [];
for (const seed of SEEDS) {
  const t0 = Date.now();
  const r = runSeed(seed, SEASONS, { onSeason: row => process.stdout.write(`\r시드 ${seed} · ${row.year} 완료 (${row.ms}ms)   `) });
  process.stdout.write('\n');
  const champs = {};
  for (const row of r.rows) champs[row.champion] = (champs[row.champion] || 0) + 1;
  console.log(`시드 ${seed}: ${r.rows.length}시즌 ${((Date.now() - t0) / 1000).toFixed(0)}초 · 세이브 크기 ${(r.size / 1e6).toFixed(1)}MB · 문제 ${r.issues.length}건 · 우승 ${JSON.stringify(champs)}`);
  const byCode = {};
  for (const x of r.issues) (byCode[x.code] ||= []).push(x);
  for (const [code, list] of Object.entries(byCode)) { console.log(`  ! ${code} ${list.length}건`); for (const x of list.slice(0, 3)) console.log('     ', x.year, x.when || '', x.msg); }
  if (DUMP) writeFileSync(`${DUMP}/state-${seed}.json`, serialize(r.final).json);
  all.push({ seed, rows: r.rows, issues: r.issues, hashes: r.hashes, size: r.size });
}
if (REPRO) {
  const seed = SEEDS[0];
  const again = runSeed(seed, SEASONS);
  const same = again.hashes.every((h, i) => h === all[0].hashes[i]);
  console.log(`재현성(시드 ${seed}, ${SEASONS}시즌): ${same ? '시즌마다 상태 해시 동일' : '불일치'}`);
  all.repro = { seed, same, a: all[0].hashes, b: again.hashes };
}
// 요약
const flat = all.flatMap(x => x.rows);
const keys = ['rpg', 'avg', 'obp', 'slg', 'ops', 'hrPg', 'd2Pg', 'd3Pg', 'bbPct', 'kPct', 'sbPg', 'gidpPg', 'era', 'whip', 'k9', 'bb9', 'hr9', 'svPg', 'hldPg', 'bsPg', 'spIP', 'spERA', 'rpERA', 'rpPerTeamGame', 'extraPct', 'tiePct', 'shutoutPct', 'cgPct', 'walkoffPct', 'blowout8Pct', 'comebackPct', 'pctSd'];
const summary = {};
for (const k of keys) { const v = flat.map(r => r[k]); summary[k] = { mean: r3(mean(v)), min: r3(Math.min(...v)), max: r3(Math.max(...v)), first5: r3(mean(flat.filter(r => r.year < 2032).map(r => r[k]))), last5: r3(mean(flat.filter(r => r.year >= 2027 + SEASONS - 5).map(r => r[k]))) }; }
console.table(summary);
if (OUT) writeFileSync(OUT, JSON.stringify({ seeds: SEEDS, seasons: SEASONS, autoGM: !USER, runs: all.map(x => ({ seed: x.seed, issues: x.issues, rows: x.rows, size: x.size })), repro: all.repro || null, summary }, null, 0));
const totalIssues = all.reduce((a, x) => a + x.issues.length, 0);
console.log(totalIssues ? `무결성 문제 ${totalIssues}건` : '무결성 문제 없음');
process.exit(totalIssues ? 1 : 0);
