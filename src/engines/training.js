// 훈련 · 육성 · 포지션 전환 · 성장 이력 · AI 육성 판단
import { clamp } from '../core/rng.js';
import { TRAINING, TRAIN_TARGETS } from './development.js';
import { calcOvr, POS_KO } from './player.js';
import { hash01 } from './amateur.js';
import { facilityTrainMult } from './finance.js';
import { coachGrowthContext } from '../core/coaching.js';
import { perceivedPotential } from './scouting.js';

export const HITTER_PROGRAMS = ['balanced', 'batting', 'power', 'discipline', 'defense', 'running'];
export const PITCHER_PROGRAMS = ['balanced', 'velocity', 'stuff', 'command', 'breaking', 'stamina'];
export const PROGRAM_DESC = {
  balanced: '모든 능력 고르게 (부작용 없음)',
  batting: '컨택·갭 파워 ↑ / 파워 성장 약간 ↓', power: '파워·갭 ↑ / 컨택·삼진 억제 약간 ↓, 주력 ↓',
  discipline: '선구안·삼진 억제 ↑ / 파워 성장 약간 ↓', defense: '수비 범위·포구·송구 ↑ / 타격 성장 약간 ↓', running: '주력·도루·주루 ↑ / 파워 성장 약간 ↓',
  velocity: '구속·구위 ↑ / 제구 약간 ↓, 부상 위험 ↑', stuff: '구위·무브먼트 ↑ / 제구 약간 ↓', command: '제구 ↑ / 구위 성장 약간 ↓',
  breaking: '변화구 위력·새 구종 습득 확률 ↑ / 구속 성장 ↓', stamina: '체력 ↑ / 구위 성장 약간 ↓'
};
// 훈련 부작용(시즌 성장량에 더해지는 능력치별 변화)과 부상 위험 배율
export const PROGRAM_SIDE = {
  batting: { power: -0.6 }, power: { contact: -0.5, avoidK: -0.6 }, discipline: { power: -0.4 }, defense: { contact: -0.4, power: -0.3 }, running: { power: -0.5 },
  velocity: { control: -0.8 }, stuff: { control: -0.5 }, command: { stuff: -0.4 }, breaking: {}, stamina: { stuff: -0.3 }
};
export const PROGRAM_INJURY = { velocity: 1.15, power: 1.05, stamina: 1.05 };
export const INTENSITY = {
  light: { label: '가볍게', growth: 0.85, injury: 0.85, fatigue: 0 },
  normal: { label: '보통', growth: 1, injury: 1, fatigue: 0 },
  intense: { label: '강하게', growth: 1.15, injury: 1.3, fatigue: 1.5 }
};
export { TRAINING, TRAIN_TARGETS };

export function programsFor(p) { return p.isPitcher ? PITCHER_PROGRAMS : HITTER_PROGRAMS; }

/** 훈련 강도·프로그램에 따른 부상 위험 배율 (기본 '보통·균형'이면 1 → 기존 밸런스 그대로) */
export function trainingInjuryMult(p) {
  return (INTENSITY[p.intensity]?.injury ?? 1) * (PROGRAM_INJURY[p.training] ?? 1);
}

export function setTraining(state, teamId, pid, program, intensity) {
  const p = state.players[pid];
  if (!p || p.teamId !== teamId) throw new Error('우리 구단 선수가 아닙니다.');
  if (program != null) {
    if (!programsFor(p).includes(program)) throw new Error(`${p.isPitcher ? '투수' : '타자'}에게 맞지 않는 훈련 프로그램입니다.`);
    p.training = program;
  }
  if (intensity != null) {
    if (!INTENSITY[intensity]) throw new Error('알 수 없는 훈련 강도입니다.');
    p.intensity = intensity;
  }
  return p;
}

/** 시설 수준(20~80): 재정 수준 기반 초기값 */
export function initFacilities(team) {
  if (team.facilities) return team.facilities;
  const base = team.wealth === 'HIGH' ? 57 : team.wealth === 'LOW' ? 47 : 52;
  const j = Math.round((hash01(team.id, 'fac') - 0.5) * 12);
  team.facilities = { training: clamp(base + j, 20, 80), medical: clamp(base - j, 20, 80) };
  return team.facilities;
}

/** 성장 계산용 컨텍스트 (development.developPlayer 에 전달) */
export function devContext(state, team, p, playing) {
  const fac = team?.facilities?.training ?? 50;
  const inten = INTENSITY[p.intensity] || INTENSITY.normal;
  // v0.5: 구단 재정 데이터가 있으면 시설 8종 중 훈련 관련 시설(실내·야외·웨이트·2군)과 육성 투자액으로 계산
  const facMult = team?.club ? facilityTrainMult(state, team, p) : 1 + (fac - 50) / 300;
  const mult = inten.growth * facMult * (p.focusDev ? 1.08 : 1);
  // v0.6: 코칭스태프 인물 능력 → 능력치별 성장 배율·육성·주루·구종·포수 지도
  const cg = coachGrowthContext(state, team, p);
  const coach = cg ? { ...(team?.coaches || {}), development: cg.development } : team?.coaches;
  return {
    playing, coach, training: p.training || 'balanced', injuredDays: p.seasonInjDays || 0, trainMult: mult, side: PROGRAM_SIDE[p.training],
    ...(cg ? { coachW: cg.w, running: cg.running, arsenal: cg.arsenal, catching: cg.catching, ageF: cg.ageF } : {})
  };
}

const KEYS_H = ['contact', 'power', 'eye', 'avoidK', 'speed', 'range', 'glove', 'arm'];
const KEYS_P = ['stuff', 'movement', 'control', 'stamina'];
export function snapshot(p) {
  const o = {};
  for (const k of p.isPitcher ? KEYS_P : KEYS_H) o[k] = p.isPitcher ? p.pitch[k] : (p.bat[k] ?? p.field[k]);
  if (p.isPitcher) o.velocity = p.pitch.velocity;
  return o;
}
/**
 * 시즌 성장 이력 기록 (저장 용량을 위해 압축 형식):
 * { year, age, ovr:[전,후], pot:[전,후], after:{능력치}, diff:{변화}, eval, training, intensity, injuredDays, playing, squad }
 * 전년도 능력치는 after - diff 로 복원한다(beforeOf). 32세 이상은 기록하지 않는다(성장 단계 이후).
 */
export function recordGrowth(state, p, before, ctx) {
  if (p.age > 31) { if (p.devHistory && p.age > 34) delete p.devHistory; return; }
  const after = snapshot(p);
  const diff = {};
  for (const k of Object.keys(after)) if (after[k] !== before.r[k]) diff[k] = after[k] - before.r[k];
  const d = p.ovr - before.ovr;
  const evalTxt = d >= 5 ? '급성장' : d >= 2 ? '성장' : d >= -1 ? '정체' : d >= -4 ? '하락' : '급락';
  (p.devHistory ||= []).push({
    year: state.year, age: p.age, ovr: [before.ovr, p.ovr], pot: [before.pot, p.potential], after, diff, eval: evalTxt,
    training: ctx.training, intensity: p.intensity || 'normal', injuredDays: ctx.injuredDays || 0, playing: Math.round((ctx.playing || 0) * 100) / 100, squad: before.squad
  });
  if (p.devHistory.length > 6) p.devHistory.splice(0, p.devHistory.length - 6);
}
export function beforeOf(h) {
  const o = {};
  for (const [k, v] of Object.entries(h.after)) o[k] = v - (h.diff[k] || 0);
  return o;
}

// ---------------- 포지션 전환 ----------------
export const CONVERSIONS = { SS: ['2B', '3B'], '3B': ['1B'], '2B': ['1B'], LF: ['1B'], CF: ['1B', 'LF', 'RF'], RF: ['1B'], C: ['1B'], SP: ['RP'], RP: ['SP'] };

/** 전환 적성(0~1): 신체 능력·수비 능력·기존 경험 */
export function conversionAptitude(p, to) {
  if (p.isPitcher) {
    if (to === 'RP') return clamp(0.55 + (p.pitch.stuff - 50) * 0.01 + (p.pitch.velocity - 145) * 0.015, 0.2, 0.95);
    return clamp(0.3 + (p.pitch.stamina - 40) * 0.012 + (p.pitch.pitches.length - 2) * 0.08 + (p.pitch.control - 50) * 0.006, 0.05, 0.9);
  }
  const f = p.field;
  const exp = f.positions[to] ?? 0;
  const phys = to === '1B' ? (f.glove * 0.6 + (p.heightCm - 175) * 1.2) : to === '2B' ? (f.range * 0.5 + f.dpTurn * 0.5) : to === '3B' ? (f.arm * 0.5 + f.glove * 0.5) : (f.range * 0.6 + p.bat.speed * 0.4);
  return clamp(0.35 + (phys - 50) * 0.01 + exp * 0.3, 0.1, 0.95);
}

export function startConversion(state, teamId, pid, to) {
  const p = state.players[pid];
  if (!p || p.teamId !== teamId) throw new Error('우리 구단 선수가 아닙니다.');
  if (p.conversion && !p.conversion.done) throw new Error(`${p.name}: 이미 ${POS_KO[p.conversion.to]} 전환 훈련 중입니다.`);
  const allowed = CONVERSIONS[p.pos] || [];
  if (!allowed.includes(to)) throw new Error(`${POS_KO[p.pos]} → ${POS_KO[to] || to} 전환은 지원하지 않습니다 (가능: ${allowed.map(x => POS_KO[x]).join(', ') || '없음'}).`);
  if (to === 'SP' && p.pitch.stamina < 35) throw new Error('체력이 부족해 선발 전환이 어렵습니다 (체력 35 이상 필요).');
  const apt = conversionAptitude(p, to);
  p.conversion = { from: p.pos, to, startYear: state.year, startDay: state.dayNo || 0, progress: 0, required: Math.round(60 + (1 - apt) * 80), apt: Math.round(apt * 100) / 100, games: 0, done: false, success: null };
  return p.conversion;
}
export function cancelConversion(state, teamId, pid) {
  const p = state.players[pid];
  if (!p || p.teamId !== teamId || !p.conversion || p.conversion.done) throw new Error('진행 중인 전환 훈련이 없습니다.');
  p.conversion = { ...p.conversion, done: true, success: false, note: '중단' };
}

/** 하루 진행: 전환 훈련 일수(2군 경기 출전이 있으면 더 빠름). 기간을 채우면 성공 판정 */
export function conversionDay(state, p, rng) {
  const c = p.conversion;
  if (!c || c.done) return null;
  c.progress += 1 + (c.games ? Math.min(1, c.games / 40) * 0.5 : 0);
  if (c.progress < c.required) return null;
  c.done = true;
  c.success = rng.next() < clamp(0.25 + c.apt * 0.7, 0.2, 0.95);
  c.endYear = state.year;
  if (c.success) applyConversion(p, c.to);
  return c;
}
/** 전환 성공: 새 포지션 수비 적성은 낮게 시작해 경험(시즌)마다 오른다 */
export function applyConversion(p, to) {
  if (p.isPitcher) {
    if (to === 'RP') { p.pitch.aptRP = Math.max(p.pitch.aptRP, 58); p.pos = 'RP'; }
    else { p.pitch.aptSP = Math.max(p.pitch.aptSP, 55); p.pos = 'SP'; }
  } else {
    const prev = p.pos;
    p.field.positions[to] = Math.max(p.field.positions[to] ?? 0, 0.62);
    p.field.positions[prev] = Math.max(0.5, (p.field.positions[prev] ?? 1) - 0.1);
    p.pos = to;
    p.field.subPositions = Object.keys(p.field.positions).filter(k => k !== to);
  }
  p.conversion.targetApt = Math.round(clamp(0.7 + p.conversion.apt * 0.3, 0.7, 1) * 100) / 100;
  p.ovr = calcOvr(p);
}
/** 시즌 경험: 전환한 포지션 적성이 목표치까지 오른다 */
export function conversionExperience(p) {
  const c = p.conversion;
  if (!c?.success || p.isPitcher) return;
  const cur = p.field.positions[c.to] ?? 0.62;
  const target = c.targetApt ?? 0.9;
  if (cur < target) { p.field.positions[c.to] = Math.round(Math.min(target, cur + 0.08) * 100) / 100; p.ovr = calcOvr(p); }
}

// ---------------- AI 육성 판단 ----------------

/** 가장 키울 가치가 큰 능력(잠재력-현재 차이)을 훈련 대상으로. 육성 코치가 약하면 판단이 덜 정확하다 */
export function bestProgram(p, quality = 50, seed = '') {
  const progs = programsFor(p).filter(x => x !== 'balanced');
  const target = { batting: ['contact'], power: ['power'], discipline: ['eye', 'avoidK'], defense: ['range', 'glove', 'arm'], running: ['speed'], velocity: ['stuff'], stuff: ['stuff', 'movement'], command: ['control'], breaking: ['movement'], stamina: ['stamina'] };
  const cur = k => (p.isPitcher ? p.pitch[k] : (p.bat[k] ?? p.field[k]));
  const gapOf = prog => {
    const ks = target[prog];
    const g = ks.reduce((a, k) => a + ((p.potRatings?.[k] ?? (cur(k) + 6)) - cur(k)), 0) / ks.length;
    if (prog === 'stamina' && p.pos !== 'SP') return g * 0.3;
    if (prog === 'velocity') return (p.potVelo != null ? (p.potVelo - p.pitch.velocity) * 1.5 : 2) + (p.age > 25 ? -5 : 0);
    if (prog === 'defense' && ['1B', 'LF', 'RF', 'DH'].includes(p.pos)) return g * 0.6;
    return g;
  };
  const noise = (60 - quality) / 6; // 코치 능력이 낮으면 판단 잡음 ↑
  const key = p.scoutSeed ?? `${p.name}:${p.heightCm}:${p.weightKg}:${p.bats}${p.throws}`; // 결정적(타임스탬프 id 미사용)
  const scored = progs.map(prog => [prog, gapOf(prog) + (hash01(key, seed, prog) - 0.5) * noise]);
  scored.sort((a, b) => b[1] - a[1]);
  return scored[0][1] > 2 ? scored[0][0] : 'balanced';
}

/**
 * AI 구단 육성 계획(오프시즌): 훈련 프로그램·강도, 집중 육성 유망주 지정, 포지션 전환.
 * - 유망주를 방치하지 않도록 25세 이하 전원에게 프로그램을 배정한다.
 * - 육성 품질 = 육성 코치 + 훈련 시설 → 장기적인 구단 간 육성 성과 차이
 */
export function aiDevelopmentPlan(state, team) {
  const quality = ((team.coaches?.development ?? 50) + (team.facilities?.training ?? 50)) / 2;
  const players = [...team.roster, ...(team.devRoster || [])].map(id => state.players[id]).filter(p => p && !p.retired);
  for (const p of players) {
    if (p.age <= 27) p.training = bestProgram(p, quality, `${state.year}`);
    else if (!p.training || p.training === 'velocity') p.training = 'balanced';
    const fragile = (p.injuryProne ?? 50) >= 65 || (p.injuryHistory?.length || 0) >= 3;
    p.intensity = fragile ? 'light' : (p.age <= 23 && (p.durability ?? 55) >= 60 && quality >= 50) ? 'intense' : 'normal';
    p.focusDev = false;
  }
  // 집중 육성: 잠재력-현재 차이가 크고 젊은 상위 3명
  const pp = p => perceivedPotential(state, team.id, p); // v0.9: 숨은 잠재력 대신 구단이 아는 추정치
  const prospects = players.filter(p => p.age <= 24 && pp(p) - p.ovr >= 6).sort((a, b) => (pp(b) * 1.2 - b.age) - (pp(a) * 1.2 - a.age));
  for (const p of prospects.slice(0, 3)) p.focusDev = true;
  // 포지션 전환: 같은 포지션에 더 나은 선수가 2명 이상 있어 막힌 젊은 선수 → 팀에 부족한 포지션으로 (구단당 연 1명)
  const hitters = players.filter(p => !p.isPitcher);
  let converted = players.filter(p => p.conversion && !p.conversion.done).length;
  for (const p of prospects.filter(x => !x.isPitcher)) {
    if (converted >= 1) break;
    if (p.conversion && (!p.conversion.done || p.conversion.startYear >= state.year - 1)) continue;
    const better = hitters.filter(q => q.pos === p.pos && q !== p && q.ovr > p.ovr + 3).length;
    if (better < 2) continue;
    const opts = (CONVERSIONS[p.pos] || []).map(to => ({ to, depth: hitters.filter(q => q.pos === to && q.ovr >= p.ovr).length, apt: conversionAptitude(p, to) })).filter(x => x.depth <= 1 && x.apt >= 0.45);
    if (!opts.length) continue;
    opts.sort((a, b) => a.depth - b.depth || b.apt - a.apt);
    try { startConversion(state, team.id, p.id, opts[0].to); converted++; } catch { /* 조건 불충족 */ }
  }
}

/** 사용자 구단 기본값: 새로 들어온 선수만 기본 훈련으로 (사용자가 정한 값은 유지) */
export function defaultTraining(p) {
  if (!p.training) p.training = 'balanced';
  if (!p.intensity) p.intensity = 'normal';
}
