// 부상 (기초 버전): 경기 출전 시 부상 위험 판정 → 결장 일수. 4단계에서 부위별 재활·재발 시스템으로 확장 예정
const TYPES = [
  { name: '햄스트링 염좌', min: 7, max: 25, w: 3, pitcher: false },
  { name: '손목 타박상', min: 3, max: 10, w: 3, pitcher: false },
  { name: '발목 염좌', min: 5, max: 20, w: 3, pitcher: null },
  { name: '허리 통증', min: 4, max: 15, w: 3, pitcher: null },
  { name: '옆구리 근육 손상', min: 14, max: 35, w: 2, pitcher: null },
  { name: '어깨 염증', min: 10, max: 40, w: 2, pitcher: true },
  { name: '팔꿈치 염증', min: 10, max: 45, w: 2, pitcher: true },
  { name: '팔꿈치 인대 손상', min: 120, max: 300, w: 0.25, pitcher: true },
  { name: '전방십자인대 손상', min: 150, max: 280, w: 0.1, pitcher: false }
];

/** 한 경기 출전 후 부상 판정. 반환: 부상 객체 또는 null */
export function rollInjury(rng, p, workload = 1) {
  const base = p.isPitcher ? 0.0026 : 0.0017; // 경기당
  const risk = base * workload * Math.exp((p.injuryProne - 50) / 25) * (p.age >= 33 ? 1.25 : 1) * (1 + (p.fatigue || 0) / 120);
  if (!rng.chance(risk)) return null;
  const pool = TYPES.filter(t => t.pitcher === null || t.pitcher === p.isPitcher);
  const t = rng.weighted(pool.map(x => [x, x.w]));
  const days = rng.int(t.min, t.max);
  return { name: t.name, days, total: days };
}

/** 하루 경과: 재활 진행 */
export function healDay(p) {
  if (!p.injury) return false;
  p.injury.days -= 1;
  if (p.injury.days <= 0) { p.injury = null; return true; }
  return false;
}
