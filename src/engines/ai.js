// 감독 AI: 1군 구성, 라인업·타순, 선발 로테이션, 불펜 보직
// (7단계에서 구단별 전략·이적 시장 AI로 확장. 현재는 모든 구단 공통의 합리적 기본 운영)
import { battingValue, pitchingValue, defenseAt, FIELD_POSITIONS } from './player.js';

export const FIRST_SQUAD_LIMIT = 28;
const healthy = p => p && !p.injury && !p.retired;

/** 1군 엔트리 자동 구성: 투수 13 (선발 5 + 구원 8), 야수 15 (포지션 커버 보장) */
export function autoAssignSquads(team, players) {
  const roster = team.roster.map(id => players[id]).filter(p => p && !p.retired);
  for (const p of roster) p.squad = '2군';
  const avail = roster.filter(healthy);
  const pitchers = avail.filter(p => p.isPitcher);
  const hitters = avail.filter(p => !p.isPitcher);
  const sps = pitchers.slice().sort((a, b) => spScore(b) - spScore(a)).slice(0, 5);
  const rps = pitchers.filter(p => !sps.includes(p)).sort((a, b) => rpScore(b) - rpScore(a)).slice(0, 8);
  const chosen = new Set([...sps, ...rps]);
  // 포지션별 최적 1명씩 → 나머지는 타격 가치순
  const firstHit = new Set();
  for (const pos of ['C', 'SS', '2B', 'CF', '3B', '1B', 'LF', 'RF']) {
    const best = hitters.filter(p => !firstHit.has(p)).sort((a, b) => posScore(b, pos) - posScore(a, pos))[0];
    if (best) firstHit.add(best);
  }
  const backupC = hitters.filter(p => !firstHit.has(p) && p.field.positions.C).sort((a, b) => posScore(b, 'C') - posScore(a, 'C'))[0];
  if (backupC) firstHit.add(backupC);
  for (const p of hitters.slice().sort((a, b) => b.ovr - a.ovr)) { if (firstHit.size >= 15) break; firstHit.add(p); }
  for (const p of [...chosen, ...firstHit]) p.squad = '1군';
  team.depth = buildDepth(team, players);
  return team;
}

export const spScore = p => pitchingValue(p, 'SP') * 0.8 + p.pitch.starter * 0.2;
export const rpScore = p => pitchingValue(p, 'RP') * 0.85 + p.pitch.reliever * 0.15;
const posScore = (p, pos) => battingValue(p) * 0.6 + defenseAt(p, pos) * (pos === 'C' || pos === 'SS' ? 0.7 : 0.4) + (p.field.positions[pos] ? 6 : -15);

/** 로테이션·불펜 보직 */
export function buildDepth(team, players) {
  const first = team.roster.map(id => players[id]).filter(p => p && p.squad === '1군' && healthy(p));
  const pit = first.filter(p => p.isPitcher);
  const rotation = pit.slice().sort((a, b) => spScore(b) - spScore(a)).slice(0, 5).map(p => p.id);
  const pen = pit.filter(p => !rotation.includes(p.id)).sort((a, b) => rpScore(b) - rpScore(a));
  const prev = team.depth || {};
  return {
    rotation,
    rotationIdx: prev.rotationIdx ?? 0,
    closer: pen[0]?.id ?? null,
    setup: pen.slice(1, 3).map(p => p.id),
    bullpen: pen.map(p => p.id),
    lineup: null // null = 경기마다 자동 (6단계에서 수동 라인업 저장 지원 예정)
  };
}

/** 그날 선발: 로테이션 순서대로, 피로·부상이면 건너뜀 */
export function pickStarter(team, players) {
  const d = team.depth;
  const n = d.rotation.length;
  for (let k = 0; k < n; k++) {
    const id = d.rotation[(d.rotationIdx + k) % n];
    const p = players[id];
    if (healthy(p) && (p.fatigue || 0) < 30) { d.rotationIdx = (d.rotationIdx + k + 1) % n; return id; }
  }
  // 로테이션 전원 피로 → 가장 덜 지친 1군 투수
  const pit = team.roster.map(id => players[id]).filter(p => p && p.isPitcher && p.squad === '1군' && healthy(p));
  pit.sort((a, b) => (a.fatigue || 0) - (b.fatigue || 0));
  return pit[0]?.id;
}

/** 라인업 생성 (상대 선발 손 고려) */
export function buildLineup(team, players, oppThrows = 'R') {
  const hitters = team.roster.map(id => players[id]).filter(p => p && !p.isPitcher && p.squad === '1군' && healthy(p));
  const val = p => battingValue(p) + (oppThrows && p.bats !== 'S' ? (p.bats === oppThrows ? -2 : 1.5 + Math.max(0, p.bat.split) * 0.4) : 1) - (p.fatigue || 0) * 0.05;
  const used = new Set();
  const lineup = [];
  for (const pos of ['C', 'SS', '2B', 'CF', '3B', 'RF', 'LF', '1B']) {
    const cand = hitters.filter(p => !used.has(p.id));
    if (!cand.length) break;
    cand.sort((a, b) => (val(b) * 0.65 + defenseAt(b, pos) * defW(pos)) - (val(a) * 0.65 + defenseAt(a, pos) * defW(pos)));
    used.add(cand[0].id);
    lineup.push({ id: cand[0].id, pos });
  }
  const dh = hitters.filter(p => !used.has(p.id)).sort((a, b) => val(b) - val(a))[0];
  if (dh) { used.add(dh.id); lineup.push({ id: dh.id, pos: 'DH' }); }
  // 야수가 부족하면 2군에서 보충 (긴급)
  if (lineup.length < 9) {
    const extra = team.roster.map(id => players[id]).filter(p => p && !p.isPitcher && healthy(p) && !used.has(p.id));
    const need = ['C', 'SS', '2B', 'CF', '3B', 'RF', 'LF', '1B', 'DH'].filter(pos => !lineup.some(l => l.pos === pos));
    for (const pos of need) { const p = extra.shift(); if (p) { used.add(p.id); lineup.push({ id: p.id, pos }); } }
  }
  return orderLineup(lineup, players);
}
const defW = pos => ({ C: 0.6, SS: 0.55, '2B': 0.45, CF: 0.45, '3B': 0.35, RF: 0.25, LF: 0.2, '1B': 0.12 }[pos] ?? 0.2);

/** 타순: 1번 출루+주력, 2번 컨택·출루, 3·4번 최고 타자·장타, 5번 장타, 이후 타격 가치순 */
export function orderLineup(lineup, players) {
  const rest = lineup.slice();
  const take = f => { rest.sort((a, b) => f(players[b.id]) - f(players[a.id])); return rest.shift(); };
  const obpS = p => p.bat.eye * 0.4 + p.bat.contact * 0.4 + p.bat.avoidK * 0.2;
  const order = [];
  const n3 = take(p => battingValue(p));
  const n4 = take(p => p.bat.power * 0.6 + battingValue(p) * 0.4);
  const n1 = take(p => obpS(p) * 0.75 + p.bat.speed * 0.25);
  const n2 = take(p => obpS(p) * 0.6 + battingValue(p) * 0.4);
  const n5 = take(p => p.bat.power * 0.5 + battingValue(p) * 0.5);
  order.push(n1, n2, n3, n4, n5);
  rest.sort((a, b) => battingValue(players[b.id]) - battingValue(players[a.id]));
  return [...order, ...rest].filter(Boolean);
}

/** 경기 계획: 선발(sp)은 미리 정해서 넘기고, 상대 선발의 손에 맞춰 라인업을 짠다 */
export function gamePlan(team, players, sp, oppThrows) {
  if (!team.depth) team.depth = buildDepth(team, players);
  const lineup = buildLineup(team, players, oppThrows);
  const d = team.depth;
  return { team, lineup, sp, bullpen: d.bullpen.filter(id => id !== sp), closer: d.closer, setup: d.setup, tactics: team.tactics || {} };
}

export { FIELD_POSITIONS };
