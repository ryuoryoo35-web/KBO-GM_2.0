// 선수 데이터 · 생성 · 능력치 · 종합평가(OVR)
// 능력치 척도: 0~100 (생성 시 20~99, 1군 평균 ≈ 55). 모든 선수는 고유 id로 구분되며 이름은 중복될 수 있다.
import { clamp } from '../core/rng.js';
import { FAMILY_NAMES, GIVEN_NAMES, FOREIGN_NAMES, FOREIGN_NATIONS, PERSONALITIES } from '../data/names.js';

export const PLAYER_DATA_VERSION = 2;
export const FIELD_POSITIONS = ['C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'];
export const POS_KO = { SP: '선발', RP: '구원', CL: '마무리', C: '포수', '1B': '1루수', '2B': '2루수', '3B': '3루수', SS: '유격수', LF: '좌익수', CF: '중견수', RF: '우익수', DH: '지명' };
/** 구종: FB 직구, SL 슬라이더, CB 커브, CH 체인지업, FO 포크볼, OT 기타 변화구(커터·싱커·투심 등) */
export const PITCH_KO = { FB: '직구', SL: '슬라이더', CB: '커브', CH: '체인지업', FO: '포크볼', OT: '기타' };
export const OTHER_PITCH_NAMES = ['커터', '싱커', '투심', '스플리터', '너클커브'];
export const BATTING_STYLES = ['컨택형', '파워형', '균형형', '선구형', '스피드형'];
export const BAT_DIRECTIONS = { pull: '당겨치기', center: '중앙', spray: '밀어치기·확산' };
export const INJURY_PARTS = ['근육', '햄스트링', '어깨', '팔꿈치', '손목', '허리', '발목', '무릎'];

const POS_DEF_WEIGHT = { C: 0.30, SS: 0.28, '2B': 0.22, CF: 0.22, '3B': 0.18, RF: 0.12, LF: 0.10, '1B': 0.06, DH: 0 };
const POS_NEIGHBORS = {
  C: { '1B': 0.6 }, '1B': { LF: 0.5, RF: 0.5, '3B': 0.4 }, '2B': { SS: 0.8, '3B': 0.7, '1B': 0.7 }, '3B': { '1B': 0.85, SS: 0.6, '2B': 0.6 },
  SS: { '2B': 0.95, '3B': 0.9, CF: 0.5 }, LF: { RF: 0.9, CF: 0.6, '1B': 0.5 }, CF: { LF: 0.95, RF: 0.95 }, RF: { LF: 0.95, CF: 0.65, '1B': 0.5 }
};
const BASE_VELO = { FB: 0, SL: -11, CB: -20, CH: -14, FO: -12, OT: -5 };

export const r100 = v => Math.round(clamp(v, 0, 100));
export const rating = (rng, mean = 55, sd = 10) => Math.round(clamp(rng.normal(mean, sd), 20, 99));

let idCounter = 0;
export function newPlayerId(rng) {
  idCounter += 1;
  return `p${Date.now().toString(36).slice(-4)}${idCounter.toString(36)}${rng.int(0, 46655).toString(36)}`;
}

/** 해시용 결정적 선수 키: 선수 id는 생성 시각을 포함하므로 재현성이 필요한 판단에는 쓰지 않는다. */
export const stableKey = p => p.scoutSeed ?? `${p.name}:${p.heightCm}:${p.bats}${p.throws}:${p.pos}`;

export function makeName(rng, used, foreign = false) {
  for (let i = 0; i < 50; i++) {
    const n = foreign ? rng.pick(FOREIGN_NAMES) : rng.pick(FAMILY_NAMES) + rng.pick(GIVEN_NAMES);
    if (!used || !used.has(n)) { used && used.add(n); return n; }
  }
  // 이름이 겹쳐도 id가 달라 다른 선수로 구분된다 (동명이인 허용)
  return foreign ? rng.pick(FOREIGN_NAMES) : rng.pick(FAMILY_NAMES) + rng.pick(GIVEN_NAMES);
}

export function growthStage(age) {
  if (age <= 23) return '유망주';
  if (age <= 26) return '성장기';
  if (age <= 31) return '전성기';
  if (age <= 34) return '하락기';
  return '노쇠기';
}

/** 좌우 상대 능력 생성: 타자는 반대손 투수에 강하고, 투수는 같은손 타자에 강한 것이 일반적 */
function platoonPair(rng, hand, isPitcher) {
  const gap = Math.max(0, rng.normal(isPitcher ? 8 : 7, 4));
  if (hand === 'S') { const b = rating(rng, 52, 6); return { vsL: b, vsR: r100(b + rng.normal(0, 2)) }; }
  const strong = rating(rng, 55, 6), weak = r100(strong - gap);
  if (isPitcher) return hand === 'L' ? { vsL: strong, vsR: weak } : { vsR: strong, vsL: weak };
  return hand === 'L' ? { vsR: strong, vsL: weak } : { vsL: strong, vsR: weak };
}

function makePitchArsenal(rng, m, sp, velocity) {
  const types = ['SL', 'CB', 'CH', 'FO', 'OT'];
  const n = sp ? rng.int(3, 4) : rng.int(1, 3);
  const chosen = [];
  while (chosen.length < n) { const t = types.splice(rng.int(0, types.length - 1), 1)[0]; chosen.push(t); }
  const arsenal = [{ type: 'FB', name: '직구', velo: velocity, power: rating(rng, m), control: rating(rng, m + 3), usage: 0 }];
  for (const t of chosen) {
    arsenal.push({ type: t, name: t === 'OT' ? rng.pick(OTHER_PITCH_NAMES) : PITCH_KO[t], velo: Math.round(velocity + BASE_VELO[t] + rng.normal(0, 2)), power: rating(rng, m), control: rating(rng, m - 2), usage: 0 });
  }
  setUsage(rng, arsenal);
  return arsenal;
}

/** 구사율(%): 직구 비중 40~60%, 나머지는 위력에 비례 */
export function setUsage(rng, arsenal) {
  const fb = arsenal.length === 1 ? 100 : Math.round(clamp(rng ? rng.normal(50, 7) : 50, 35, 65));
  const rest = arsenal.slice(1);
  const w = rest.map(x => Math.max(5, x.power - 25));
  const sum = w.reduce((a, b) => a + b, 0) || 1;
  arsenal[0].usage = fb;
  let left = 100 - fb;
  rest.forEach((x, i) => { x.usage = i === rest.length - 1 ? left : Math.round((100 - fb) * w[i] / sum); left -= i === rest.length - 1 ? 0 : x.usage; });
}

/**
 * 선수 생성
 * @param {object} opt { pos: 'SP'|'RP'|'C'|..., age, quality(평균 보정), foreign, used(Set) }
 */
export function generatePlayer(rng, opt = {}) {
  const pos = opt.pos || 'SS';
  const isPitcher = pos === 'SP' || pos === 'RP' || pos === 'CL';
  const q = opt.quality ?? 0;
  const age = opt.age ?? rng.int(20, 35);
  const foreign = !!opt.foreign;
  const throws = isPitcher ? (rng.chance(0.3) ? 'L' : 'R') : (['C', '2B', '3B', 'SS'].includes(pos) ? 'R' : (rng.chance(0.25) ? 'L' : 'R'));
  const bats = throws === 'L' ? (rng.chance(0.85) ? 'L' : 'R') : (rng.chance(0.08) ? 'S' : rng.chance(0.28) ? 'L' : 'R');
  const youthGap = Math.max(0, 27 - age) * 2.2;
  const m = 55 + q - youthGap;
  const potential = Math.round(clamp(rng.normal(58 + q, 8) + Math.max(0, 27 - age) * 0.6, 30, 92));

  const p = {
    id: newPlayerId(rng),
    v: PLAYER_DATA_VERSION,
    name: makeName(rng, opt.used, foreign),
    age, bats, throws, pos, isPitcher, foreign,
    nationality: foreign ? rng.pick(FOREIGN_NATIONS) : '대한민국',
    heightCm: isPitcher ? rng.int(176, 196) : rng.int(170, 192),
    weightKg: isPitcher ? rng.int(76, 108) : rng.int(70, 102),
    personality: rng.pick(PERSONALITIES),
    potential,
    growth: { rate: Math.round(clamp(rng.normal(1, 0.18), 0.6, 1.45) * 100) / 100, peakAge: rng.int(26, 30), focus: isPitcher ? [rng.pick(['stuff', 'movement', 'control'])] : [rng.pick(['contact', 'power', 'eye', 'avoidK', 'gap'])] },
    injuryProne: rating(rng, 50, 15),
    durability: rating(rng, 55, 12), // 내구성(체력): 높을수록 부상에 강함
    recovery: rating(rng, 55, 12),   // 회복 능력: 재활 기간·피로 회복 속도
    condition: 100, fatigue: 0, morale: 70,
    injury: null, injuryHistory: [],
    squad: '2군', salary: 3000, contractYears: 1,
    serviceYears: Math.max(0, age - 21 - rng.int(0, 3)),
    bat: null, field: null, pitch: null, stats: null, career: [], awards: [], retired: false
  };
  const subPositions = [];
  p.bat = {
    contact: rating(rng, isPitcher ? 25 : m), power: rating(rng, isPitcher ? 22 : m), eye: rating(rng, isPitcher ? 25 : m),
    avoidK: rating(rng, isPitcher ? 25 : m), gap: rating(rng, isPitcher ? 25 : m), speed: rating(rng, isPitcher ? 40 : 55, 12),
    steal: rating(rng, isPitcher ? 25 : 50, 13), baserun: rating(rng, isPitcher ? 35 : 55, 11),
    ...platoonPair(rng, bats, false),
    style: '균형형', direction: 'center'
  };
  p.field = { range: rating(rng, m), glove: rating(rng, m), arm: rating(rng, m), dpTurn: rating(rng, m), framing: pos === 'C' ? rating(rng, m) : 30, positions: { [pos]: 1 } };
  if (!isPitcher) {
    const nb = POS_NEIGHBORS[pos] || {};
    for (const [k, v] of Object.entries(nb)) if (rng.chance(0.6)) { p.field.positions[k] = Math.round((v - rng.next() * 0.15) * 100) / 100; subPositions.push(k); }
    if (pos === 'C') { p.bat.speed = Math.min(p.bat.speed, rating(rng, 40, 8)); p.field.arm = rating(rng, m + 3); }
    if (pos === '1B' || pos === 'DH') { p.bat.power = rating(rng, m + 6); p.field.range = rating(rng, m - 8); }
    if (pos === 'SS' || pos === 'CF' || pos === '2B') { p.field.range = rating(rng, m + 6); p.bat.speed = rating(rng, 60, 10); p.bat.power = rating(rng, m - 5); }
    if (pos === 'SS' || pos === '2B') p.field.dpTurn = rating(rng, m + 5);
    p.bat.style = battingStyleOf(p.bat);
    p.bat.direction = p.bat.power >= 62 ? (rng.chance(0.65) ? 'pull' : 'center') : p.bat.contact >= 62 ? rng.pick(['spray', 'center']) : rng.pick(['pull', 'center', 'center', 'spray']);
  } else {
    const sp = pos === 'SP';
    const velocity = Math.round(clamp(rng.normal(145 + q * 0.3 + (sp ? 0 : 1.5) - (throws === 'L' ? 2 : 0), 4.5), 128, 160));
    p.pitch = {
      velocity, stuff: rating(rng, m), movement: rating(rng, m), control: rating(rng, m),
      stamina: sp ? rating(rng, 62, 8) : rating(rng, 38, 9),
      clutch: rating(rng, 50, 10),
      ...platoonPair(rng, throws, true),
      pickoff: rating(rng, 50, 12), hold: rating(rng, 50, 12),
      gbTend: Math.round(clamp(rng.normal(0, 12), -35, 35)),
      aptSP: sp ? rating(rng, 72, 8) : rating(rng, 38, 12),
      aptRP: sp ? rating(rng, 55, 10) : rating(rng, 68, 9),
      aptCL: sp ? rating(rng, 35, 10) : rating(rng, 52, 12),
      pitches: makePitchArsenal(rng, m, sp, velocity)
    };
    p.field.range = rating(rng, 45); p.field.glove = rating(rng, 50);
  }
  p.field.subPositions = subPositions;
  p.ovr = calcOvr(p);
  p.potential = Math.max(p.potential, p.ovr + (age < 27 ? 3 : 0));
  return p;
}

export function battingStyleOf(b) {
  if (b.power >= b.contact + 8 && b.power >= 60) return '파워형';
  if (b.contact >= b.power + 8 && b.contact >= 58) return '컨택형';
  if (b.eye >= 65 && b.eye >= b.power) return '선구형';
  if (b.speed >= 70) return '스피드형';
  return '균형형';
}

/** 포지션 수비력 (0~100) */
export function defenseAt(p, pos) {
  if (pos === 'DH') return 0;
  const apt = p.field.positions[pos] ?? (p.isPitcher ? 0.2 : 0.35);
  const f = p.field;
  const base = pos === 'C' ? (f.glove * 0.3 + f.arm * 0.3 + f.framing * 0.4)
    : ['SS', '2B'].includes(pos) ? (f.range * 0.4 + f.glove * 0.3 + f.arm * 0.15 + (f.dpTurn ?? 50) * 0.15)
    : pos === '3B' ? (f.range * 0.35 + f.glove * 0.35 + f.arm * 0.3)
    : pos === '1B' ? (f.glove * 0.7 + f.range * 0.3)
    : (f.range * 0.55 + f.arm * 0.25 + f.glove * 0.2);
  return Math.round(base * apt + 25 * (1 - apt) * 0.5);
}

export function battingValue(p) {
  const b = p.bat;
  const plat = ((b.vsL ?? 50) * 0.3 + (b.vsR ?? 50) * 0.7 - 51) * 0.15;
  return b.contact * 0.3 + b.power * 0.25 + b.eye * 0.15 + b.avoidK * 0.12 + b.gap * 0.1 + b.speed * 0.08 + plat;
}

export function arsenalScore(t) {
  const sec = t.pitches.slice(1);
  return sec.length ? sec.reduce((a, x) => a + x.power * x.usage, 0) / Math.max(1, sec.reduce((a, x) => a + x.usage, 0)) + Math.min(6, (sec.length - 1) * 2) : 35;
}

export function pitchingValue(p, role = p.pos) {
  const t = p.pitch;
  const velo = 55 + (t.velocity - 145) * 1.6;
  const core = t.stuff * 0.27 + t.movement * 0.18 + t.control * 0.25 + velo * 0.13 + arsenalScore(t) * 0.12 + ((t.vsL + t.vsR) / 2 - 51) * 0.3 + (t.clutch - 50) * 0.05;
  return role === 'SP' ? core * 0.85 + t.stamina * 0.15 : core;
}

export function calcOvr(p) {
  if (p.isPitcher) return Math.round(clamp(pitchingValue(p), 0, 100));
  const w = POS_DEF_WEIGHT[p.pos] ?? 0.1;
  return Math.round(clamp(battingValue(p) * (1 - w) + defenseAt(p, p.pos) * w, 0, 100));
}

export function emptyBatStats() {
  return { g: 0, ph: 0, pr: 0, ds: 0, pa: 0, ab: 0, r: 0, h: 0, d2: 0, d3: 0, hr: 0, rbi: 0, bb: 0, ibb: 0, so: 0, kl: 0, hbp: 0, sf: 0, sh: 0, sb: 0, cs: 0, pk: 0, oob: 0, gidp: 0, e: 0, pb: 0 };
}
export function emptyPitStats() {
  return { g: 0, gs: 0, w: 0, l: 0, sv: 0, hld: 0, bs: 0, outs: 0, bf: 0, h: 0, r: 0, er: 0, bb: 0, so: 0, kl: 0, hr: 0, hbp: 0, wp: 0, pko: 0, pitches: 0, cg: 0, sho: 0 };
}

/** v1 선수 데이터 → v2 (세이브 마이그레이션에서 사용). rng 없이 결정적으로 변환 */
export function upgradePlayerToV2(p) {
  if (p.v >= 2) return p;
  const h = [...String(p.id)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const jitter = k => ((h >> k) % 7) - 3;
  const b = p.bat || {};
  const sb = b.split ?? 0;
  const strong = r100(55 + sb * 0.6), weak = r100(48 + sb * 0.3);
  if (p.bats === 'S') { b.vsL = r100(52 + jitter(1)); b.vsR = r100(52 + jitter(2)); }
  else if (p.bats === 'L') { b.vsR = strong; b.vsL = weak; } else { b.vsL = strong; b.vsR = weak; }
  delete b.split;
  b.style = b.style || battingStyleOf(b);
  b.direction = b.direction || (b.power >= 62 ? 'pull' : 'center');
  const f = p.field || {};
  f.dpTurn = f.dpTurn ?? r100(((f.range ?? 50) + (f.glove ?? 50)) / 2 + jitter(3));
  f.subPositions = Object.keys(f.positions || {}).filter(k => k !== p.pos);
  if (p.pitch) {
    const t = p.pitch;
    const ps = t.split ?? 0;
    const pst = r100(55 + ps * 0.5), pwk = r100(48 - ps * 0.2);
    if (p.throws === 'L') { t.vsL = pst; t.vsR = pwk; } else { t.vsR = pst; t.vsL = pwk; }
    delete t.split;
    const KEY = { '직구': 'FB', '슬라이더': 'SL', '커브': 'CB', '체인지업': 'CH', '포크': 'FO' };
    t.pitches = (t.pitches || []).map((x, i) => {
      const type = KEY[x.type] || 'OT';
      return { type, name: type === 'OT' ? x.type : PITCH_KO[type], velo: Math.round(t.velocity + BASE_VELO[type]), power: x.rating ?? x.power ?? 50, control: r100((t.control + (x.rating ?? 50)) / 2), usage: 0 };
    });
    if (!t.pitches.length || t.pitches[0].type !== 'FB') t.pitches.unshift({ type: 'FB', name: '직구', velo: t.velocity, power: t.stuff, control: t.control, usage: 0 });
    setUsage(null, t.pitches);
    t.aptSP = t.starter ?? 50; t.aptRP = t.reliever ?? 50; t.aptCL = r100((t.reliever ?? 50) - 10 + (t.clutch - 50) * 0.5);
    delete t.starter; delete t.reliever;
    t.pickoff = t.pickoff ?? r100(50 + jitter(4)); t.hold = t.hold ?? r100(50 + jitter(5));
  }
  p.heightCm = p.heightCm ?? (p.isPitcher ? 186 : 181);
  p.weightKg = p.weightKg ?? (p.isPitcher ? 92 : 86);
  p.growth = p.growth || { rate: 1 + jitter(6) * 0.05, peakAge: 28, focus: [] };
  p.durability = p.durability ?? r100(55 - ((p.injuryProne ?? 50) - 50) * 0.5);
  p.recovery = p.recovery ?? 55;
  p.injuryHistory = p.injuryHistory || [];
  p.awards = p.awards || [];
  p.v = 2;
  p.ovr = calcOvr(p);
  return p;
}

export function ageLabel(p) { return `${p.age}세`; }
