// 선수 표시용 집계(화면 전용, 저장된 기록만 읽음): 시즌 성적 한 줄, 최근 N경기(박스스코어), 정렬용 능력 점수, 계약 요약
import { avg, obp, slg, ops, era, whip, ipString, fmt3, fmt2, addInto } from '../core/stats.js';
import { emptyBatStats, emptyPitStats, defenseAt } from '../engines/player.js';

export const hand = p => `${p.throws === 'L' ? '좌' : '우'}투${p.bats === 'L' ? '좌' : p.bats === 'S' ? '양' : '우'}타`;

/** 정렬·필터용 능력 점수(표시 X, 실제 능력치 평균) */
export const batScore = p => (p.isPitcher ? 0 : Math.round((p.bat.contact + p.bat.power + p.bat.eye + p.bat.gap + p.bat.avoidK) / 5));
export const pitScore = p => (p.isPitcher ? Math.round((p.pitch.stuff + p.pitch.movement + p.pitch.control) / 3) : 0);
export const defScore = p => (p.isPitcher ? 0 : Math.round(defenseAt(p, p.pos === 'DH' ? (Object.keys(p.field.positions || {})[0] || '1B') : p.pos)));

/** 올 시즌 기록 */
export function seasonOf(s, p) { return s.seasonStats?.[p.id] || null; }
export function seasonLine(s, p) {
  const x = seasonOf(s, p);
  if (p.isPitcher) {
    const q = x?.pit;
    return q && q.outs ? `${q.g}경기 ${q.w}승 ${q.l}패${q.sv ? ` ${q.sv}세` : ''}${q.hld ? ` ${q.hld}홀` : ''} · ${ipString(q.outs)}이닝 ERA ${fmt2(era(q))}` : '기록 없음';
  }
  const b = x?.bat;
  return b && b.pa ? `${b.g}경기 타율 ${fmt3(avg(b))} ${b.hr}홈런 ${b.rbi}타점 · OPS ${fmt3(ops(b))}` : '기록 없음';
}

/**
 * 최근 n경기(올 시즌, 박스스코어 기준). 반환: { g, bat, pit, games: [{id, date, opp, line}] }
 * 박스스코어는 시즌 중에만 보관된다. 시즌이 끝나면 비어 있다.
 */
export function recentForm(s, p, n = 10) {
  const out = { g: 0, bat: emptyBatStats(), pit: emptyPitStats(), games: [] };
  if (!p.teamId) return out;
  const res = Object.values(s.results || {});
  for (let i = res.length - 1; i >= 0 && out.g < n; i--) {
    const g = res[i];
    if (g.home !== p.teamId && g.away !== p.teamId) continue;
    const box = s.boxes?.[g.id];
    if (!box) continue;
    const side = box.home.teamId === p.teamId ? box.home : box.away;
    const other = side === box.home ? box.away : box.home;
    const bl = side.batters?.filter(l => l.id === p.id);
    const pl = side.pitchers?.filter(l => l.id === p.id);
    if (!bl?.length && !pl?.length) continue;
    out.g++;
    let line = '';
    if (bl?.length) { for (const l of bl) addInto(out.bat, { g: 0, pa: l.pa, ab: l.ab, r: l.r, h: l.h, d2: l.d2, d3: l.d3, hr: l.hr, rbi: l.rbi, bb: l.bb, so: l.so, sb: l.sb }); const l = bl.reduce((a, x) => ({ ab: a.ab + x.ab, h: a.h + x.h, hr: a.hr + x.hr, rbi: a.rbi + x.rbi, bb: a.bb + x.bb }), { ab: 0, h: 0, hr: 0, rbi: 0, bb: 0 }); line = `${l.ab}타수 ${l.h}안타${l.hr ? ` ${l.hr}홈런` : ''}${l.rbi ? ` ${l.rbi}타점` : ''}${l.bb ? ` ${l.bb}볼넷` : ''}`; }
    if (pl?.length) { for (const l of pl) addInto(out.pit, { outs: l.outs, h: l.h, r: l.r, er: l.er, bb: l.bb, so: l.so, hr: l.hr, w: l.w ? 1 : 0, l: l.l ? 1 : 0, sv: l.sv ? 1 : 0, hld: l.hld ? 1 : 0 }); const l = pl[0]; line = `${ipString(l.outs)}이닝 ${l.h}피안타 ${l.er}자책 ${l.so}삼진${l.w ? ' 승' : l.l ? ' 패' : l.sv ? ' 세' : l.hld ? ' 홀' : ''}`; }
    out.games.push({ id: g.id, date: g.date, opp: other.teamId, home: side === box.home, line, score: side === box.home ? `${g.hs}:${g.as}` : `${g.as}:${g.hs}` });
  }
  return out;
}
export function recentLine(s, p, n = 10) {
  const f = recentForm(s, p, n);
  if (!f.g) return { text: '-', value: null };
  if (p.isPitcher) return f.pit.outs ? { text: `ERA ${fmt2(era(f.pit))} (${ipString(f.pit.outs)}이닝)`, value: -era(f.pit) } : { text: '-', value: null };
  return f.bat.pa ? { text: `${fmt3(avg(f.bat))} · OPS ${fmt3(ops(f.bat))}`, value: ops(f.bat) } : { text: '-', value: null };
}

/** 통산(1군) 합계 */
export function careerSum(p, s = null) {
  const bat = emptyBatStats(), pit = emptyPitStats();
  for (const c of p.career || []) { if (c.bat) addInto(bat, c.bat); if (c.pit) addInto(pit, c.pit); }
  const cur = s?.seasonStats?.[p.id];
  if (cur && !(p.career || []).some(c => c.year === s.year)) { if (cur.bat) addInto(bat, cur.bat); if (cur.pit) addInto(pit, cur.pit); }
  return { bat, pit };
}

export { avg, obp, slg, ops, era, whip, ipString, fmt3, fmt2 };
