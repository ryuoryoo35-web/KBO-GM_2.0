// v0.9: 게임 상태 무결성 검사 (읽기 전용 — 상태를 바꾸지 않는다)
// 장기 시뮬레이션 스크립트·테스트·저장 전 점검에서 같은 규칙을 쓴다.
// 반환: [{ code, msg }] (문제 없으면 빈 배열)
import { addInto } from './stats.js';
import { emptyBatStats, emptyPitStats } from '../engines/player.js';

const KEYS_BAT = ['pa', 'ab', 'h', 'hr', 'r', 'rbi', 'bb', 'so', 'sb'];
const KEYS_PIT = ['outs', 'h', 'er', 'r', 'bb', 'so', 'w', 'l', 'sv', 'hld'];

export function checkIntegrity(state, { limit = 50 } = {}) {
  const out = [];
  const add = (code, msg) => { if (out.length < limit) out.push({ code, msg }); };
  const P = state.players || {};
  // 1. 구단 ID 중복
  const tids = state.teams.map(t => t.id);
  if (new Set(tids).size !== tids.length) add('team-dup', '구단 ID 중복');
  // 2. 선수 ID = 키, 로스터 중복·복수 구단 소속·소속 불일치·은퇴 선수 등록
  for (const [k, p] of Object.entries(P)) if (p.id !== k) add('pid-key', `선수 키와 ID 불일치 ${k}`);
  const owner = {};
  for (const t of state.teams) {
    const seen = new Set();
    // 소속 = 등록 선수(roster) + 육성 선수(devRoster) + 입단 예정(incoming: 계약했지만 다음 시즌 합류)
    for (const id of [...t.roster, ...(t.devRoster || []), ...(t.incoming || [])]) {
      const p = P[id];
      if (!p) { add('roster-missing', `${t.id} 로스터에 없는 선수 ${id}`); continue; }
      if (seen.has(id)) add('roster-dup', `${t.id} 로스터에 ${p.name} 중복`);
      seen.add(id);
      if (owner[id]) add('multi-team', `${p.name}(${id}) 이(가) ${owner[id]}·${t.id} 두 구단에 등록`);
      owner[id] = t.id;
      if (p.teamId !== t.id) add('team-mismatch', `${p.name} 소속 ${p.teamId} ≠ 로스터 ${t.id}`);
      if (p.retired) add('retired-on-roster', `은퇴 선수 ${p.name}이(가) ${t.id} 로스터에 있음`);
    }
  }
  for (const p of Object.values(P)) if (p.teamId && !p.retired && owner[p.id] !== p.teamId) add('orphan', `${p.name} 소속 ${p.teamId} 이지만 로스터에 없음`);
  // 3. 계약: 현역 소속 선수의 진행 중 계약 = 소속 구단
  if (state.contracts) {
    for (const p of Object.values(P)) {
      if (!p.teamId || p.retired) continue;
      const c = p.contractId ? state.contracts[p.contractId] : null;
      if (!c) { add('no-contract', `${p.name}(${p.teamId}) 계약 없음`); continue; }
      if (c.playerId !== p.id) add('contract-player', `${p.name} 계약 선수 불일치`);
      if (c.status === 'active' && c.teamId !== p.teamId) add('contract-team', `${p.name} 계약 구단 ${c.teamId} ≠ 소속 ${p.teamId}`);
    }
    const activeBy = {};
    for (const c of Object.values(state.contracts)) if (c.status === 'active') { (activeBy[c.playerId] ||= []).push(c.id); }
    for (const [pid, list] of Object.entries(activeBy)) if (list.length > 1) add('contract-multi', `${P[pid]?.name || pid} 진행 중 계약 ${list.length}개`);
    for (const p of Object.values(P)) if (p.retired && activeBy[p.id]) add('retired-contract', `은퇴 선수 ${p.name}의 계약이 진행 중`);
  }
  // 4. 순위 기록 = 경기 결과
  if (state.results) {
    const rec = Object.fromEntries(state.teams.map(t => [t.id, { w: 0, l: 0, t: 0, rs: 0, ra: 0 }]));
    for (const g of Object.values(state.results)) {
      const H = rec[g.home], A = rec[g.away];
      if (!H || !A) continue;
      H.rs += g.hs; H.ra += g.as; A.rs += g.as; A.ra += g.hs;
      if (g.hs > g.as) { H.w++; A.l++; } else if (g.hs < g.as) { A.w++; H.l++; } else { H.t++; A.t++; }
    }
    for (const t of state.teams) for (const k of ['w', 'l', 't', 'rs', 'ra']) if ((t.record[k] || 0) !== rec[t.id][k]) { add('standings', `${t.id} ${k} 순위표 ${t.record[k]} ≠ 경기 결과 ${rec[t.id][k]}`); break; }
    // 일정: 같은 경기 두 번 진행 금지, 진행한 날까지는 모두 결과 있음
    const played = state.phase === 'regular' ? state.dayIndex : state.schedule.length;
    for (let d = 0; d < Math.min(played, state.schedule.length); d++) for (const g of state.schedule[d].games) if (!state.results[g.id]) add('schedule', `${state.schedule[d].date} ${g.id} 진행일인데 결과 없음`);
    const ids = Object.keys(state.results);
    if (ids.length > state.schedule.reduce((a, d) => a + d.games.length, 0)) add('results-extra', '경기 결과가 일정보다 많음');
    // 5. 시즌 기록 합 = 팀 득점 (정규시즌 기록 이중 누적 검사)
    let runs = 0, teamRuns = 0;
    for (const s of Object.values(state.seasonStats || {})) runs += s.bat?.r || 0;
    for (const t of state.teams) teamRuns += t.record.rs || 0;
    if (runs !== teamRuns) add('stats-double', `선수 득점 합 ${runs} ≠ 팀 득점 합 ${teamRuns}`);
  }
  // 6. 수치 이상(NaN·무한대): 선수 능력치·구단 현금
  for (const p of Object.values(P)) {
    if (!Number.isFinite(p.ovr) || !Number.isFinite(p.age)) { add('nan-player', `${p.name} ovr/age 이상`); continue; }
  }
  for (const t of state.teams) if (t.club && !Number.isFinite(t.club.cash)) add('nan-cash', `${t.id} 현금 ${t.club.cash}`);
  // 7. 감독: 구단마다 정확히 한 명(대행 포함)
  for (const t of state.teams) if (t.club?.staff) {
    const m = t.club.staff.filter(s => s.role === 'manager').length;
    if (m > 1) add('manager-multi', `${t.id} 감독 ${m}명`);
    const ppl = t.club.staff.map(s => s.id);
    if (new Set(ppl).size !== ppl.length) add('staff-dup', `${t.id} 같은 지도자가 두 직책`);
  }
  // 8. 날짜·시즌 상태
  if (!['regular', 'postseason', 'offseason'].includes(state.phase)) add('phase', `알 수 없는 단계 ${state.phase}`);
  if (state.phase === 'regular' && (state.dayIndex < 0 || state.dayIndex > state.schedule.length)) add('day', `dayIndex ${state.dayIndex}`);
  if (state.history?.seasons) {
    const ys = state.history.seasons.map(h => h.year);
    if (new Set(ys).size !== ys.length) add('history-dup', '시즌 역사 연도 중복');
    if (ys.some(y => y >= state.year + (state.phase === 'offseason' ? 1 : 0))) add('history-future', '아직 끝나지 않은 시즌의 역사 기록');
  }
  return out;
}

/** 시즌 종료 직후(오프시즌, seasonStats 가 남아 있을 때): 선수 커리어에 그 해 기록이 정확히 한 번 들어갔는지 */
export function checkCareerMatchesSeason(state) {
  const out = [];
  const y = state.year;
  for (const [id, s] of Object.entries(state.seasonStats || {})) {
    const p = state.players[id];
    if (!p) { out.push({ code: 'career-missing-player', msg: id }); continue; }
    const bat = emptyBatStats(), pit = emptyPitStats();
    for (const c of p.career || []) if (c.year === y) { if (c.bat) addInto(bat, c.bat); if (c.pit) addInto(pit, c.pit); }
    for (const k of KEYS_BAT) if ((bat[k] || 0) !== (s.bat?.[k] || 0)) { out.push({ code: 'career-bat', msg: `${p.name} ${y} ${k} 커리어 ${bat[k]} ≠ 시즌 ${s.bat?.[k]}` }); break; }
    for (const k of KEYS_PIT) if ((pit[k] || 0) !== (s.pit?.[k] || 0)) { out.push({ code: 'career-pit', msg: `${p.name} ${y} ${k} 커리어 ${pit[k]} ≠ 시즌 ${s.pit?.[k]}` }); break; }
    if (out.length > 30) break;
  }
  return out;
}

/** 연도별 리그 합계(전 선수 커리어 — 은퇴·압축된 선수 포함) */
export function careerLeagueTotals(state) {
  const by = {};
  for (const p of Object.values(state.players)) for (const c of p.career || []) {
    const o = (by[c.year] ||= { hr: 0, h: 0, so: 0, outs: 0 });
    o.hr += c.bat?.hr || 0; o.h += c.bat?.h || 0; o.so += c.pit?.so || 0; o.outs += c.pit?.outs || 0;
  }
  return by;
}
