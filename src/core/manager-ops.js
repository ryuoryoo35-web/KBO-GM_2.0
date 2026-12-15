// v0.6 사용자 명령: 전술 · 프리셋 · 사용자 전술 저장 · 라인업(수동/자동) · 투수 보직 · 다음 선발
// 모든 값은 경기 엔진이 실제로 읽는 team.tactics · team.lineups · team.roles · team.depth 에 저장된다.
import { normalizeTactics, validateTactics, applyPreset, managerContext } from '../engines/tactics.js';
import { buildDepth, buildLineup, validateLineup, recentUsage } from '../engines/ai.js';
import { TACTIC_PRESETS } from '../data/manager-data.js';

const team = (state, id) => { const t = state.teams.find(x => x.id === id); if (!t) throw new Error('구단을 찾을 수 없습니다.'); return t; };

export function setTactics(state, teamId, input) {
  const t = team(state, teamId);
  const errs = validateTactics(input);
  if (errs.length) throw new Error(errs.join(' / '));
  t.tactics = normalizeTactics({ ...t.tactics, ...input, preset: null });
  delete t.tactics.preset;
  return t.tactics;
}
export function setTacticPreset(state, teamId, key) {
  const t = team(state, teamId);
  if (key.startsWith('custom:')) {
    const c = (t.customTactics || []).find(x => x.name === key.slice(7));
    if (!c) throw new Error('저장된 전술을 찾을 수 없습니다.');
    t.tactics = normalizeTactics({ ...c.tactics, name: c.name });
  } else t.tactics = applyPreset(t.tactics, key);
  return t.tactics;
}
export function saveCustomTactic(state, teamId, name) {
  const t = team(state, teamId);
  const nm = String(name || '').trim().slice(0, 20);
  if (!nm) throw new Error('전술 이름을 입력하세요.');
  t.customTactics ||= [];
  const i = t.customTactics.findIndex(x => x.name === nm);
  if (i < 0 && t.customTactics.length >= 8) throw new Error('사용자 전술은 8개까지 저장할 수 있습니다.');
  const rec = { name: nm, tactics: normalizeTactics(t.tactics) };
  if (i >= 0) t.customTactics[i] = rec; else t.customTactics.push(rec);
  t.tactics.name = nm;
  return rec;
}
export function deleteCustomTactic(state, teamId, name) {
  const t = team(state, teamId);
  t.customTactics = (t.customTactics || []).filter(x => x.name !== name);
}
export const presetList = () => Object.entries(TACTIC_PRESETS).map(([k, v]) => ({ key: k, label: v.label }));

/** 라인업 방식: auto(감독 AI) · manual(사용자 저장 라인업, 상대 선발 우/좌 별도) */
export function setLineupMode(state, teamId, mode) {
  const t = team(state, teamId);
  if (!['auto', 'manual'].includes(mode)) throw new Error('알 수 없는 라인업 방식입니다.');
  if (mode === 'manual' && !(t.lineups?.R?.length === 9 || t.lineups?.L?.length === 9)) throw new Error('먼저 수동 라인업을 저장하세요.');
  t.lineupMode = mode;
}
export function setManualLineup(state, teamId, hand, lineup) {
  const t = team(state, teamId);
  if (!['R', 'L'].includes(hand)) throw new Error('상대 선발(우완/좌완)을 고르세요.');
  const errs = validateLineup(t, state.players, lineup);
  if (errs.length) throw new Error(errs.join(' / '));
  t.lineups ||= {};
  t.lineups[hand] = lineup.map(l => ({ id: l.id, pos: l.pos }));
  return t.lineups[hand];
}
/** 감독 AI가 오늘 짤 라인업(미리보기·수동 라인업 시작점) */
export function autoLineup(state, teamId, hand = 'R') {
  const t = team(state, teamId);
  return buildLineup(t, state.players, hand, { M: managerContext(state, t), importance: 0, week: Math.floor((state.dayNo || 0) / 7) });
}

/** 투수 보직 직접 지정(null = 감독 AI 자동) */
export function setPitchingRoles(state, teamId, roles) {
  const t = team(state, teamId);
  if (roles == null) { t.roles = null; t.depth = buildDepth(t, state.players); return t.depth; }
  const P = id => state.players[id];
  const okP = id => { const p = P(id); return p && p.teamId === t.id && p.isPitcher; };
  const out = {};
  if (roles.rotation) { out.rotation = [...new Set(roles.rotation.filter(Boolean))]; if (!out.rotation.every(okP)) throw new Error('로테이션에 우리 구단 투수만 넣을 수 있습니다.'); if (out.rotation.length > 5) throw new Error('선발 로테이션은 5명까지입니다.'); }
  if (roles.closer) { if (!okP(roles.closer)) throw new Error('마무리는 우리 구단 투수여야 합니다.'); out.closer = roles.closer; }
  for (const k of ['setup', 'long', 'lefty']) if (roles[k]) { out[k] = [...new Set(roles[k].filter(Boolean))].slice(0, k === 'setup' ? 3 : 2); if (!out[k].every(okP)) throw new Error('불펜 보직에는 우리 구단 투수만 넣을 수 있습니다.'); }
  if (out.lefty?.some(id => P(id).throws !== 'L')) throw new Error('좌완 원포인트는 좌완 투수만 지정할 수 있습니다.');
  if (out.closer && out.rotation?.includes(out.closer)) throw new Error('선발 로테이션 투수를 마무리로 쓸 수 없습니다.');
  t.roles = out;
  t.depth = buildDepth(t, state.players);
  return t.depth;
}
export function setNextStarter(state, teamId, pid) {
  const t = team(state, teamId);
  const p = state.players[pid];
  if (!p || p.teamId !== t.id || !p.isPitcher || p.squad !== '1군') throw new Error('1군 투수만 다음 선발로 지정할 수 있습니다.');
  if (p.injury) throw new Error('부상 중인 투수입니다.');
  const u = recentUsage(p, state.dayNo || 0);
  if (u.daysSinceStart < 5) throw new Error(`${p.name}: 마지막 선발 후 ${u.daysSinceStart}일 — 4일 이상 쉬어야 합니다.`);
  t.depth ||= buildDepth(t, state.players);
  t.depth.nextStarter = pid;
  return pid;
}
