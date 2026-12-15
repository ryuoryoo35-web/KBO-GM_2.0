// v0.6 선수단 분위기 · 감독과 선수의 관계 · 출전 시간 기록
// - 관계(p.rel 0~100): 출전 기회·역할 기대·연속 선발 제외·계약 상황·감독 성향·선수 성격·팀 성적
// - 팀 지표(team.clubhouse): 사기·결속력·감독 신뢰도·코칭스태프 신뢰도·경쟁 분위기
// - 경기력 영향은 선수 사기(p.morale)를 통해서만, 상한이 있다(타자 ±1.2·투수 ±0.8 능력치 상당 이하).
// - 난수를 쓰지 않는다.
import { clamp } from './rng.js';
import { managerOf, personOf } from './coaching.js';
import { fiscalYear } from '../engines/finance.js';

const team = (state, id) => state.teams.find(t => t.id === id);
const PERS = { '예민': 1.5, '까다로움': 1.4, '승부욕': 1.2, '자유분방': 1.1, '평범': 1, '성실': 0.8, '침착': 0.7, '리더': 0.9 };
const winPct = r => (r.w + r.l ? r.w / (r.w + r.l) : 0.5);

/** 팀 내 역할 기대: 주전(타자 상위 9명·선발 5명·불펜 상위 5명) / 백업 */
function expectedRegulars(state, t) {
  const ps = t.roster.map(id => state.players[id]).filter(p => p && !p.retired);
  const hit = ps.filter(p => !p.isPitcher).sort((a, b) => b.ovr - a.ovr).slice(0, 9);
  const sp = ps.filter(p => p.isPitcher && p.pos === 'SP').sort((a, b) => b.ovr - a.ovr).slice(0, 5);
  const rp = ps.filter(p => p.isPitcher && p.pos !== 'SP').sort((a, b) => b.ovr - a.ovr).slice(0, 5);
  return new Set([...hit, ...sp, ...rp].map(p => p.id));
}

/** 경기 후 출전 시간 기록(선발·대타·대주자·대수비·휴식) */
export function recordPlayingTime(state, box, dayNo) {
  for (const side of [box.home, box.away]) {
    const t = team(state, side.teamId);
    const seen = new Set();
    for (const b of side.batters) {
      const p = state.players[b.id];
      if (!p) continue;
      const pl = playOf(state, p);
      if (b.ph) pl.ph += 1; else if (b.pr) pl.pr += 1; else if (b.ds) pl.ds += 1;
      else if (!seen.has(b.order)) { pl.gs += 1; pl.bench = 0; pl.last = dayNo; }
      seen.add(b.order);
      pl.recent = [...(pl.recent || []), dayNo].slice(-10);
    }
    const inBox = new Set(side.batters.map(b => b.id));
    for (const id of t.roster) {
      const p = state.players[id];
      if (!p || p.isPitcher || p.squad !== '1군' || p.injury) continue;
      const pl = playOf(state, p);
      if (!inBox.has(id)) { pl.rest += 1; pl.bench += 1; }
      else if (side.batters.find(b => b.id === id && (b.ph || b.pr || b.ds))) pl.bench += 1;
    }
    for (const x of side.pitchers) { const p = state.players[x.id]; if (p) { const pl = playOf(state, p); if (x.gs) pl.gs += 1; else pl.relief += 1; pl.last = dayNo; } }
  }
}
export function playOf(state, p) {
  if (!p.play || p.play.y !== state.year) p.play = { y: state.year, gs: 0, ph: 0, pr: 0, ds: 0, relief: 0, rest: 0, bench: 0, last: null, recent: [] };
  return p.play;
}

/** 하루 분위기 처리(정규시즌 경기일 후, 모든 구단 같은 규칙) */
export function clubhouseDaily(state) {
  if (!state.people) return;
  const year = state.year;
  for (const t of state.teams) {
    const ch = t.clubhouse ||= { morale: 60, cohesion: 55, mgrTrust: 55, staffTrust: 55, competition: 50 };
    const mgr = managerOf(state, t);
    const m = mgr?.m || { leadership: 50, control: 50, manage: 50, media: 50 };
    const head = personOf(state, t, 'head');
    const r = t.record;
    // 팀 사기 목표: 성적·연승/연패(언론 대응 능력이 좋으면 연패 충격 완화)·감독 리더십·수석코치 선수 관리
    const streak = r.streak || 0;
    const streakEff = streak >= 0 ? Math.min(streak, 6) * 1.2 : Math.max(streak, -8) * 1.4 * (1 - (m.media - 50) / 120);
    const target = 50 + (winPct(r) - 0.5) * 70 + streakEff + (m.leadership - 50) * 0.18 + ((head?.c.management ?? 45) - 50) * 0.1;
    ch.morale = round1(clamp(ch.morale + (target - ch.morale) * 0.05, 5, 95));
    const regs = expectedRegulars(state, t);
    let relSum = 0, relN = 0, lead = 0, diff = 0;
    for (const id of t.roster) {
      const p = state.players[id];
      if (!p || p.retired) continue;
      p.rel ??= 55;
      const pl = playOf(state, p);
      const k = PERS[p.personality] ?? 1;
      let d = (55 - p.rel) * 0.004 * (m.control / 50); // 장악력이 좋으면 감정이 빨리 가라앉음
      const regular = regs.has(id);
      if (!p.isPitcher && p.squad === '1군' && !p.injury) {
        if (pl.last === (state.dayNo ?? 0) - 1 || pl.last === state.dayNo) d += 0.12;
        if (regular && pl.bench >= 3) d -= 0.35 * k * Math.min(2, pl.bench / 3);
      }
      if (regular && p.squad !== '1군' && !p.injury) d -= 0.25 * k;      // 주전급인데 2군
      const c = state.contracts?.[p.contractId];
      if (c && c.endYear === fiscalYear(state) && regular && pl.bench >= 3) d -= 0.1 * k; // 계약 마지막 해 출전 기회
      // 감독 성향과 선수 나이
      const st = mgr?.style;
      if (st === 'autonomy' && p.age >= 30) d += 0.04;
      if (st === 'youth') d += p.age <= 25 ? 0.04 : p.age >= 31 ? -0.03 : 0;
      if (st === 'veteran') d += p.age >= 31 ? 0.04 : p.age <= 24 ? -0.03 : 0;
      if (st === 'star') d += p.ovr >= 62 ? 0.03 : -0.01;
      d += (m.manage - 50) * 0.002;
      p.rel = round1(clamp(p.rel + d, 0, 100));
      // 사기 = 감독과의 관계 + 팀 사기 + 만족도 (경기력 반영은 엔진에서 상한 적용)
      p.morale = Math.round(clamp(40 + p.rel * 0.3 + ch.morale * 0.25 + ((p.satisfaction ?? 60) - 60) * 0.1, 40, 92));
      if (p.rel < 28 && p.complaintYear !== year) {
        p.complaintYear = year;
        if (t.id === state.userTeamId) news(state, `[선수단] ${p.name}이(가) 출전 기회와 역할에 불만을 드러냈습니다(감독과의 관계 ${Math.round(p.rel)}).`, t.id);
      }
      if (p.squad === '1군') { relSum += p.rel; relN += 1; }
      if (p.personality === '리더') lead += 1;
      if (p.personality === '까다로움' || p.personality === '예민') diff += 1;
    }
    ch.mgrTrust = Math.round(relN ? relSum / relN : 55);
    const coaches = (t.club?.staff || []).map(s => state.people[s.id]).filter(Boolean);
    const cm = coaches.length ? coaches.reduce((a, p) => a + p.c.management, 0) / coaches.length : 45;
    ch.staffTrust = Math.round(clamp(ch.staffTrust + ((50 + (cm - 45) * 0.8 + (ch.morale - 50) * 0.3) - ch.staffTrust) * 0.05, 10, 95));
    ch.cohesion = Math.round(clamp(ch.cohesion + ((50 + lead * 3 - diff * 2 + (ch.morale - 50) * 0.3 + (m.leadership - 50) * 0.2) - ch.cohesion) * 0.03, 10, 95));
    // 경쟁 분위기: 주전과 백업의 기량 차이가 작을수록 경쟁↑
    const hit = t.roster.map(id => state.players[id]).filter(p => p && !p.isPitcher && p.squad === '1군').sort((a, b) => b.ovr - a.ovr);
    if (hit.length >= 12) ch.competition = Math.round(clamp(80 - (avg(hit.slice(0, 9)) - avg(hit.slice(9))) * 4, 10, 95));
  }
}
const avg = a => a.reduce((x, p) => x + p.ovr, 0) / Math.max(1, a.length);
const round1 = v => Math.round(v * 10) / 10;
function news(state, text, teamId) {
  const d = state.schedule?.[Math.min(state.dayIndex || 0, (state.schedule?.length || 1) - 1)]?.date || `${state.year}-12-01`;
  state.news?.unshift({ date: d, text, teamId });
  if (state.news?.length > 200) state.news.length = 200;
}

/** 선수단 미팅(사용자·AI 공통 규칙): 14일에 한 번, 감독 리더십만큼 사기 회복. 결과가 나쁘면 오히려 역효과 */
export function teamMeeting(state, teamId) {
  const t = team(state, teamId);
  const ch = t.clubhouse;
  const mgr = managerOf(state, t);
  if (!mgr) throw new Error('감독이 없습니다.');
  const day = state.dayNo ?? 0;
  if (ch.lastMeeting != null && day - ch.lastMeeting < 14 && state.phase === 'regular') throw new Error('선수단 미팅은 14일에 한 번만 할 수 있습니다.');
  ch.lastMeeting = day;
  const gain = Math.round(((mgr.m.leadership - 45) * 0.25 + (mgr.m.control - 50) * 0.1) * 10) / 10;
  ch.morale = round1(clamp(ch.morale + gain, 5, 95));
  return gain;
}
/** 선수 면담: 30일에 한 번, 감독 선수단 관리 능력만큼 관계 회복(계속 벤치에 두면 다시 떨어짐) */
export function playerTalk(state, teamId, pid) {
  const t = team(state, teamId);
  const p = state.players[pid];
  if (!p || p.teamId !== teamId) throw new Error('우리 구단 선수가 아닙니다.');
  const mgr = managerOf(state, t);
  const day = state.dayNo ?? 0;
  if (p.talkDay != null && day - p.talkDay < 30 && state.phase === 'regular') throw new Error('같은 선수와는 30일에 한 번 면담할 수 있습니다.');
  p.talkDay = day;
  const gain = Math.round(clamp(3 + ((mgr?.m.manage ?? 50) - 50) * 0.2 - ((PERS[p.personality] ?? 1) - 1) * 4, 0, 12) * 10) / 10;
  p.rel = round1(clamp((p.rel ?? 55) + gain, 0, 100));
  if (playOf(state, p).bench >= 3) playOf(state, p).bench = 0;
  return gain;
}
