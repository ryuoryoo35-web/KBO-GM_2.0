// 감독 AI: 1군 구성, 라인업·타순, 선발 로테이션, 불펜 보직
// (7단계에서 구단별 전략·이적 시장 AI로 확장. 현재는 모든 구단 공통의 합리적 기본 운영)
import { battingValue, pitchingValue, defenseAt, FIELD_POSITIONS } from './player.js';

export const FIRST_SQUAD_LIMIT = 28;
const healthy = p => p && !p.injury && !p.retired;

/** 1군 엔트리 자동 구성: 투수 13 (선발 5 + 구원 8), 야수 15 (포지션 커버 보장) */
export function autoAssignSquads(team, players) {
  const roster = team.roster.map(id => players[id]).filter(p => p && !p.retired);
  for (const p of roster) p.squad = '2군';
  // v0.4: 사용자가 직접 등록·말소한 선수(team.squadLocks)는 그대로 두고 나머지만 자동 구성. 잠금이 없으면 기존과 동일
  const locks = team.squadLocks || {};
  const lockedUp = roster.filter(p => locks[p.id] === '1군' && healthy(p));
  const avail = roster.filter(p => healthy(p) && !locks[p.id]);
  const lockP = lockedUp.filter(p => p.isPitcher), lockH = lockedUp.filter(p => !p.isPitcher);
  const pitchers = avail.filter(p => p.isPitcher);
  const hitters = avail.filter(p => !p.isPitcher);
  const spN = Math.max(0, 5 - lockP.filter(p => p.pos === 'SP').length), pN = Math.max(0, 13 - lockP.length);
  const sps = pitchers.slice().sort((a, b) => spScore(b) - spScore(a)).slice(0, Math.min(spN, pN));
  const rps = pitchers.filter(p => !sps.includes(p)).sort((a, b) => rpScore(b) - rpScore(a)).slice(0, Math.max(0, pN - sps.length));
  const chosen = new Set([...lockP, ...sps, ...rps]);
  // 포지션별 최적 1명씩 → 나머지는 타격 가치순
  const firstHit = new Set(lockH);
  const hitMax = Math.max(lockH.length, Math.min(15, FIRST_SQUAD_LIMIT - chosen.size));
  for (const pos of ['C', 'SS', '2B', 'CF', '3B', '1B', 'LF', 'RF']) {
    if (firstHit.size >= hitMax) break;
    if ([...lockH].some(p => p.pos === pos)) continue;
    const best = hitters.filter(p => !firstHit.has(p)).sort((a, b) => posScore(b, pos) - posScore(a, pos))[0];
    if (best) firstHit.add(best);
  }
  const backupC = hitters.filter(p => !firstHit.has(p) && p.field.positions.C).sort((a, b) => posScore(b, 'C') - posScore(a, 'C'))[0];
  if (backupC && firstHit.size < hitMax) firstHit.add(backupC);
  for (const p of hitters.slice().sort((a, b) => b.ovr - a.ovr)) { if (firstHit.size >= hitMax) break; firstHit.add(p); }
  for (const p of [...chosen, ...firstHit]) p.squad = '1군';
  team.depth = buildDepth(team, players);
  return team;
}

export const spScore = p => pitchingValue(p, 'SP') * 0.8 + p.pitch.aptSP * 0.2;
export const rpScore = p => pitchingValue(p, 'RP') * 0.85 + p.pitch.aptRP * 0.15;
export const clScore = p => pitchingValue(p, 'RP') * 0.8 + p.pitch.aptCL * 0.12 + p.pitch.clutch * 0.08;

/** 최근 등판 기록 (dayNo 기준) */
export function recentUsage(p, dayNo) {
  const u = (p.usage || []).filter(x => dayNo - x.d <= 7 && dayNo - x.d >= 1);
  const on = k => u.filter(x => dayNo - x.d === k);
  return {
    yesterday: on(1).reduce((a, x) => a + x.n, 0),
    consecutive: (() => { let c = 0; for (let k = 1; k <= 4; k++) { if (on(k).length) c += 1; else break; } return c; })(),
    last3: u.filter(x => dayNo - x.d <= 3).reduce((a, x) => a + x.n, 0),
    daysSinceStart: (() => { const st = (p.usage || []).filter(x => x.gs && x.d < dayNo).map(x => x.d); return st.length ? dayNo - Math.max(...st) : 99; })()
  };
}

/** 구원 투수 오늘 등판 가능 여부: 3연투 금지, 전날 30구 초과 금지, 3일간 60구 초과 금지, 피로 55 이상 금지 */
export function relieverAvailable(p, dayNo) {
  if (!p || p.injury) return false;
  if (dayNo == null) return (p.fatigue || 0) < 55;
  const u = recentUsage(p, dayNo);
  return u.consecutive < 3 && u.yesterday <= 30 && u.last3 <= 60 && (p.fatigue || 0) < 55;
}
const posScore = (p, pos) => battingValue(p) * 0.6 + defenseAt(p, pos) * (pos === 'C' || pos === 'SS' ? 0.7 : 0.4) + (p.field.positions[pos] ? 6 : -15);

/** 로테이션·불펜 보직 */
export function buildDepth(team, players) {
  const first = team.roster.map(id => players[id]).filter(p => p && p.squad === '1군' && healthy(p));
  const pit = first.filter(p => p.isPitcher);
  const rotation = pit.slice().sort((a, b) => spScore(b) - spScore(a)).slice(0, 5).map(p => p.id);
  const pen = pit.filter(p => !rotation.includes(p.id)).sort((a, b) => rpScore(b) - rpScore(a));
  const closer = pen.slice(0, 4).sort((a, b) => clScore(b) - clScore(a))[0] || null;
  const prev = team.depth || {};
  return {
    rotation,
    rotationIdx: prev.rotationIdx ?? 0,
    closer: closer?.id ?? null,
    setup: pen.filter(p => p !== closer).slice(0, 2).map(p => p.id),
    bullpen: pen.map(p => p.id),
    lineup: null // null = 경기마다 자동 (6단계에서 수동 라인업 저장 지원 예정)
  };
}

/** 그날 선발: 로테이션 순서대로, 피로·부상이면 건너뜀 */
export function pickStarter(team, players, dayNo = null) {
  const d = team.depth;
  const n = d.rotation.length;
  for (let k = 0; k < n; k++) {
    const id = d.rotation[(d.rotationIdx + k) % n];
    const p = players[id];
    const rested = dayNo == null || recentUsage(p, dayNo).daysSinceStart >= 5; // 4일 휴식 후 등판
    if (healthy(p) && (p.fatigue || 0) < 30 && rested) { d.rotationIdx = (d.rotationIdx + k + 1) % n; return id; }
  }
  // 로테이션 전원 피로 → 가장 덜 지친 1군 투수
  const pit = team.roster.map(id => players[id]).filter(p => p && p.isPitcher && p.squad === '1군' && healthy(p));
  pit.sort((a, b) => (a.fatigue || 0) - (b.fatigue || 0));
  return pit[0]?.id;
}

/** 라인업 생성 (상대 선발 손 고려) */
export function buildLineup(team, players, oppThrows = 'R') {
  const hitters = team.roster.map(id => players[id]).filter(p => p && !p.isPitcher && p.squad === '1군' && healthy(p));
  const val = p => battingValue(p) + ((oppThrows === 'L' ? p.bat.vsL : p.bat.vsR) - 52) * 0.3 - Math.max(0, (p.fatigue || 0) - 30) * 0.15;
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
export function gamePlan(team, players, sp, oppThrows, dayNo = null) {
  if (!team.depth) team.depth = buildDepth(team, players);
  const lineup = buildLineup(team, players, oppThrows);
  const d = team.depth;
  const avail = d.bullpen.filter(id => id !== sp && relieverAvailable(players[id], dayNo));
  // 벤치: 선발 라인업에 들지 않은 1군 야수(부상 제외) — 대타·대주자 후보
  const inLineup = new Set(lineup.map(l => l.id));
  const bench = team.roster.filter(id => { const p = players[id]; return p && !p.isPitcher && p.squad === '1군' && healthy(p) && !inLineup.has(id); });
  return { team, lineup, bench, sp, bullpen: avail, closer: d.closer, setup: d.setup, tactics: team.tactics || {} };
}

/** 감독 투수 운용 성향 라벨 (tactics.hook) */
export function pitchingStyle(hook = 50) {
  if (hook <= 35) return { key: 'trust', label: '선발 신뢰형', desc: '선발을 8회까지 끌고 가고, 잘 던지는 중간 투수에게 2이닝을 맡기며, 실점해도 쉽게 바꾸지 않음' };
  if (hook >= 65) return { key: 'quick', label: '빠른 교체형', desc: '리드 상황이면 6회부터 불펜을 가동하고, 구원이 1점만 줘도 동점 주자가 나가면 교체' };
  return { key: 'balanced', label: '균형형', desc: '7회부터 리드 상황 불펜 가동, 구원은 한 이닝씩, 2실점 위기에 교체' };
}

export { FIELD_POSITIONS };
