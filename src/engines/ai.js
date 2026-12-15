// 감독 AI: 1군 구성, 라인업·타순, 선발 로테이션, 불펜 보직
// v0.6: 감독(성향·능력)이 라인업을 짜고(최근 성적·컨디션·피로·휴식·플래툰·포지션 적합도·경기 중요도),
//       사용자가 저장한 라인업·불펜 보직·다음 선발을 우선 적용한다. AI·사용자 구단 모두 같은 함수.
import { battingValue, pitchingValue, defenseAt, FIELD_POSITIONS } from './player.js';
import { managerContext, eff, skill, hnorm } from './tactics.js';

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
export function relieverAvailable(p, dayNo, maxConsecutive = 3) {
  if (!p || p.injury) return false;
  if (dayNo == null) return (p.fatigue || 0) < 55;
  const u = recentUsage(p, dayNo);
  return u.consecutive < maxConsecutive && u.yesterday <= 30 && u.last3 <= 60 && (p.fatigue || 0) < 55;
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
  const auto = {
    rotation,
    rotationIdx: prev.rotationIdx ?? 0,
    closer: closer?.id ?? null,
    setup: pen.filter(p => p !== closer).slice(0, 2).map(p => p.id),
    bullpen: pen.map(p => p.id),
    long: pen.filter(p => p !== closer).sort((a, b) => b.pitch.stamina - a.pitch.stamina).slice(0, 2).filter(p => p.pitch.stamina >= 45).map(p => p.id),
    lefty: pen.filter(p => p !== closer && p.throws === 'L').sort((a, b) => b.pitch.vsL - a.pitch.vsL).slice(0, 2).map(p => p.id),
    lineup: null,
    nextStarter: prev.nextStarter ?? null
  };
  // v0.6: 사용자가 정한 보직(로테이션·마무리·필승조·롱릴리프·좌완 원포인트)은 1군·건강하면 유지
  const m = team.roles;
  if (m) {
    const ok = id => first.includes(players[id]) && players[id].isPitcher;
    if (m.rotation?.length) { const r = m.rotation.filter(ok); for (const id of auto.rotation) if (r.length < 5 && !r.includes(id)) r.push(id); auto.rotation = r.slice(0, 5); }
    const rest = id => ok(id) && !auto.rotation.includes(id);
    if (m.closer && rest(m.closer)) auto.closer = m.closer;
    for (const k of ['setup', 'long', 'lefty']) if (Array.isArray(m[k])) auto[k] = m[k].filter(rest).filter(id => id !== auto.closer);
    auto.bullpen = pen.filter(p => !auto.rotation.includes(p.id)).map(p => p.id);
    for (const id of rotation) if (!auto.rotation.includes(id) && !auto.bullpen.includes(id)) auto.bullpen.push(id);
  }
  return auto;
}

/** 그날 선발: 로테이션 순서대로, 피로·부상이면 건너뜀 */
export function pickStarter(team, players, dayNo = null) {
  const d = team.depth;
  // 사용자가 지정한 다음 경기 선발(충분히 쉬었고 건강하면)
  if (d.nextStarter) {
    const p = players[d.nextStarter];
    const id = d.nextStarter;
    d.nextStarter = null;
    if (p && healthy(p) && p.squad === '1군' && p.isPitcher && (p.fatigue || 0) < 30 && (dayNo == null || recentUsage(p, dayNo).daysSinceStart >= 5)) {
      const k = d.rotation.indexOf(id);
      if (k >= 0) d.rotationIdx = (k + 1) % d.rotation.length;
      return id;
    }
  }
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

/**
 * 감독이 보는 선발 가치: 타격 + 좌우 플래툰(전술 비중) + 최근 성적(성향별 비중) + 컨디션 − 피로 + 성향(베테랑·유망주·스타)
 * + 판단 오차(타자 운용 능력이 낮을수록 큼)
 */
export function lineupValue(M, p, oppThrows = 'R', week = 0) {
  const plat = ((oppThrows === 'L' ? p.bat.vsL : p.bat.vsR) - 52) * 0.3 * (M ? 0.5 + eff(M, 'platoon') / 100 : 1);
  const formW = !M ? 0 : M.style === 'data' ? 8 : M.style === 'star' ? 12 : 25;
  const style = M?.style;
  const bias = style === 'veteran' ? (p.age >= 31 ? 3 : p.age <= 25 ? -2 : 0)
    : style === 'youth' ? (p.age <= 25 && p.potential - p.ovr >= 5 ? 3.5 : p.age >= 32 ? -1.5 : 0)
    : style === 'star' ? (p.ovr >= 62 ? 3 : 0) : 0;
  const noise = M ? hnorm(M.id, 'lv', p.name, week) * 5 * (1 - skill(M, 'hitting')) : 0;
  return battingValue(p) + plat + (p.form || 0) * formW + ((p.condition ?? 100) - 100) * 0.1 - Math.max(0, (p.fatigue || 0) - 30) * 0.15 + bias + noise;
}
/** 휴식 판단: 피로가 쌓인 주전은 중요하지 않은 경기에서 쉰다(포수는 더 자주). 스타 중심 감독은 주력 선수를 잘 쉬게 하지 않음 */
export function needsRest(M, p, importance = 0) {
  if (importance >= 0.5) return false;
  const thr = (p.pos === 'C' ? 52 : 64) + (M?.style === 'star' && p.ovr >= 62 ? 15 : 0) + (M?.style === 'veteran' && p.age >= 31 ? -4 : 0) - (skill(M, 'manage') - 0.5) * 6;
  return (p.fatigue || 0) >= thr;
}

/** 라인업 생성 (상대 선발 손 고려). opts: { M(감독), importance, week } */
export function buildLineup(team, players, oppThrows = 'R', opts = {}) {
  const M = opts.M || null;
  let hitters = team.roster.map(id => players[id]).filter(p => p && !p.isPitcher && p.squad === '1군' && healthy(p));
  let rested = M ? hitters.filter(p => needsRest(M, p, opts.importance || 0)) : [];
  // 휴식: 남는 선수로 포수 자리를 채울 수 있을 때만 포수를 쉬게 한다
  if (rested.some(p => p.field.positions.C) && !hitters.some(p => !rested.includes(p) && p.field.positions.C)) rested = rested.filter(p => !p.field.positions.C);
  if (rested.length && hitters.length - rested.length >= 9) hitters = hitters.filter(p => !rested.includes(p));
  const val = M ? (p => lineupValue(M, p, oppThrows, opts.week || 0)) : (p => battingValue(p) + ((oppThrows === 'L' ? p.bat.vsL : p.bat.vsR) - 52) * 0.3 - Math.max(0, (p.fatigue || 0) - 30) * 0.15);
  const used = new Set();
  const lineup = [];
  for (const pos of ['C', 'SS', '2B', 'CF', '3B', 'RF', 'LF', '1B']) {
    const cand = hitters.filter(p => !used.has(p.id));
    if (!cand.length) break;
    cand.sort((a, b) => (val(b) * 0.65 + defenseAt(b, pos) * defW(pos) + posFit(b, pos)) - (val(a) * 0.65 + defenseAt(a, pos) * defW(pos) + posFit(a, pos)));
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
/** 포지션 적합도: 소화 경험이 없는 포지션은 크게 감점(포수는 사실상 불가) */
const posFit = (p, pos) => { const a = p.field.positions[pos] ?? 0; return a >= 0.5 ? 0 : (pos === 'C' ? -45 : ['SS', '2B', 'CF', '3B'].includes(pos) ? -14 : -7) * (1 - a * 2); };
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

export const LINEUP_POS = ['C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF', 'DH'];
/** 저장된(사용자) 라인업 검증: 9명·중복 없음·1군 건강한 야수·포지션 9개 한 번씩 */
export function validateLineup(team, players, lineup) {
  const errors = [];
  if (!Array.isArray(lineup) || lineup.length !== 9) return ['타순은 9명이어야 합니다.'];
  const ids = lineup.map(l => l.id);
  if (new Set(ids).size !== 9) errors.push('같은 선수를 두 번 넣을 수 없습니다.');
  const pos = lineup.map(l => l.pos);
  for (const x of LINEUP_POS) if (!pos.includes(x)) errors.push(`${x} 포지션이 비었습니다.`);
  for (const l of lineup) {
    const p = players[l.id];
    if (!p || p.teamId !== team.id) errors.push('우리 구단 선수가 아닙니다.');
    else if (p.isPitcher) errors.push(`${p.name}: 투수는 타순에 넣을 수 없습니다.`);
    else if (p.squad !== '1군') errors.push(`${p.name}: 1군 선수가 아닙니다.`);
    else if (!healthy(p)) errors.push(`${p.name}: 부상 중입니다.`);
  }
  return errors;
}
/** 저장 라인업을 오늘 쓸 수 있게 맞춤: 결장 선수 자리는 감독이 같은 포지션 최적 선수로 대체 */
export function resolveSavedLineup(team, players, saved, oppThrows, M) {
  const notes = [];
  const ok = l => { const p = players[l.id]; return p && p.teamId === team.id && !p.isPitcher && p.squad === '1군' && healthy(p); };
  const out = saved.map(l => ({ ...l }));
  const used = new Set(out.filter(ok).map(l => l.id));
  for (const l of out) {
    if (ok(l)) continue;
    const cand = team.roster.map(id => players[id]).filter(p => p && !p.isPitcher && p.squad === '1군' && healthy(p) && !used.has(p.id))
      .sort((a, b) => (lineupValue(M, b, oppThrows) * 0.6 + defenseAt(b, l.pos) * defW(l.pos) + posFit(b, l.pos)) - (lineupValue(M, a, oppThrows) * 0.6 + defenseAt(a, l.pos) * defW(l.pos) + posFit(a, l.pos)))[0];
    if (!cand) return null;
    notes.push(`${players[l.id]?.name || '?'} 결장 → ${cand.name}`);
    used.add(cand.id); l.id = cand.id;
  }
  return { lineup: out, notes };
}

/**
 * 경기 계획: 선발(sp)은 미리 정해서 넘기고, 상대 선발의 손에 맞춰 라인업을 짠다.
 * opts: { state, importance } — state 가 있으면 구단 감독(성향·능력)·전술·저장 라인업을 쓴다.
 */
export function gamePlan(team, players, sp, oppThrows, dayNo = null, opts = {}) {
  if (!team.depth) team.depth = buildDepth(team, players);
  const M = opts.state ? managerContext(opts.state, team) : null;
  const week = Math.floor((dayNo ?? 0) / 7);
  let lineup = null;
  const saved = team.lineupMode === 'manual' && team.lineups?.[oppThrows === 'L' ? 'L' : 'R'];
  if (saved && saved.length === 9) {
    const r = resolveSavedLineup(team, players, saved, oppThrows, M);
    if (r) { lineup = r.lineup; team.lineupNotes = r.notes; }
  }
  if (!lineup) lineup = buildLineup(team, players, oppThrows, M ? { M, importance: opts.importance || 0, week } : {});
  const d = team.depth;
  const maxC = M ? eff(M, 'maxConsecutive') : 3;
  const avail = d.bullpen.filter(id => id !== sp && relieverAvailable(players[id], dayNo, maxC));
  // 벤치: 선발 라인업에 들지 않은 1군 야수(부상 제외) — 대타·대주자 후보
  const inLineup = new Set(lineup.map(l => l.id));
  const bench = team.roster.filter(id => { const p = players[id]; return p && !p.isPitcher && p.squad === '1군' && healthy(p) && !inLineup.has(id); });
  return { team, lineup, bench, sp, bullpen: avail, closer: d.closer, setup: d.setup, long: d.long || [], lefty: d.lefty || [], tactics: team.tactics || {}, mgr: M || undefined };
}

/** 감독 투수 운용 성향 라벨 (tactics.hook) */
export function pitchingStyle(hook = 50) {
  if (hook <= 35) return { key: 'trust', label: '선발 신뢰형', desc: '선발을 8회까지 끌고 가고, 잘 던지는 중간 투수에게 2이닝을 맡기며, 실점해도 쉽게 바꾸지 않음' };
  if (hook >= 65) return { key: 'quick', label: '빠른 교체형', desc: '리드 상황이면 6회부터 불펜을 가동하고, 구원이 1점만 줘도 동점 주자가 나가면 교체' };
  return { key: 'balanced', label: '균형형', desc: '7회부터 리드 상황 불펜 가동, 구원은 한 이닝씩, 2실점 위기에 교체' };
}

export { FIELD_POSITIONS };
