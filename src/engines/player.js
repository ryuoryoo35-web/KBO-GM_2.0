// 선수 생성 · 능력치 · 종합평가(OVR)
// 능력치 척도: 20~99, 1군 평균 ≈ 55 (기존 KBO GM과 동일한 척도라 기존 확률 상수를 출발점으로 삼았다)
import { clamp } from '../core/rng.js';
import { FAMILY_NAMES, GIVEN_NAMES, FOREIGN_NAMES, FOREIGN_NATIONS, PERSONALITIES, PITCH_TYPES } from '../data/names.js';

export const FIELD_POSITIONS = ['C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'];
export const POS_KO = { SP: '선발', RP: '구원', CL: '마무리', C: '포수', '1B': '1루수', '2B': '2루수', '3B': '3루수', SS: '유격수', LF: '좌익수', CF: '중견수', RF: '우익수', DH: '지명' };
// 포지션별 수비 난이도(높을수록 수비 비중 큼)
const POS_DEF_WEIGHT = { C: 0.30, SS: 0.28, '2B': 0.22, CF: 0.22, '3B': 0.18, RF: 0.12, LF: 0.10, '1B': 0.06, DH: 0 };
// 주 포지션을 기준으로 다른 포지션 적성 (0~1)
const POS_NEIGHBORS = {
  C: { '1B': 0.6 }, '1B': { LF: 0.5, RF: 0.5, '3B': 0.4 }, '2B': { SS: 0.8, '3B': 0.7, '1B': 0.7 }, '3B': { '1B': 0.85, SS: 0.6, '2B': 0.6 },
  SS: { '2B': 0.95, '3B': 0.9, CF: 0.5 }, LF: { RF: 0.9, CF: 0.6, '1B': 0.5 }, CF: { LF: 0.95, RF: 0.95 }, RF: { LF: 0.95, CF: 0.65, '1B': 0.5 }
};

export const rating = (rng, mean = 55, sd = 10) => Math.round(clamp(rng.normal(mean, sd), 20, 99));

let idCounter = 0;
export function newPlayerId(rng) {
  idCounter += 1;
  return `p${Date.now().toString(36).slice(-4)}${idCounter.toString(36)}${rng.int(0, 1295).toString(36)}`;
}

export function makeName(rng, used, foreign = false) {
  for (let i = 0; i < 50; i++) {
    const n = foreign ? rng.pick(FOREIGN_NAMES) : rng.pick(FAMILY_NAMES) + rng.pick(GIVEN_NAMES);
    if (!used || !used.has(n)) { used && used.add(n); return n; }
  }
  const n = (foreign ? rng.pick(FOREIGN_NAMES) : rng.pick(FAMILY_NAMES) + rng.pick(GIVEN_NAMES)) + rng.int(2, 99);
  used && used.add(n);
  return n;
}

/**
 * 선수 생성
 * @param {object} rng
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
  // 나이에 따른 현재 능력 (젊은 선수는 잠재력보다 낮게)
  const youthGap = Math.max(0, 27 - age) * 2.2;
  const m = 55 + q - youthGap;
  const potential = Math.round(clamp(rng.normal(58 + q, 9) + Math.max(0, 27 - age) * 0.8, 30, 99));

  const p = {
    id: newPlayerId(rng),
    name: makeName(rng, opt.used, foreign),
    age,
    bats, throws,
    pos,
    isPitcher,
    foreign,
    nationality: foreign ? rng.pick(FOREIGN_NATIONS) : '대한민국',
    personality: rng.pick(PERSONALITIES),
    potential,
    injuryProne: rating(rng, 50, 15),
    condition: 100,
    fatigue: 0,
    morale: 70,
    injury: null,
    squad: '2군',
    salary: 3000, // 만원 단위 (5단계 재정에서 협상 시스템 도입 예정)
    contractYears: 1,
    serviceYears: Math.max(0, age - 21 - rng.int(0, 3)),
    bat: {
      contact: rating(rng, isPitcher ? 25 : m), power: rating(rng, isPitcher ? 22 : m), eye: rating(rng, isPitcher ? 25 : m),
      avoidK: rating(rng, isPitcher ? 25 : m), gap: rating(rng, isPitcher ? 25 : m), speed: rating(rng, isPitcher ? 40 : 55, 12),
      steal: rating(rng, isPitcher ? 25 : 50, 13), baserun: rating(rng, isPitcher ? 35 : 55, 11),
      split: Math.round(clamp(rng.normal(0, 4), -12, 12)) // + 이면 반대손 투수에게 더 강함
    },
    field: {
      range: rating(rng, m), glove: rating(rng, m), arm: rating(rng, m), framing: pos === 'C' ? rating(rng, m) : 30,
      positions: { [pos]: 1 }
    },
    pitch: null,
    stats: null,
    career: [],
    retired: false
  };
  if (!isPitcher) {
    const nb = POS_NEIGHBORS[pos] || {};
    for (const [k, v] of Object.entries(nb)) if (rng.chance(0.6)) p.field.positions[k] = Math.round((v - rng.next() * 0.15) * 100) / 100;
    if (pos === 'C') { p.bat.speed = Math.min(p.bat.speed, rating(rng, 40, 8)); p.field.arm = rating(rng, m + 3); }
    if (pos === '1B' || pos === 'DH') { p.bat.power = rating(rng, m + 6); p.field.range = rating(rng, m - 8); }
    if (pos === 'SS' || pos === 'CF' || pos === '2B') { p.field.range = rating(rng, m + 6); p.bat.speed = rating(rng, 60, 10); p.bat.power = rating(rng, m - 5); }
  } else {
    const sp = pos === 'SP';
    const pitches = [{ type: '직구', rating: rating(rng, m) }];
    const pool = PITCH_TYPES.filter(t => t !== '직구');
    const nPitch = sp ? rng.int(3, 4) : rng.int(1, 3);
    for (let i = 0; i < nPitch; i++) {
      const t = pool.splice(rng.int(0, pool.length - 1), 1)[0];
      pitches.push({ type: t, rating: rating(rng, m) });
    }
    p.pitch = {
      velocity: Math.round(clamp(rng.normal(145 + q * 0.3 + (sp ? 0 : 1.5) - (throws === 'L' ? 2 : 0), 4.5), 130, 160)),
      stuff: rating(rng, m), movement: rating(rng, m), control: rating(rng, m),
      stamina: sp ? rating(rng, 62, 8) : rating(rng, 38, 9),
      gbTend: Math.round(clamp(rng.normal(0, 12), -35, 35)), // + 땅볼형, - 뜬공형
      clutch: rating(rng, 50, 10),
      split: Math.round(clamp(rng.normal(0, 4), -12, 12)), // + 이면 같은손 타자에게 더 강함
      starter: sp ? rating(rng, 70, 8) : rating(rng, 40, 12),
      reliever: sp ? rating(rng, 50, 12) : rating(rng, 70, 8),
      pitches
    };
    p.field.range = rating(rng, 45); p.field.glove = rating(rng, 50);
  }
  p.ovr = calcOvr(p);
  p.potential = Math.max(p.potential, p.ovr + (age < 27 ? 3 : 0));
  return p;
}

/** 포지션 수비력 (0~99) */
export function defenseAt(p, pos) {
  if (pos === 'DH') return 0;
  const apt = p.field.positions[pos] ?? (p.isPitcher ? 0.2 : 0.35);
  const base = pos === 'C' ? (p.field.glove * 0.3 + p.field.arm * 0.3 + p.field.framing * 0.4)
    : ['SS', '2B', '3B'].includes(pos) ? (p.field.range * 0.45 + p.field.glove * 0.35 + p.field.arm * 0.2)
    : pos === '1B' ? (p.field.glove * 0.7 + p.field.range * 0.3)
    : (p.field.range * 0.55 + p.field.arm * 0.25 + p.field.glove * 0.2);
  return Math.round(base * apt + 25 * (1 - apt) * 0.5);
}

export function battingValue(p) {
  const b = p.bat;
  return b.contact * 0.3 + b.power * 0.25 + b.eye * 0.15 + b.avoidK * 0.12 + b.gap * 0.1 + b.speed * 0.08;
}

export function pitchingValue(p, role = p.pos) {
  const t = p.pitch;
  const velo = 55 + (t.velocity - 145) * 1.6;
  const arsenal = t.pitches.slice(1).reduce((a, x) => Math.max(a, x.rating), 30);
  const core = t.stuff * 0.28 + t.movement * 0.22 + t.control * 0.25 + velo * 0.13 + arsenal * 0.12;
  return role === 'SP' ? core * 0.85 + t.stamina * 0.15 : core;
}

export function calcOvr(p) {
  if (p.isPitcher) return Math.round(clamp(pitchingValue(p), 20, 99));
  const w = POS_DEF_WEIGHT[p.pos] ?? 0.1;
  return Math.round(clamp(battingValue(p) * (1 - w) + defenseAt(p, p.pos) * w, 20, 99));
}

export function emptyBatStats() {
  return { g: 0, pa: 0, ab: 0, r: 0, h: 0, d2: 0, d3: 0, hr: 0, rbi: 0, bb: 0, ibb: 0, so: 0, hbp: 0, sf: 0, sh: 0, sb: 0, cs: 0, gidp: 0, e: 0 };
}
export function emptyPitStats() {
  return { g: 0, gs: 0, w: 0, l: 0, sv: 0, hld: 0, outs: 0, bf: 0, h: 0, r: 0, er: 0, bb: 0, so: 0, hr: 0, hbp: 0, pitches: 0, cg: 0, sho: 0 };
}

export function ageLabel(p) { return `${p.age}세`; }
