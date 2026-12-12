// 선수 성장·노화 (기초 버전): 시즌 종료 시 나이·잠재력·출장 기회로 능력치 변화.
// 4단계에서 코치 능력·훈련·성격·부상 영향 등으로 확장 예정
import { clamp } from '../core/rng.js';
import { calcOvr } from './player.js';

const BAT_KEYS = ['contact', 'power', 'eye', 'avoidK', 'gap'];
const PIT_KEYS = ['stuff', 'movement', 'control'];

/** 나이별 기대 변화량 (능력치 포인트/시즌) */
export function ageDelta(age) {
  if (age <= 22) return 3.2;
  if (age <= 25) return 2.2;
  if (age <= 27) return 1.0;
  if (age <= 30) return 0;
  if (age <= 32) return -1.0;
  if (age <= 34) return -2.0;
  if (age <= 36) return -3.2;
  return -4.5;
}

/**
 * @param playing 0~1 출장 기회 (타석·이닝 비율)
 */
export function developPlayer(rng, p, playing = 0.5) {
  const before = p.ovr;
  const room = Math.max(0, p.potential - p.ovr);
  const base = ageDelta(p.age);
  const growth = base > 0 ? base * clamp(room / 15, 0.15, 1.4) * (0.7 + playing * 0.6) : base;
  const apply = (obj, k, spread = 2.2) => { obj[k] = Math.round(clamp(obj[k] + growth + rng.normal(0, spread), 20, 99)); };
  if (p.isPitcher) {
    for (const k of PIT_KEYS) apply(p.pitch, k);
    for (const x of p.pitch.pitches) x.rating = Math.round(clamp(x.rating + growth * 0.8 + rng.normal(0, 2), 20, 99));
    p.pitch.velocity = Math.round(clamp(p.pitch.velocity + (p.age <= 24 ? rng.normal(0.6, 1) : p.age >= 32 ? rng.normal(-0.8, 0.8) : rng.normal(0, 0.6)), 125, 162));
    if (p.age >= 31) p.pitch.stamina = Math.round(clamp(p.pitch.stamina - rng.int(0, 2), 20, 99));
  } else {
    for (const k of BAT_KEYS) apply(p.bat, k);
    const sp = p.age <= 26 ? rng.normal(0.3, 1) : rng.normal(-1.2 - Math.max(0, p.age - 30) * 0.3, 1);
    p.bat.speed = Math.round(clamp(p.bat.speed + sp, 20, 99));
    p.bat.steal = Math.round(clamp(p.bat.steal + sp * 0.8, 20, 99));
    p.field.range = Math.round(clamp(p.field.range + (p.age >= 30 ? -1.2 : 0.5) + rng.normal(0, 1.5), 20, 99));
  }
  p.age += 1;
  p.ovr = calcOvr(p);
  return p.ovr - before;
}

/** 은퇴 판정 */
export function shouldRetire(rng, p) {
  if (p.age >= 42) return true;
  if (p.age < 34) return false;
  const pr = (p.age - 33) * 0.09 + Math.max(0, 55 - p.ovr) * 0.025;
  return rng.chance(clamp(pr, 0, 0.95));
}
