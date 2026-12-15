// 부상 시스템: 8개 부위, 경미/보통/심각 단계, 치료 → 재활 → 복귀, 복귀 직후 재발 위험
import { clamp } from '../core/rng.js';
import { trainingInjuryMult } from './training.js';

/** 부상 유형: part(부위), 단계별 결장일 범위, 투수/야수 가중치 */
export const INJURY_TYPES = [
  { part: '근육', name: '옆구리 근육 손상', ranges: [[5, 12], [14, 30], [35, 60]], wP: 2.0, wB: 2.0 },
  { part: '햄스트링', name: '햄스트링 부상', ranges: [[5, 12], [14, 28], [40, 80]], wP: 0.6, wB: 2.6 },
  { part: '어깨', name: '어깨 부상', ranges: [[7, 15], [20, 45], [90, 200]], wP: 2.6, wB: 0.6 },
  { part: '팔꿈치', name: '팔꿈치 부상', ranges: [[7, 15], [21, 50], [200, 380]], wP: 2.4, wB: 0.4 },
  { part: '손목', name: '손목 부상', ranges: [[4, 10], [14, 30], [50, 100]], wP: 0.3, wB: 1.8 },
  { part: '허리', name: '허리 통증', ranges: [[3, 8], [10, 25], [40, 90]], wP: 1.4, wB: 1.6 },
  { part: '발목', name: '발목 염좌', ranges: [[3, 10], [12, 28], [40, 90]], wP: 0.7, wB: 1.6 },
  { part: '무릎', name: '무릎 부상', ranges: [[5, 12], [20, 45], [120, 280]], wP: 0.6, wB: 1.2 }
];
const SEVERITY = ['경미', '보통', '심각'];
export const REINJURY_DAYS = 20;

/**
 * 부상 위험(한 경기 출전 기준 확률)
 * ctx: { workload(출전 강도: 선발투수 2.5·구원 1·야수 1), pitches, gamesLast7, dayNo }
 */
export function injuryRisk(p, ctx = {}) {
  const base = p.isPitcher ? 0.0024 : 0.0016;
  const age = p.age >= 33 ? 1 + (p.age - 32) * 0.08 : p.age <= 22 ? 0.9 : 1;
  const fatigue = 1 + (p.fatigue || 0) / 110;
  const freq = 1 + Math.max(0, (ctx.gamesLast7 ?? 0) - 5) * 0.12;
  const pitches = p.isPitcher && ctx.pitches ? 1 + Math.max(0, ctx.pitches - 95) * 0.015 : 1;
  const recent = (p.injuryHistory || []).filter(h => ctx.dayNo != null && ctx.dayNo - (h.dayNo ?? -999) < 365).length;
  const history = 1 + recent * 0.25;
  const reinj = p.reinjury && ctx.dayNo != null && ctx.dayNo <= p.reinjury.until ? 1.8 : 1;
  const body = Math.exp((p.injuryProne - 50) / 30) * Math.exp(-((p.durability ?? 55) - 55) / 40) * Math.exp(-((p.recovery ?? 55) - 55) / 70);
  // v0.4: 훈련 강도·프로그램 배율 (기본 '보통'이면 1)
  return base * (ctx.workload ?? 1) * age * fatigue * freq * pitches * history * reinj * body * trainingInjuryMult(p) * (ctx.facility ?? 1); // v0.5: 시설·트레이너
}

/** 부상 판정. 반환: 새 부상 객체 또는 null */
export function rollInjury(rng, p, ctx = {}) {
  if (p.injury) return null;
  if (!rng.chance(injuryRisk(p, ctx))) return null;
  // 재발 위험 기간이면 같은 부위 우선
  const pool = INJURY_TYPES.map(t => [t, (p.isPitcher ? t.wP : t.wB) * (p.reinjury && p.reinjury.part === t.part ? 4 : 1)]);
  const t = rng.weighted(pool);
  const sevW = [[0, 0.62], [1, 0.3], [2, 0.08 * (p.age >= 32 ? 1.5 : 1)]];
  const sev = rng.weighted(sevW);
  const [lo, hi] = t.ranges[sev];
  const days = rng.int(lo, hi);
  return { part: t.part, name: `${t.name}(${SEVERITY[sev]})`, severity: SEVERITY[sev], days, total: days, phase: '치료' };
}

/** 부상 기록 + 적용 */
export function applyInjury(p, inj, { year, dayNo, date } = {}) {
  p.injury = inj;
  (p.injuryHistory ||= []).unshift({ year, dayNo, date, name: inj.name, part: inj.part, days: inj.total });
  if (p.injuryHistory.length > 30) p.injuryHistory.length = 30;
}

/** 하루 경과: 회복 능력·나이에 따라 재활 진행. 반환: 복귀했으면 true */
export function healDay(p, dayNo = null, facilityMult = 1) {
  if (!p.injury) return false;
  const speed = clamp(1 + ((p.recovery ?? 55) - 55) * 0.008 - Math.max(0, p.age - 32) * 0.02, 0.7, 1.35) * facilityMult; // v0.5: 의료 시설·트레이너
  p.injury.days -= speed;
  if (p.injury.days <= p.injury.total * 0.3 && p.injury.phase === '치료') p.injury.phase = '재활';
  if (p.injury.days <= 0) {
    p.reinjury = { part: p.injury.part, until: (dayNo ?? 0) + REINJURY_DAYS };
    p.injury = null;
    p.condition = Math.min(p.condition ?? 100, 92); // 복귀 직후 컨디션은 완전하지 않음
    return true;
  }
  return false;
}

export const daysLeft = inj => Math.max(1, Math.ceil(inj.days));
