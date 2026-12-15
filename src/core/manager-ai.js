// v0.6 AI 감독 운영: 시즌 중 작전 결과를 보고 전술을 조정(성향 기준값 ±20 안에서). 사용자 구단 전술은 건드리지 않는다.
// 숨겨진 능력 보정 없음 — 같은 경기 엔진·같은 전술 항목을 쓴다.
import { humanGM } from './control.js';
import { clamp } from './rng.js';
import { managerOf } from './coaching.js';
import { personalityTactics, normalizeTactics } from '../engines/tactics.js';

const KEYS = ['sbAtt', 'sb', 'buntAtt', 'buntOk', 'bhAtt', 'bh', 'rnh', 'ph', 'pr', 'defSub', 'posChg', 'ibb', 'shiftPA', 'inPA', 'dpPA', 'deepPA', 'orders', 'lefty', 'tto', 'long', 'dsAtt', 'ds2'];
/** 경기별 작전 기록을 구단 시즌 누계로 */
export function accumulateTactics(state, box) {
  for (const side of [box.home, box.away]) {
    if (!side.tac) continue;
    const t = state.teams.find(x => x.id === side.teamId);
    const acc = t.tacSeason?.year === state.year ? t.tacSeason : (t.tacSeason = { year: state.year, g: 0, pc: {}, hnr: 0, phPA: 0, phH: 0, phOB: 0 });
    acc.g += 1;
    for (const k of KEYS) acc[k] = (acc[k] || 0) + (side.tac[k] || 0);
    for (const [k, v] of Object.entries(side.tac.pc || {})) acc.pc[k] = (acc.pc[k] || 0) + v;
    acc.hnr += side.hnr?.att || 0;
    for (const b of side.batters) if (b.ph) { acc.phPA += b.pa; acc.phH += b.h; acc.phOB += b.h + b.bb + b.hbp; }
  }
}

/** 30일마다 AI 감독의 전술 점검: 도루·번트 성공률이 낮으면 줄이고 높으면 늘린다(성향 기준값 ±20) */
export function aiTacticsReview(state) {
  if (!state.people) return;
  for (const t of state.teams) {
    if (humanGM(state, t.id)) continue;
    const mgr = managerOf(state, t);
    const acc = t.tacSeason;
    if (!mgr || !acc || acc.year !== state.year) continue;
    const base = personalityTactics(mgr.style, { hook: t.tactics.hook }, 0.6);
    const cur = normalizeTactics(t.tactics);
    const adj = (k, d) => { cur[k] = Math.round(clamp(cur[k] + d, Math.max(0, base[k] - 20), Math.min(100, base[k] + 20))); };
    if (acc.sbAtt >= 12) { const r = acc.sb / acc.sbAtt; if (r < 0.66) adj('steal', -6); else if (r > 0.8) adj('steal', 4); }
    if (acc.buntAtt >= 8) { const r = acc.buntOk / acc.buntAtt; if (r < 0.68) adj('bunt', -6); else if (r > 0.82) adj('bunt', 3); }
    if (acc.phPA >= 15) { const r = acc.phOB / acc.phPA; if (r < 0.27) adj('pinchHit', -5); else if (r > 0.36) adj('pinchHit', 3); }
    const before = JSON.stringify(t.tactics);
    t.tactics = { ...cur, hook: t.tactics.hook };
    if (JSON.stringify(t.tactics) !== before) (t.tacticLog ||= []).push({ year: state.year, day: state.dayIndex, steal: cur.steal, bunt: cur.bunt, pinchHit: cur.pinchHit });
    if (t.tacticLog?.length > 20) t.tacticLog.shift();
  }
}
