// 선수 성장·노화
// 반영 요소: 현재 능력·잠재력·나이(선수별 전성기 나이)·출장 기회·훈련 방향·코치 능력·부상·컨디션·경기 경험·개인 성장 속도
// 안정장치: 능력치별 시즌 변화 ±7 제한, 잠재력을 크게 넘는 성장 억제, 모든 유망주가 성장하지는 않음(정체 확률)
import { clamp } from '../core/rng.js';
import { calcOvr, battingStyleOf, setUsage, stableKey } from './player.js';
import { hash01 } from './amateur.js';

export const BAT_KEYS = ['contact', 'power', 'eye', 'avoidK', 'gap'];
export const RUN_KEYS = ['speed', 'steal', 'baserun'];
export const FIELD_KEYS = ['range', 'glove', 'arm', 'dpTurn'];
export const PIT_KEYS = ['stuff', 'movement', 'control', 'clutch'];
export const TRAINING = { balanced: '균형', batting: '컨택', power: '파워', discipline: '선구안', running: '주루', defense: '수비', velocity: '구속', stuff: '구위', command: '제구', breaking: '변화구', stamina: '체력' };
export const TRAIN_TARGETS = {
  batting: ['contact', 'gap'], power: ['power', 'gap'], discipline: ['eye', 'avoidK'], running: ['speed', 'steal', 'baserun'], defense: ['range', 'glove', 'arm', 'dpTurn'],
  velocity: ['stuff'], stuff: ['stuff', 'movement'], command: ['control'], breaking: ['movement'], stamina: ['stamina']
};
export const MAX_DELTA = 7;

/** 나이에 따른 기본 변화량 (선수별 전성기 나이 기준) */
export function ageDelta(age, peakAge = 28) {
  const d = age - peakAge;
  if (d <= -6) return 3.2;
  if (d <= -3) return 2.3;
  if (d <= -1) return 1.2;
  if (d <= 2) return 0.2;
  return -Math.min(5, 0.9 + (d - 3) * 0.7);
}

/**
 * 시즌 종료 성장 처리
 * ctx: { playing 0~1, coach: { hitting, pitching, fielding, development } (20~80), training, injuredDays, games }
 * 반환: { before, after, changes: { key: delta } }
 */
export function developPlayer(rng, p, ctx = {}) {
  const playing = ctx.playing ?? 0.5;
  const coach = ctx.coach || {};
  const before = p.ovr;
  const peak = p.growth?.peakAge ?? 28;
  const rate = p.growth?.rate ?? 1;
  const base = ageDelta(p.age, peak);
  const room = p.potential - p.ovr;
  const coachDev = ((coach.development ?? 50) - 50) / 30; // -1 ~ +1
  const exp = p.serviceYears <= 3 ? 0.15 : 0;
  const injury = (ctx.injuredDays ?? 0) > 60 ? -0.8 : (ctx.injuredDays ?? 0) > 25 ? -0.3 : 0;
  const cond = ((p.morale ?? 70) - 70) * 0.01;
  // v0.4: 훈련 강도·시설·집중 육성 배율(ctx.trainMult, 기본 1)과 훈련 부작용(ctx.side: 능력치별 변화)
  const trainMult = ctx.trainMult ?? 1;
  const vol = p.growth?.vol ?? 1;
  let growth;
  if (base > 0) {
    growth = base * rate * clamp(room / 15, 0.1, 1.4) * (0.55 + playing * 0.45 + exp + coachDev * 0.25 + cond) * trainMult;
    const roll = rng.next();
    if (roll < 0.15) growth *= 0.2;        // 정체
    else if (roll > 0.95) growth *= 1.7;   // 급성장
  } else {
    growth = base * (1 - coachDev * 0.15) * (1.15 - rate * 0.15);
  }
  growth += injury;
  const focus = new Set(p.growth?.focus || []);
  const sideScale = clamp(growth / 1.5, 0, 1); // 부작용은 '성장 약간 ↓': 성장하는 만큼만 깎는다(성장이 끝난 선수는 영향 없음)
  const trainFocus = new Set(TRAIN_TARGETS[ctx.training] || []); // 훈련 프로그램 집중 능력치(타고난 성장 방향보다 약하게)
  const changes = {};
  const coachFor = k => (BAT_KEYS.includes(k) ? coach.hitting : FIELD_KEYS.includes(k) ? coach.fielding : PIT_KEYS.includes(k) || k === 'stamina' ? coach.pitching : 50) ?? 50;
  // v0.6: 담당 코치(타격코치 → 타격 능력, 투수코치 → 구위·변화구·제구, 수비·배터리코치 → 수비)의 능력별 배율(ctx.coachW)
  //       나이·훈련 프로그램 일치에 따라 크기가 다르고, 성장량 자체가 잠재력 여유·출전 시간에 비례
  const cw = ctx.coachW;
  const coachMult = k => (cw && cw[k] ? (growth >= 0 ? cw[k].up : cw[k].down) : 1 + ((coachFor(k) - 50) / 30) * 0.15 * Math.sign(growth));
  const apply = (obj, k, mult = 1) => {
    if (obj[k] == null) return;
    const w = (focus.has(k) ? 1.4 : trainFocus.has(k) ? 1.2 : 1) * coachMult(k);
    let d = growth * mult * w + rng.normal(0, 1.3 * vol) + (ctx.side?.[k] || 0) * sideScale;
    d = clamp(d, -MAX_DELTA, MAX_DELTA);
    const cap = p.potRatings?.[k];
    if (d > 0 && (cap != null ? obj[k] >= cap : obj[k] >= p.potential + 6)) d *= 0.2; // 잠재력(능력치별 잠재력이 있으면 그것)을 넘는 성장 억제
    if (d > 0 && obj[k] > 72) d *= clamp((95 - obj[k]) / 23, 0.1, 1); // 최상위 능력치는 오를수록 더 어렵게
    const nv = Math.round(clamp(obj[k] + d, 1, 100));
    if (nv !== obj[k]) changes[k] = nv - obj[k];
    obj[k] = nv;
  };
  if (p.isPitcher) {
    for (const k of PIT_KEYS) apply(p.pitch, k, k === 'clutch' ? 0.4 : 1);
    for (const k of ['vsL', 'vsR']) p.pitch[k] = Math.round(clamp(p.pitch[k] + rng.normal(0, 1) - (p.pitch[k] - 51.5) * 0.1, 1, 100));
    { // 체력: 20대 중반까지 조금 늘고 30대부터 감소
      let ds = clamp((p.age <= 26 ? 0.8 : p.age >= 31 ? -1 - (p.age - 31) * 0.3 : 0) + (focus.has('stamina') || trainFocus.has('stamina') ? 1 : 0) + rng.normal(0, 1) + (ctx.side?.stamina || 0) * sideScale, -MAX_DELTA, MAX_DELTA);
      if (ds > 0 && p.potRatings?.stamina != null && p.pitch.stamina >= p.potRatings.stamina) ds *= 0.2;
      const nv = Math.round(clamp(p.pitch.stamina + ds, 1, 100)); if (nv !== p.pitch.stamina) changes.stamina = nv - p.pitch.stamina; p.pitch.stamina = nv;
    }
    // 구종별 위력·제구는 투수 전체 구위·제구 변화를 따라가되 구종마다 약간씩 다르게
    // v0.6: 구종 지도(투수코치 구종·변화구 지도, 2군은 2군 투수코치) — 젊은 투수의 변화구 위력 발전
    const ars = ctx.arsenal != null ? ((ctx.arsenal - 50) / 30) * 0.9 * (ctx.ageF ?? 1) : 0;
    for (const x of p.pitch.pitches) {
      x.power = Math.round(clamp(x.power + (changes.stuff || 0) * 0.8 + rng.normal(0, 1) + (ctx.training === 'breaking' && x.type !== 'FB' && p.age <= 29 ? 1.2 * trainMult : 0) + (x.type !== 'FB' && p.age <= 30 ? ars : 0), 1, 100));
      x.control = Math.round(clamp(x.control + (changes.control || 0) * 0.8 + rng.normal(0, 1), 1, 100));
    }
    let dv = clamp(p.age <= 24 ? rng.normal(0.4, 0.9) : p.age >= 31 ? rng.normal(-0.9, 0.7) : rng.normal(0, 0.5), -3, 3);
    if (ctx.training === 'velocity' && p.age <= 27) dv += 0.7 * trainMult;
    if (p.potVelo != null && dv > 0 && p.pitch.velocity >= p.potVelo) dv *= 0.2; // 잠재 구속 한계
    p.pitch.velocity = Math.round(clamp(p.pitch.velocity + dv, 120, 165));
    for (const x of p.pitch.pitches) x.velo = Math.round(x.velo + dv);
    // 신인급 투수는 가끔 새 구종 습득
    if (p.age <= 27 && p.pitch.pitches.length < 5 && rng.chance((ctx.training === 'breaking' ? 0.2 : 0.08) * (ctx.arsenal != null ? clamp(1 + (ctx.arsenal - 50) / 50, 0.5, 1.6) : 1))) {
      const have = new Set(p.pitch.pitches.map(x => x.type));
      const cand = ['SL', 'CB', 'CH', 'FO'].filter(t => !have.has(t));
      if (cand.length) { const t = rng.pick(cand); p.pitch.pitches.push({ type: t, name: { SL: '슬라이더', CB: '커브', CH: '체인지업', FO: '포크볼' }[t], velo: p.pitch.velocity - 13, power: 40, control: 40, usage: 0 }); setUsage(null, p.pitch.pitches); changes.newPitch = t; }
    }
  } else {
    for (const k of BAT_KEYS) apply(p.bat, k);
    // v0.6: 주루코치 — 젊은 선수 주루 성장, 나이 든 선수 하락 완화
    const rc = ctx.running != null ? (ctx.running - 50) / 30 : 0;
    const runDelta = (p.age <= 26 ? 0.3 + rc * 0.4 : -1 - Math.max(0, p.age - 30) * 0.35 + rc * 0.15);
    for (const k of RUN_KEYS) { const d = clamp(runDelta + rng.normal(0, 1), -MAX_DELTA, MAX_DELTA); const nv = Math.round(clamp(p.bat[k] + d, 1, 100)); if (nv !== p.bat[k]) changes[k] = nv - p.bat[k]; p.bat[k] = nv; }
    for (const k of FIELD_KEYS) apply(p.field, k, growth > 0 ? 1 : 0.7);
    // v0.6: 포수 프레이밍·리드는 배터리코치 지도(난수 대신 성장량·코치 능력으로 결정)
    if (p.pos === 'C' && ctx.catching != null && p.field.framing != null) {
      const df = Math.round(clamp(growth * 0.5 * (1 + ((ctx.catching - 50) / 30) * 0.3) + ((ctx.catching - 50) / 30) * 0.6 * (ctx.ageF ?? 1), -3, 3));
      if (df) { p.field.framing = Math.round(clamp(p.field.framing + df, 1, 100)); changes.framing = df; }
    }
    // 좌우 상대 능력은 타고난 성향에 가까워 크게 변하지 않음 (작은 변동 + 평균 회귀) — 장기 시뮬레이션에서 누적 상승을 막기 위함
    for (const k of ['vsL', 'vsR']) p.bat[k] = Math.round(clamp(p.bat[k] + rng.normal(0, 1) - (p.bat[k] - 51.5) * 0.1, 1, 100));
    p.bat.style = battingStyleOf(p.bat);
  }
  p.age += 1;
  p.ovr = calcOvr(p);
  // 잠재력: 전성기 이후엔 현재 능력 쪽으로 수렴
  if (p.age > peak) p.potential = Math.max(p.ovr, Math.round(p.potential - 1.5));
  else p.potential = Math.max(p.potential, p.ovr);
  return { before, after: p.ovr, delta: p.ovr - before, changes };
}

/** 은퇴 판정 */
/**
 * v0.9 은퇴 확률(0~1). 나이 하나로 일괄 은퇴하지 않도록 여러 요인을 합친다.
 * - 나이: 33세 전후부터 가파르게 오른다. 선수마다 성향(해시, 난수 미사용)에 따라 체감 나이가 ±2세 다르다
 * - 기량: 30세 이상에서 OVR 52 미만이면 오른다(무소속은 나이와 무관)
 * - 출장 기회: 30세 이상이 지난 시즌 출장 비중 25% 미만이면 오른다
 * - 부상: 장기 부상 중이거나 부상 이력이 많으면 오른다
 * - 성향: 돈을 중시하는 선수는 조금 더 오래 뛴다(prefs.money)
 * - 계약: 남은 계약이 있으면 크게 낮아진다. 무소속(미계약)이면 크게 오르고, 미계약 기간이 길수록 더 오른다
 * ctx: { playing, yearsLeft, free, unsignedYears }
 */
export function retireChance(p, ctx = {}) {
  if (p.age >= 42) return 1;
  const free = !!ctx.free;
  if (!free && p.age < 30) return 0;
  const age = p.age - (hash01(stableKey(p), 'retire-drive') - 0.5) * 4;
  const playing = ctx.playing ?? 0.5;
  let pr = 0;
  if (age >= 33) pr += (age - 32.5) * 0.085;
  else if (age >= 30) pr += (age - 29.5) * 0.015;
  pr += Math.max(0, 52 - p.ovr) * (p.age >= 30 || free ? 0.03 : 0);
  if (p.age >= 30 && playing < 0.25) pr += (0.25 - playing) * 0.5;
  if (p.injury && p.injury.days > 150) pr += 0.2;
  if (p.age >= 30) pr += Math.max(0, (p.injuryHistory?.length || 0) - 3) * 0.03;
  if (p.prefs?.money) pr *= clamp(1.25 - p.prefs.money * 0.25, 0.85, 1.15);
  if (ctx.yearsLeft > 0) pr *= 0.35;
  if (free) pr += 0.12 + 0.15 * (ctx.unsignedYears || 0) + (p.age >= 30 ? 0.15 : 0);
  return clamp(pr, 0, 0.97);
}
export function shouldRetire(rng, p, ctx = {}) {
  const pr = retireChance(p, ctx);
  return pr >= 1 || (pr > 0 && rng.chance(pr));
}
