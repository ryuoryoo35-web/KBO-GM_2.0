// v0.7 리그 역사 영구 보관: 이적·계약 역사 · 연도별 기록 · 명예의 전당 · 은퇴 데이터 압축
// - 모든 기록은 state.history 아래에 쌓이고 개수 제한 없이 유지된다(활동 로그 state.transactions 는 최근 3,000건만).
// - 기록에는 당시 이름·구단·나이·능력을 함께 남겨, 선수 데이터가 압축된 뒤에도 그대로 읽을 수 있다.
// - 명예의 전당 투표는 난수 대신 해시로 결정한다(같은 세이브면 같은 결과).
import { h01, hnorm } from '../engines/tactics.js';
import { addInto } from './stats.js';
import { emptyBatStats, emptyPitStats, stableKey } from '../engines/player.js';

/** 명예의 전당 규칙(게임 기본값 — KBO 공식 명예의 전당 규정이 아님) */
export const HOF_RULES = {
  waitYears: 3,       // 은퇴 후 3시즌이 지나야 후보
  minSeasons: 8,      // 1군 8시즌 이상(MVP 수상자는 예외)
  ballotYears: 10,    // 후보 자격 최대 10회
  induct: 75,         // 득표율 75% 이상 헌액
  drop: 5,            // 5% 미만이면 후보 제외
  maxPerYear: 3,      // 한 해 최대 헌액 인원(선수 부문)
  mgrMinSeasons: 5,   // 감독 부문: 감독 5시즌 이상
  mgrWait: 1,         // 감독 부문: 은퇴 다음 해부터
  center: 200,        // 선수 점수 200 = 기본 득표율 50% (12시즌 시뮬레이션 기준 상위 약 5% 경력)
  mgrCenter: 170,     // 감독 점수 170 = 50% (한국시리즈 우승 3회 + 포스트시즌 다수 수준)
  minScore: 90        // 이 점수 미만은 후보 명단에 올리지 않음(득표 5% 미만 예상)
};
/** 대형 계약 기준: 총액 30억(300,000만원) 이상 또는 4년 이상 */
export const BIG_CONTRACT = { total: 300000, years: 4 };
export const MOVE_KO = { fa: 'FA 계약', foreign: '외국인 계약', free: '자유계약 영입', extension: '다년 재계약', trade: '트레이드' };

export function ensureHistory(state) {
  const h = (state.history ||= { seasons: [], retired: [] });
  h.seasons ||= []; h.retired ||= [];
  h.moves ||= [];
  h.hof ||= { members: [], ballot: {}, votes: {} };
  h.hof.members ||= []; h.hof.ballot ||= {}; h.hof.votes ||= {};
  return h;
}

const teamShort = (state, id) => state.teams.find(t => t.id === id)?.short || id || null;
const dateOf = state => (state.phase === 'regular' ? state.schedule?.[state.dayIndex]?.date || null : state.phase === 'offseason' ? `${state.year} 오프시즌` : null);
const snap = (state, id) => { const p = state.players[id]; return p ? { id, name: p.name, pos: p.pos, age: p.age, ovr: p.ovr, foreign: !!p.foreign } : { id, name: id }; };

// ---------------- 이적·계약 역사 ----------------
/**
 * 이적·계약 기록(영구). kind: fa · foreign · free · extension · trade
 * FA·외국인은 모두, 자유계약·다년 재계약은 대형 계약일 때만 기록한다. 트레이드는 모두.
 */
export function recordMove(state, kind, d) {
  const h = ensureHistory(state);
  const big = d.total != null && (d.total >= BIG_CONTRACT.total || (d.years || 0) >= BIG_CONTRACT.years);
  if ((kind === 'free' || kind === 'extension') && !big) return null;
  const rec = { id: `M${h.moves.length + 1}`, year: state.year, date: dateOf(state), kind, big: kind === 'trade' ? false : big, teamId: d.teamId || null, teamShort: teamShort(state, d.teamId) };
  if (kind === 'trade') {
    const side = ids => (ids || []).map(id => snap(state, id));
    rec.otherTeamId = d.otherTeamId; rec.otherShort = teamShort(state, d.otherTeamId);
    rec.aGives = side(d.aGives); rec.bGives = side(d.bGives);
    if (d.aPicks?.length) rec.aPicks = d.aPicks.slice();
    if (d.bPicks?.length) rec.bPicks = d.bPicks.slice();
    // 대형 트레이드: 오간 선수 중 OVR 65 이상이 있거나, 양쪽 합계 4명 이상
    const all = [...rec.aGives, ...rec.bGives];
    rec.big = all.some(x => (x.ovr || 0) >= 65) || all.length >= 4;
    rec.tradeId = d.tradeId || null;
  } else {
    Object.assign(rec, { player: snap(state, d.pid), fromTeamId: d.fromTeamId || null, fromShort: teamShort(state, d.fromTeamId), years: d.years || 1, total: Math.round(d.total || 0), aav: Math.round(d.aav || 0), bonus: Math.round(d.bonus || 0) });
    if (d.grade) rec.grade = d.grade;
    if (d.usd) rec.usd = d.usd;
  }
  h.moves.push(rec);
  return rec;
}

// ---------------- 시즌 요약(연도별 기록실) ----------------
/** 시즌 마감 때 history.seasons 항목에 정규시즌 1위·우승 감독·준우승·수상자 이름을 더한다 */
export function enrichSeason(state, entry) {
  const mgrOf = teamId => {
    const t = state.teams.find(x => x.id === teamId);
    const e = t?.club?.staff?.find(s => s.role === 'manager');
    const p = e && state.people?.[e.id];
    return p ? { id: p.id, name: p.name, interim: !!e.interim } : null;
  };
  const first = entry.standings?.[0];
  entry.regularChampion = first?.teamId || null;
  entry.regularRecord = first ? { w: first.w, l: first.l, t: first.t } : null;
  entry.regManager = mgrOf(entry.regularChampion);
  entry.champManager = entry.champion ? mgrOf(entry.champion) : null;
  const ks = state.postseason?.series?.at(-1);
  entry.runnerUp = ks && entry.champion ? (ks.high === entry.champion ? ks.low : ks.high) : null;
  const ids = new Set([entry.awards?.mvp, entry.awards?.roy, ...Object.values(entry.awards?.goldenGlove || {}).flat(), ...Object.values(entry.awards?.titles || {})].filter(Boolean));
  entry.names = Object.fromEntries([...ids].map(id => [id, state.players[id]?.name || id]));
  entry.awardTeams = Object.fromEntries([...ids].map(id => [id, state.players[id]?.teamId || null]));
  return entry;
}
/** 이전 버전 시즌 기록 보충(세이브 변환): 정규시즌 1위·이름. 감독은 v0.6 평가 기록(mgrEvals)이 있으면 그것으로 */
export function backfillSeason(state, entry) {
  if (entry.regularChampion !== undefined && entry.names) return entry;
  const first = entry.standings?.[0];
  entry.regularChampion = first?.teamId || null;
  entry.regularRecord = first ? { w: first.w, l: first.l, t: first.t } : null;
  const mgr = teamId => { const ev = state.teams.find(t => t.id === teamId)?.mgrEvals?.find(e => e.year === entry.year); const p = ev && state.people?.[ev.manager]; return p ? { id: p.id, name: p.name } : null; };
  entry.regManager ??= mgr(entry.regularChampion);
  entry.champManager ??= entry.champion ? mgr(entry.champion) : null;
  const ks = entry.postseason?.at?.(-1);
  entry.runnerUp ??= ks && entry.champion ? (ks.high === entry.champion ? ks.low : ks.high) : null;
  const ids = new Set([entry.awards?.mvp, entry.awards?.roy, ...Object.values(entry.awards?.goldenGlove || {}).flat(), ...Object.values(entry.awards?.titles || {})].filter(Boolean));
  entry.names ||= Object.fromEntries([...ids].map(id => [id, state.players[id]?.name || id]));
  entry.awardTeams ||= {};
  return entry;
}

/** 연도별 기록실 행 */
export function yearlyRecords(state) {
  return (state.history?.seasons || []).map(h => ({
    year: h.year, champion: h.champion, runnerUp: h.runnerUp ?? null, regularChampion: h.regularChampion ?? h.standings?.[0]?.teamId ?? null,
    regularRecord: h.regularRecord ?? null, champManager: h.champManager ?? null, regManager: h.regManager ?? null,
    mvp: h.awards?.mvp ? { id: h.awards.mvp, name: h.names?.[h.awards.mvp] || state.players[h.awards.mvp]?.name } : null,
    roy: h.awards?.roy ? { id: h.awards.roy, name: h.names?.[h.awards.roy] || state.players[h.awards.roy]?.name } : null
  }));
}
/** 구단별 우승(한국시리즈·정규시즌 1위) 횟수 */
export function teamTitleCounts(state) {
  const out = Object.fromEntries(state.teams.map(t => [t.id, { ks: 0, regular: 0, ksYears: [], regYears: [] }]));
  for (const r of yearlyRecords(state)) {
    if (r.champion && out[r.champion]) { out[r.champion].ks++; out[r.champion].ksYears.push(r.year); }
    if (r.regularChampion && out[r.regularChampion]) { out[r.regularChampion].regular++; out[r.regularChampion].regYears.push(r.year); }
  }
  return out;
}
const TITLE_KO = { avg: '타율', hr: '홈런', rbi: '타점', h: '안타', r: '득점', sb: '도루', obp: '출루율', slg: '장타율', era: '평균자책점', w: '다승', so: '탈삼진', sv: '세이브', hld: '홀드' };
/** 선수별 수상 경력(MVP·신인왕·골든글러브·개인 타이틀) */
export function playerAwardHistory(state) {
  const by = {};
  const add = (id, year, label, kind, name) => { const e = (by[id] ||= { id, name: state.players[id]?.name || name || id, mvp: 0, roy: 0, gg: 0, titles: 0, list: [] }); e.list.push({ year, label }); e[kind]++; };
  for (const h of state.history?.seasons || []) {
    const a = h.awards || {};
    const nm = id => h.names?.[id];
    if (a.mvp) add(a.mvp, h.year, 'MVP', 'mvp', nm(a.mvp));
    if (a.roy) add(a.roy, h.year, '신인왕', 'roy', nm(a.roy));
    for (const [pos, list] of Object.entries(a.goldenGlove || {})) for (const id of list) add(id, h.year, `골든글러브(${pos})`, 'gg', nm(id));
    for (const [k, id] of Object.entries(a.titles || {})) if (id) add(id, h.year, `${TITLE_KO[k] || k} 1위`, 'titles', nm(id));
  }
  return Object.values(by).sort((x, y) => (y.mvp * 10 + y.gg * 2 + y.titles + y.roy * 2) - (x.mvp * 10 + x.gg * 2 + x.titles + x.roy * 2));
}
/** 감독별 우승 경력(한국시리즈·정규시즌 1위·포스트시즌 진출·통산 승패) — 지도자 경력(영구 ID)에서 집계 */
export function managerHistory(state) {
  const out = [];
  for (const p of Object.values(state.people || {})) {
    const seasons = p.career.filter(c => c.role === 'manager' && c.w != null);
    if (!seasons.length) continue;
    const w = seasons.reduce((a, c) => a + c.w, 0), l = seasons.reduce((a, c) => a + c.l, 0);
    out.push({
      id: p.id, name: p.name, status: p.status, seasons: seasons.length, w, l,
      ks: seasons.filter(c => c.champ).map(c => c.year), regular: seasons.filter(c => c.rank === 1).map(c => c.year), ps: seasons.filter(c => c.ps).length,
      teams: [...new Set(seasons.map(c => c.teamId))]
    });
  }
  return out.sort((a, b) => b.ks.length - a.ks.length || b.w - a.w);
}

// ---------------- 통산 기록 ----------------
export function careerTotals(p) {
  const bat = emptyBatStats(), pit = emptyPitStats();
  for (const c of p.career || []) { if (c.bat) addInto(bat, c.bat); if (c.pit) addInto(pit, c.pit); }
  return { bat, pit, seasons: new Set((p.career || []).filter(c => (c.bat?.g || 0) + (c.pit?.g || 0) > 0).map(c => c.year)).size, teams: [...new Set((p.career || []).map(c => c.teamId).filter(Boolean))] };
}

// ---------------- 명예의 전당 ----------------
function awardCounts(state) {
  const m = {};
  for (const e of playerAwardHistory(state)) m[e.id] = e;
  return m;
}
/** 선수 명예의 전당 점수: 통산 기록 + 수상(게임 기준값) */
export function hofScore(state, p, awards = awardCounts(state)) {
  const { bat, pit, seasons } = careerTotals(p);
  const a = awards[p.id] || { mvp: 0, roy: 0, gg: 0, titles: 0 };
  const champs = (state.history?.seasons || []).filter(h => h.champion && (p.career || []).some(c => c.year === h.year && c.teamId === h.champion)).length;
  const ip = pit.outs / 3;
  const hitPts = bat.h * 0.045 + bat.hr * 0.22 + bat.rbi * 0.02 + bat.r * 0.02 + bat.sb * 0.03 + (bat.pa >= 3000 ? Math.max(0, ((bat.h + bat.bb + bat.hbp) / Math.max(1, bat.pa) - 0.33)) * bat.pa * 0.05 : 0);
  const pitPts = pit.w * 0.75 + pit.sv * 0.32 + pit.hld * 0.12 + pit.so * 0.022 + (ip >= 600 ? Math.max(0, 4.6 - (pit.er * 9) / Math.max(1, ip)) * ip * 0.012 : 0);
  const awardPts = a.mvp * 14 + a.gg * 3 + a.titles * 2 + a.roy * 2 + champs * 1.5;
  return { score: Math.round((hitPts + pitPts + awardPts) * 10) / 10, seasons, bat, pit, awards: a, champs };
}
/** 감독 명예의 전당 점수 */
export function hofManagerScore(m) {
  const pct = m.w / Math.max(1, m.w + m.l);
  return Math.round((m.ks.length * 22 + m.regular.length * 6 + m.ps * 3 + m.w * 0.06 + Math.max(0, pct - 0.5) * m.seasons * 40) * 10) / 10;
}
/** 득표율: 점수(선수 200점·감독 170점 = 약 50%) + 기자단 판단 차이(해시) + 후보 기간 누적 지지 */
// v0.9: 선수 id에는 생성 시각이 들어가므로 해시 키는 stableKey(결정적)를 쓴다
function votePct(id, year, score, yearsOn, center = HOF_RULES.center) {
  const base = 100 / (1 + Math.exp(-(score - center) / 20));
  return Math.round(Math.max(0, Math.min(100, base + hnorm('hof', id, year) * 4 + Math.min(10, (yearsOn - 1) * 1.6))) * 10) / 10;
}

/** 오프시즌 명예의 전당 투표(시즌 마감 직후). 선수 부문 + 감독 부문. 결과는 history.hof 에 영구 보관 */
export function hofVote(state, rules = HOF_RULES) {
  const h = ensureHistory(state);
  const year = state.year;
  if (h.hof.votes[year]) return h.hof.votes[year];
  const members = new Set(h.hof.members.map(m => m.id));
  const awards = awardCounts(state);
  // 새 후보: 은퇴 후 대기 기간이 지난 선수
  for (const r of h.retired) {
    if (members.has(r.id) || h.hof.ballot[r.id] || r.hofChecked) continue;
    if (year - r.year < rules.waitYears) continue;
    r.hofChecked = true;
    const p = state.players[r.id];
    if (!p) continue;
    const sc = hofScore(state, p, awards);
    if (sc.seasons < rules.minSeasons && !sc.awards.mvp) continue;
    if (sc.score < rules.minScore) continue; // 득표 가능성이 없는 선수는 후보 명단에 올리지 않음(5% 미만)
    h.hof.ballot[r.id] = { id: r.id, kind: 'player', name: p.name, pos: p.pos, firstYear: year, history: [] };
  }
  // 감독 부문 후보
  for (const m of managerHistory(state)) {
    const p = state.people[m.id];
    if (members.has(m.id) || h.hof.ballot[m.id] || p.hofChecked || p.status !== 'retired') continue;
    if (year - (p.retiredYear ?? year) < rules.mgrWait || m.seasons < rules.mgrMinSeasons) continue;
    p.hofChecked = true;
    h.hof.ballot[m.id] = { id: m.id, kind: 'manager', name: p.name, firstYear: year, history: [] };
  }
  const result = [];
  const mh = Object.fromEntries(managerHistory(state).map(m => [m.id, m]));
  for (const b of Object.values(h.hof.ballot)) {
    const yearsOn = b.history.length + 1;
    const score = b.kind === 'player' ? hofScore(state, state.players[b.id], awards).score : hofManagerScore(mh[b.id] || { ks: [], regular: [], ps: 0, w: 0, l: 0, seasons: 0 });
    const pct = votePct(b.kind === 'player' && state.players[b.id] ? stableKey(state.players[b.id]) : b.id, year, score, yearsOn, b.kind === 'manager' ? rules.mgrCenter : rules.center);
    b.history.push({ year, pct });
    result.push({ id: b.id, kind: b.kind, name: b.name, pos: b.pos || null, score, pct, yearsOn });
  }
  // 헌액: 75% 이상, 선수 부문은 득표율 순으로 한 해 최대 인원
  result.sort((a, b) => b.pct - a.pct);
  let nPlayers = 0;
  for (const r of result) {
    const ok = r.pct >= rules.induct && (r.kind === 'manager' || nPlayers < rules.maxPerYear);
    if (ok) {
      if (r.kind === 'player') nPlayers++;
      r.inducted = true;
      const p = r.kind === 'player' ? state.players[r.id] : state.people[r.id];
      const tot = r.kind === 'player' ? careerTotals(p) : null;
      h.hof.members.push({ id: r.id, kind: r.kind, name: r.name, pos: r.pos, year, pct: r.pct, ballots: r.yearsOn, score: r.score, teams: r.kind === 'player' ? tot.teams : (mh[r.id]?.teams || []) });
      if (p) p.hof = { year, pct: r.pct };
      delete h.hof.ballot[r.id];
    } else if (r.pct < rules.drop || r.yearsOn >= rules.ballotYears) {
      r.dropped = true;
      delete h.hof.ballot[r.id];
    }
  }
  h.hof.votes[year] = result;
  return result;
}

// ---------------- 은퇴 선수 · 만료 계약 압축 ----------------
/** 은퇴 선수에게 더 이상 쓰이지 않는 데이터(성장·훈련·컨디션·협상 성향 등) */
const RETIRED_DROP = ['lastDev', 'devHistory', 'prefs', 'play', 'growth', 'potRatings', 'training', 'intensity', 'focusDev', 'usage', 'recentGames', 'reinjury', 'injury', 'fatigue', 'condition', 'form', 'rel', 'morale', 'satisfaction', 'talkDay', 'complaintYear', 'conversion', 'adapt', 'lastTradedDay', 'seasonInjDays', 'scouting', 'negotiation'];
/**
 * 은퇴 다음 시즌부터 선수 데이터 압축: 통산·시즌 기록·수상·소속 이력·신상·최종 능력치는 그대로 두고 성장·컨디션 데이터만 지운다.
 * 2시즌 전에 끝난 계약은 연도별 지급 내역을 합계로 바꾸고 계약 이력은 처음·끝만 남긴다(금액·기간·상태는 유지).
 */
export function compactArchive(state) {
  const year = state.year;
  let players = 0, contracts = 0;
  for (const p of Object.values(state.players)) {
    if (!p.retired || p.archived || (p.retiredYear ?? year) >= year) continue;
    for (const k of RETIRED_DROP) delete p[k];
    if (p.injuryHistory?.length > 8) p.injuryHistory = p.injuryHistory.slice(0, 8);
    p.archived = true; players++;
  }
  for (const c of Object.values(state.contracts || {})) {
    if (c.archived || c.status === 'active' || c.closedYear == null || c.closedYear > year - 2) continue;
    const sum = o => Object.values(o || {}).reduce((a, v) => a + (v || 0), 0);
    c.paidTotal = Math.round(sum(c.paid)); c.optionsTotal = Math.round(sum(c.optionsPaid));
    c.endNote = c.history?.at(-1)?.event || null;
    // 지난 계약 목록에 쓰는 값(구단·유형·기간·총액·상태·지급 합계)만 남김. 진행 중 계약 처리(지급·정산)는 status 'active'만 보므로 영향 없음
    for (const k of ['paid', 'optionsPaid', 'history', 'salaryByYear', 'guaranteed', 'signedDate', 'incentives', 'options']) delete c[k];
    if (c.usd == null) delete c.usd;
    c.archived = true; contracts++;
  }
  return { players, contracts };
}

/** 시즌 마감 시 역사 처리(finalizeSeason 에서 은퇴 처리 뒤 호출) */
export function historyOffseason(state) {
  ensureHistory(state);
  hofVote(state);
  compactArchive(state);
}

export { h01 };
