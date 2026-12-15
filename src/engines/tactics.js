// v0.6 팀 전술 · 감독 판단 도우미 (순수 함수)
// - 전술(team.tactics)은 구단의 기본 방침, 감독 성향은 그 위에 판단 성향을 더한다(effective).
// - 감독·코치 능력은 "판단의 정확도"로 작동한다: 실제 성공 확률을 얼마나 정확히 읽는지(perception).
//   능력치를 선수 능력에 더하는 보정은 쓰지 않는다.
// - 난수를 쓰지 않는다(판단 오차는 감독·선수·상황 해시로 결정) → 같은 상황이면 같은 판단, 경기 난수 흐름과 무관.
import { clamp } from '../core/rng.js';
import { TACTIC_DEFAULT, TACTIC_PRESETS, TACTIC_OPTIONS, TACTIC_RANGES, PERSONALITIES, MANAGER_KEYS } from '../data/manager-data.js';

export function h01(...parts) {
  let h = 2166136261;
  for (const ch of parts.join('|')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
/** 해시 기반 근사 정규 노이즈(평균 0, 표준편차 1) */
export function hnorm(...parts) {
  let s = 0;
  for (let i = 0; i < 4; i++) s += h01(...parts, i);
  return (s - 2) / 0.577;
}

const NUM_KEYS = Object.keys(TACTIC_DEFAULT).filter(k => typeof TACTIC_DEFAULT[k] === 'number');

/** 전술 정규화: 기본값 채우기 · 범위 제한 · 이전 버전(style) 변환 */
export function normalizeTactics(t = {}) {
  const o = { ...TACTIC_DEFAULT };
  for (const [k, v] of Object.entries(t || {})) if (k in TACTIC_DEFAULT) o[k] = v;
  // v0.5 이전: style(aggressive/conservative/balanced) → 추가 진루 성향
  if (t && t.style && t.running == null) o.running = t.style === 'aggressive' ? 62 : t.style === 'conservative' ? 38 : 50;
  for (const k of NUM_KEYS) {
    const [lo, hi] = TACTIC_RANGES[k] || [0, 100];
    o[k] = Math.round(clamp(Number(o[k]) || 0, lo, hi));
  }
  for (const [k, opts] of Object.entries(TACTIC_OPTIONS)) if (!(o[k] in opts)) o[k] = TACTIC_DEFAULT[k];
  if (t?.name) o.name = String(t.name).slice(0, 20);
  if (t?.preset) o.preset = t.preset;
  if (t?.style) o.style = t.style;
  return o;
}

/** 감독 성향 기울기를 더한 전술(AI 구단 기본 전술) */
export function personalityTactics(style, base = {}, weight = 1) {
  const tilt = PERSONALITIES[style]?.tilt || {};
  const o = normalizeTactics(base);
  for (const [k, v] of Object.entries(tilt)) {
    if (typeof v === 'number' && typeof TACTIC_DEFAULT[k] === 'number') {
      if (k === 'maxConsecutive' || k === 'greenLight' || k === 'tto') o[k] = v;
      else o[k] += v * weight;
    } else if (typeof v === 'string') o[k] = v;
  }
  return normalizeTactics(o);
}

/** 프리셋 적용(투수 교체 성향 hook 은 따로 정하지 않은 프리셋이면 유지) */
export function applyPreset(cur, key) {
  const p = TACTIC_PRESETS[key];
  if (!p) throw new Error('알 수 없는 전술 프리셋입니다.');
  const keepHook = p.set.hook == null ? { hook: cur?.hook ?? 50 } : {};
  return normalizeTactics({ ...TACTIC_DEFAULT, ...keepHook, ...p.set, preset: key });
}

/** 전술 값 검증(사용자 입력): 잘못된 키·값이면 오류 */
export function validateTactics(input) {
  const errors = [];
  for (const [k, v] of Object.entries(input || {})) {
    if (k === 'name' || k === 'preset') continue;
    if (!(k in TACTIC_DEFAULT)) { errors.push(`알 수 없는 항목: ${k}`); continue; }
    if (typeof TACTIC_DEFAULT[k] === 'number') {
      const n = Number(v);
      const [lo, hi] = TACTIC_RANGES[k] || [0, 100];
      if (!Number.isFinite(n) || n < lo || n > hi) errors.push(`${k}: ${lo}~${hi} 사이 숫자여야 합니다.`);
    } else if (!(v in TACTIC_OPTIONS[k])) errors.push(`${k}: 선택할 수 없는 값입니다.`);
  }
  return errors;
}

// ---------------- 감독 컨텍스트 ----------------
const DEFAULT_M = Object.fromEntries(MANAGER_KEYS.map(k => [k, 50]));
/**
 * 경기에서 쓰는 감독 정보: 성향·능력·전술·관련 코치 능력
 * team.manager 가 없거나 state 가 없으면 기본 감독(균형형, 능력 50)
 */
export function managerContext(state, team) {
  const staff = team?.club?.staff || [];
  const person = id => (id && state?.people?.[id]) || null;
  const mEntry = staff.find(s => s.role === 'manager');
  const mp = person(mEntry?.id);
  const coach = role => person(staff.find(s => s.role === role)?.id);
  const cab = (role, key) => coach(role)?.c?.[key] ?? 50;
  const tactics = normalizeTactics(team?.tactics);
  return {
    id: mp?.id || `MGR-${team?.id || 'X'}`,
    name: mp?.name || '감독',
    style: mp?.style || 'balanced',
    m: mp?.m || DEFAULT_M,
    interim: !!mEntry?.interim,
    coach: {
      running: cab('running', 'running'), data: Math.max(cab('data', 'data'), cab('head', 'data')), tactics: cab('head', 'tactics'),
      catching: cab('battery', 'catching'), pitching: cab('pitching', 'pitching')
    },
    tactics
  };
}

/** 실제로 쓰는 전술 값: 구단 전술 + 감독 성향(40%) */
export function eff(M, key) {
  const v = M?.tactics?.[key] ?? TACTIC_DEFAULT[key];
  const tilt = PERSONALITIES[M?.style]?.tilt?.[key];
  if (typeof v !== 'number') return v;
  if (typeof tilt !== 'number' || key === 'maxConsecutive' || key === 'greenLight' || key === 'tto') return v;
  return clamp(v + tilt * 0.4, 0, 100);
}
/** 전술 강도(0~100 → 0~2, 50 = 1) */
export const lvl = (M, key) => eff(M, key) / 50;

/** 판단 정확도(0~1): 감독 능력(+관련 코치) */
export function skill(M, abil, coachKey = null) {
  const a = M?.m?.[abil] ?? 50;
  const c = coachKey ? (M?.coach?.[coachKey] ?? 50) : a;
  return clamp(((a * 0.6 + c * 0.4) - 20) / 70, 0.05, 1);
}
/**
 * 감독이 읽는 확률 = 실제 확률 + 판단 오차. 오차는 감독·대상·상황별로 고정된 해시 값이고
 * 판단 정확도가 높을수록 작다(능력 90 ≈ ±1.5%p, 능력 30 ≈ ±9%p 표준편차).
 */
export function perceive(M, trueP, sk, ...key) {
  const sd = 0.1 * (1 - sk) + 0.012;
  return clamp(trueP + hnorm(M?.id || 'M', ...key) * sd, 0, 1);
}

// ---------------- 성공 확률(엔진과 같은 식) ----------------
export const STEAL_BASE = 0.735;
/** 도루 성공 확률: 주자 도루·주력, 포수 송구, 투수 견제·퀵모션, 견제 강도(holdRunners), 3루 도루 */
export function stealSuccessP({ runner, catcher, pitcher, toBase = 2, hold = 50, jump = 0 }) {
  return clamp(STEAL_BASE + jump + (runner.bat.steal - 55) * 0.007 + (runner.bat.speed - 55) * 0.003 - (catcher.field.arm - 55) * 0.005
    - (pitcher.pitch.hold - 50) * 0.003 - (toBase === 3 ? 0.04 : 0) - (hold - 50) * 0.0012, 0.3, 0.95);
}
/** 번트 기술(타자 능력에서 계산: 컨택·삼진 회피·주력, 투수는 낮음) */
export function buntSkill(p) {
  if (p.isPitcher) return 30;
  const b = p.bat;
  return clamp(b.contact * 0.45 + b.avoidK * 0.3 + b.speed * 0.1 + (b.style === '컨택형' ? 6 : b.style === '파워형' ? -6 : 0) + 8, 10, 95);
}
/** 희생번트 성공 확률: 번트 기술 − 수비 대응(1·3루수·투수, 번트 대비) */
export function sacBuntP(batter, defense, charge = 50) {
  return clamp(0.74 + (buntSkill(batter) - 55) * 0.006 - (defense - 55) * 0.003 - (charge - 50) * 0.0016, 0.4, 0.93);
}
/** 기습번트 안타 확률: 주력·번트 기술 vs 3루수 범위·전진 수비 */
export function buntHitP(batter, thirdRange, charge = 50) {
  return clamp(0.32 + (batter.bat.speed - 60) * 0.008 + (buntSkill(batter) - 55) * 0.004 - (thirdRange - 55) * 0.004 - (charge - 50) * 0.003, 0.05, 0.7);
}

/** 성향별 판단 문구 */
export const STYLE_LABEL = s => PERSONALITIES[s]?.label || '균형형';
