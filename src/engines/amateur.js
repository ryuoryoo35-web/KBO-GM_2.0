// 아마추어 선수 DB: 신인 자동 생성 · 학년 진행 · 드래프트 참가 자격 · 가상 아마추어 기록
// - 아마추어 선수는 state.amateurs[id] 에 프로 선수와 같은 능력치 구조로 저장되고, 입단 시 같은 id 그대로 state.players 로 옮겨진다.
// - id 는 state.seq.amateur 로 만드는 결정적 값('a1', 'a2' …)이라 시드가 같으면 같은 선수가 생성된다.
// - 난수는 별도 스트림(state.amRngState)을 써서 1군 경기 결과의 재현성을 해치지 않는다.
import { createRng, clamp } from '../core/rng.js';
import { generatePlayer, calcOvr, battingValue } from './player.js';
import { developPlayer } from './development.js';
import { AMATEUR_TYPES, DEV_TYPES, DEV_TYPE_WEIGHTS, REGIONS, POT_SHIFT, LEVEL_SCHOOL, schoolNameFor, collegeNameFor } from '../data/amateur.js';
import { ruleValue, DEFAULT_RULES } from '../data/league-rules.js';

export const HIT_POT_KEYS = ['contact', 'power', 'eye', 'avoidK', 'gap', 'range', 'glove', 'arm'];
export const PIT_POT_KEYS = ['stuff', 'movement', 'control', 'stamina'];
const POS_WEIGHTS = [['SP', 22], ['RP', 24], ['C', 7], ['1B', 5], ['2B', 7], ['3B', 7], ['SS', 9], ['LF', 5], ['CF', 7], ['RF', 5]];

export function seqId(state, key, prefix) {
  state.seq ||= {};
  state.seq[key] = (state.seq[key] || 0) + 1;
  return `${prefix}${state.seq[key]}`;
}
export function amRng(state) {
  const r = createRng(1);
  r.state = state.amRngState ?? ((state.seed ^ 0x2545f491) >>> 0);
  return r;
}
export const saveAmRng = (state, r) => { state.amRngState = r.state; };
const amRules = state => state.rules?.amateur || DEFAULT_RULES.amateur;
export const ratingOf = (p, k) => (p.isPitcher ? (p.pitch[k] ?? p.field[k] ?? p.bat[k]) : (p.bat[k] ?? p.field[k]));

/** 결정적 해시 → 0~1 */
export function hash01(...parts) {
  let h = 2166136261;
  for (const ch of parts.join('|')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
/** 결정적 표준정규값 (스카우팅 오차 등) */
export function hashNormal(...parts) {
  const u = Math.max(1e-9, hash01(...parts, 'u')), v = hash01(...parts, 'v');
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function setRating(p, k, v) {
  const val = Math.round(clamp(v, 1, 99));
  if (p.isPitcher && p.pitch[k] != null) p.pitch[k] = val;
  else if (p.bat[k] != null) p.bat[k] = val;
  else if (p.field[k] != null) p.field[k] = val;
}

/** 성장 유형 적용: 현재/잠재 능력 구조를 바꾼다 (고정 보너스가 아닌 방향성 + 개인 편차) */
export function applyDevType(rng, p, key) {
  const dt = DEV_TYPES[key] || DEV_TYPES.normal;
  p.devType = key;
  p.growth.rate = Math.round(clamp(p.growth.rate * dt.rate, 0.5, 1.6) * 100) / 100;
  p.growth.vol = dt.vol;
  if (dt.peakShift) p.growth.peakAge = Math.min(31, p.growth.peakAge + dt.peakShift);
  const keys = p.isPitcher ? ['stuff', 'movement', 'control'] : ['contact', 'power', 'eye', 'avoidK', 'gap', 'range', 'glove', 'arm'];
  if (dt.curBonus) for (const k of keys) setRating(p, k, ratingOf(p, k) + dt.curBonus * (0.6 + rng.next() * 0.8));
  if (dt.physical) {
    if (p.isPitcher) { p.pitch.velocity = Math.round(clamp(p.pitch.velocity + dt.physical * 0.35 + rng.normal(0, 1), 125, 160)); setRating(p, 'stuff', p.pitch.stuff + dt.physical * 0.5); setRating(p, 'control', p.pitch.control - dt.physical * 0.3); }
    else for (const k of ['power', 'speed', 'arm', 'range']) setRating(p, k, ratingOf(p, k) + dt.physical * (0.4 + rng.next() * 0.5));
    p.heightCm += 3; p.weightKg += 4;
  }
  if (dt.skill) {
    const sk = p.isPitcher ? ['control', 'movement'] : ['contact', 'eye', 'avoidK', 'glove'];
    for (const k of sk) setRating(p, k, ratingOf(p, k) + dt.skill * (0.4 + rng.next() * 0.5));
    if (p.isPitcher) p.pitch.velocity = Math.round(clamp(p.pitch.velocity - 2, 125, 160));
  }
  if (dt.injury) { p.injuryProne = Math.round(clamp(p.injuryProne + dt.injury, 1, 99)); p.durability = Math.round(clamp(p.durability - dt.injury * 0.5, 1, 99)); }
  let special = null;
  if (dt.special) {
    special = rng.pick(p.isPitcher ? ['stuff', 'control', 'movement'] : ['contact', 'power', 'eye', 'speed', 'glove', 'arm']);
    setRating(p, special, ratingOf(p, special) + dt.special);
    p.specialty = special;
  }
  const oldGap = Math.max(2, p.potential - p.ovr);
  p.ovr = calcOvr(p);
  p.potential = Math.round(clamp(p.ovr + oldGap * dt.headroom * (0.85 + rng.next() * 0.3), p.ovr + 1, 95));
  p.potRatings = makePotRatings(rng, p, special);
  if (p.isPitcher) p.potVelo = Math.round(clamp(p.pitch.velocity + Math.max(0, 23 - p.age) * 0.8 * (dt.physical ? 1.4 : 1) + rng.normal(1, 1.5), p.pitch.velocity, 162));
  return p;
}

/** 잠재력 일괄 보정 (현재 능력 아래로는 내려가지 않음) */
export function shiftPotential(p, shift) {
  if (!shift) return;
  // 최소 성장 여유(MIN_ROOM)는 남긴다: 잠재력을 일괄로 깎아 현재=한계인 '성장 없는 신인'이 몰리지 않게
  const MIN_ROOM = clamp(22 - p.age, 2, 5); // 어린 선수일수록 최소 여유를 조금 더
  p.potential = Math.max(p.ovr + MIN_ROOM, p.potential + shift);
  for (const k of Object.keys(p.potRatings || {})) { const c = ratingOf(p, k); p.potRatings[k] = Math.max(Math.min(99, c + MIN_ROOM - 1), p.potRatings[k] + shift); }
  if (p.potVelo != null) p.potVelo = Math.max(p.pitch.velocity, p.potVelo + Math.round(shift * 0.3));
}

/** 능력치별 잠재력: 현재 능력 + 종합 잠재 여유 × 개인 편차 (능력치마다 다르게 성장한다) */
export function makePotRatings(rng, p, special = null) {
  const gap = Math.max(0, p.potential - p.ovr);
  const out = {};
  for (const k of p.isPitcher ? PIT_POT_KEYS : HIT_POT_KEYS) {
    const cur = ratingOf(p, k);
    if (cur == null) continue;
    const mult = k === special ? 1.4 : clamp(rng.normal(1, 0.35), 0.2, 1.8);
    out[k] = Math.round(clamp(cur + gap * mult + rng.normal(2, 3), cur, 99));
  }
  return out;
}

/** 아마추어 선수 1명 생성 */
export function generateAmateur(state, rng, { level, grade, year, region = null, used = null }) {
  const schoolKey = typeKeyOfLevel(level);
  const t = AMATEUR_TYPES[schoolKey];
  const age = level === 'high_school' ? 15 + grade : (level === 'college' || level === 'junior_college') ? 18 + grade : rng.int(t.age[0], t.age[1]);
  const pos = rng.weighted(POS_WEIGHTS);
  const q = rng.normal(t.quality[0], t.quality[1]);
  const p = generatePlayer(rng, { pos, age, quality: q, used, foreign: false });
  p.id = seqId(state, 'amateur', 'a');
  p.teamId = null;
  p.serviceYears = 0;
  p.squad = '아마추어';
  p.salary = 0;
  p.scoutSeed = Math.floor(rng.next() * 2147483647);
  if (level === 'international') p.nationality = rng.chance(0.7) ? '대한민국' : rng.pick(['미국', '일본', '대만', '캐나다', '호주']);
  // 과거 부상 이력(아마추어 시절)
  if (rng.chance(0.18 + (p.injuryProne - 50) / 200)) {
    const part = rng.pick(['팔꿈치', '어깨', '허리', '발목', '햄스트링', '무릎']);
    p.injuryHistory.push({ year: year - rng.int(0, 2), dayNo: -9999, name: `${part} 부상(아마추어)`, part, days: rng.int(14, 120) });
  }
  // 유형별 성장 경향: 고정 보너스가 아니라 성장 유형이 나올 확률만 조정(devBias)
  const weights = t.devBias ? DEV_TYPE_WEIGHTS.map(([k, w]) => [k, w * (t.devBias[k] ?? 1)]) : DEV_TYPE_WEIGHTS;
  applyDevType(rng, p, rng.weighted(weights));
  const reg = region || rng.pick(REGIONS);
  // 상위 재능일수록 보정을 약하게(최상위 지명의 가치 유지 → 하위 팀이 드래프트로 전력을 되찾을 수 있음), 하위 재능은 강하게
  const z = (q - t.quality[0]) / t.quality[1];
  shiftPotential(p, Math.round((POT_SHIFT[schoolKey] ?? -6) * clamp(1.1 - 0.3 * z, 0.35, 1.5)));
  p.amateur = {
    level, grade, region: reg,
    schoolName: schoolNameFor(rng, schoolKey, reg),
    highSchool: level === 'high_school' ? null : `${schoolNameFor(rng, 'high_school', reg)}`,
    enrollYear: (level === 'college' || level === 'junior_college') ? year - grade + 1 : null,
    proIntent: Math.round(clamp(rng.normal(level === 'high_school' ? 70 : 78, 18), 5, 100)), // 프로 진출 의사
    wantBonus: Math.round(clamp(rng.normal(1, 0.15), 0.7, 1.45) * 100) / 100,           // 희망 계약금 배율
    visibility: 0,
    applied: false,
    status: 'active',
    history: [{ year, event: level === 'high_school' ? `${grade}학년` : level === 'college' ? `대학 ${grade}학년` : level === 'junior_college' ? `2년제 대학 ${grade}학년` : AMATEUR_TYPES[schoolKey].label }],
    stats: []
  };
  p.amateur.visibility = visibilityOf(p);
  syncAmateurFields(state, p, year);
  state.amateurs[p.id] = p;
  return p;
}

/** 주목도(0~1): 능력이 뛰어나고 고학년일수록 누구나 아는 선수 */
export function visibilityOf(p) {
  const a = p.amateur;
  const lvl = a.level === 'high_school' ? (a.grade - 1) * 0.08 : a.level === 'college' ? 0.1 : a.level === 'junior_college' ? 0.04 : a.level === 'international' ? -0.1 : 0;
  return Math.round(clamp((p.potential - 62) / 22 + (p.ovr - 40) / 40 + lvl, 0, 1) * 100) / 100;
}

/** 드래프트 참가 유형(표시·평가용). 자격이 없으면 null */
export function entryType(state, p, year = state.year) {
  const a = p.amateur;
  if (!a || a.status !== 'active') return null;
  if (a.level === 'high_school') return a.grade >= 3 ? 'high_school' : null;
  if (a.level === 'junior_college') return a.grade >= jcYears(state) ? 'junior_college' : null;
  if (a.level === 'college') {
    if (a.grade >= 4) return 'four_year_college';
    const yrs = state.rules?.draft?.earlyEntry?.collegeYears ?? 2;
    return a.grade >= yrs && a.applied ? 'early_draft_entry' : null;
  }
  if (a.level === 'independent') return 'independent_league';
  if (a.level === 'international') return 'international';
  return null;
}

/** 드래프트 참가 자격 판정 + 사유 (자격 규칙은 rules.draft 설정을 따른다) */
export function eligibility(state, p) {
  const a = p.amateur;
  if (!a) return { ok: false, reason: '아마추어 선수가 아닙니다' };
  if (a.status !== 'active') return { ok: false, reason: '이미 지명·계약된 선수입니다' };
  if (a.optOut) return { ok: false, reason: '프로 진출 의사 없음(진학·해외 진출 희망)' };
  if (a.level === 'high_school' && a.grade < 3) return { ok: false, reason: `고교 ${a.grade}학년(졸업 예정자만 참가)` };
  if (a.level === 'junior_college' && a.grade < jcYears(state)) return { ok: false, reason: `2년제 대학 ${a.grade}학년(졸업 예정자만 참가)` };
  if (a.level === 'college' && a.grade < 4) {
    const yrs = state.rules?.draft?.earlyEntry?.collegeYears ?? 2;
    if (a.grade < yrs) return { ok: false, reason: `대학 ${a.grade}학년(얼리 드래프트는 ${yrs}학년부터)` };
    if (!a.applied) return { ok: false, reason: '얼리 드래프트 미신청' };
  }
  return { ok: true, type: entryType(state, p) };
}

export function draftPool(state) {
  return Object.values(state.amateurs || {}).filter(p => eligibility(state, p).ok);
}

/** 가상 아마추어 시즌 기록 (능력치 기반 + 편차; 실제 기록 아님) */
export function amateurSeasonLine(rng, p, year) {
  const lv = p.amateur.level;
  const g = lv === 'high_school' ? rng.int(18, 32) : (lv === 'college' || lv === 'junior_college') ? rng.int(25, 40) : rng.int(30, 60);
  const lvlBoost = lv === 'high_school' ? 6 : lv === 'junior_college' ? 4 : lv === 'college' ? 3 : 0; // 아마추어 상대 수준 보정
  if (p.isPitcher) {
    const v = (p.ovr + lvlBoost - 45) / 12 + rng.normal(0, 0.45);
    const outs = Math.round(g * (p.pos === 'SP' ? rng.int(12, 18) : rng.int(3, 6)));
    const era = clamp(4.6 - v * 1.1, 0.6, 9.5);
    const k9 = clamp(6 + (p.pitch.stuff - 40) * 0.09 + (p.pitch.velocity - 140) * 0.12 + rng.normal(0, 0.8), 3, 15);
    const bb9 = clamp(5.2 - (p.pitch.control - 40) * 0.06 + rng.normal(0, 0.5), 1, 8);
    return { year, g, outs, er: Math.round(era * outs / 27), so: Math.round(k9 * outs / 27), bb: Math.round(bb9 * outs / 27), w: Math.round(g * rng.next() * 0.35), level: p.amateur.level };
  }
  const v = (battingValue(p) + lvlBoost - 42) / 12 + rng.normal(0, 0.4);
  const pa = g * rng.int(3, 5);
  const avgv = clamp(0.27 + v * 0.03, 0.15, 0.48);
  const bb = Math.round(pa * clamp(0.07 + (p.bat.eye - 45) * 0.0015, 0.02, 0.2));
  const ab = pa - bb;
  const h = Math.round(ab * avgv);
  const hr = Math.round(ab * clamp(0.012 + (p.bat.power - 40) * 0.0012 + rng.normal(0, 0.004), 0, 0.09));
  const d2 = Math.round(h * 0.18);
  return { year, g, pa, ab, h, d2, hr, bb, so: Math.round(pa * clamp(0.2 - (p.bat.avoidK - 45) * 0.002, 0.06, 0.38)), sb: Math.round(g * Math.max(0, (p.bat.speed - 45) / 120)), level: p.amateur.level };
}

/** 새 게임/구버전 세이브: 아마추어 DB 전체 생성 (고교 1~3학년, 대학 1~4학년, 독립리그, 해외) */
export function initAmateurs(state) {
  state.amateurs = {};
  const rng = amRng(state);
  const r = amRules(state);
  const year = state.year;
  const used = null;
  for (let g = 1; g <= 3; g++) for (let i = 0; i < ruleValue(r.hsPerGrade); i++) generateAmateur(state, rng, { level: 'high_school', grade: g, year, used });
  for (let g = 1; g <= 4; g++) for (let i = 0; i < ruleValue(r.collegePerGrade); i++) generateAmateur(state, rng, { level: 'college', grade: g, year, used });
  for (let g = 1; g <= jcYears(state); g++) for (let i = 0; i < jcPerGrade(state); i++) generateAmateur(state, rng, { level: 'junior_college', grade: g, year, used });
  for (let i = 0; i < ruleValue(r.independent) * 2; i++) generateAmateur(state, rng, { level: 'independent', grade: 0, year, used });
  for (let i = 0; i < ruleValue(r.international); i++) generateAmateur(state, rng, { level: 'international', grade: 0, year, used });
  for (const p of Object.values(state.amateurs)) addSeasonLine(p, amateurSeasonLine(rng, p, year - 1));
  prepareApplications(state, rng);
  saveAmRng(state, rng);
}

/** 시즌 시작: 얼리 드래프트 신청 · 진학 희망(불참) 결정 */
export function prepareApplications(state, rng) {
  const yrs = state.rules?.draft?.earlyEntry?.collegeYears ?? 2;
  for (const p of Object.values(state.amateurs)) {
    const a = p.amateur;
    if (a.status !== 'active') continue;
    a.optOut = false;
    if (a.level === 'college' && a.grade >= yrs && a.grade < 4) {
      // 자신의 가치(주목도)와 프로 진출 의사가 높을수록 신청. 신청하지 않으면 자동 참가 대상이 아니다.
      const pr = clamp(-0.25 + a.visibility * 0.9 + (a.proIntent - 60) / 120 + (a.grade - yrs) * 0.05, 0.01, 0.85);
      a.applied = rng.chance(pr);
      a.earlyApplication = { year: state.year, status: a.applied ? 'applied' : 'not_applied' };
      if (a.applied) { a.history.push({ year: state.year, event: '얼리 드래프트 신청' }); recordEarlyApplication(state, p, state.year); }
    } else a.applied = false;
    if (a.level === 'high_school' && a.grade >= 3 && a.proIntent < 22) { a.optOut = true; a.history.push({ year: state.year, event: '대학 진학 희망(드래프트 불참)' }); }
    syncAmateurFields(state, p);
  }
}

/**
 * 오프시즌 아마추어 진행: 미지명·계약 거부 선수 진로 결정 → 학년 진행 · 성장 → 새 고교 1학년·독립리그·해외 유입
 */
export function progressAmateurs(state) {
  const rng = amRng(state);
  const r = amRules(state);
  const year = state.year;
  const dr = state.rules?.draft || DEFAULT_RULES.draft;
  const removed = [];
  for (const p of Object.values(state.amateurs)) {
    const a = p.amateur;
    if (a.status === 'signed') { removed.push(p.id); continue; }
    const wasEligible = a.status === 'active' && (entryType(state, p) || a.optOut);
    const refused = a.status === 'refused';
    if (a.level === 'high_school' && a.grade >= 3) {
      if (wasEligible || refused) {
        const roll = rng.next();
        const cr = ruleValue(r.collegeRate) + (refused || a.optOut ? 0.4 : 0);
        const jr = ruleValue(r.jcRate ?? DEFAULT_RULES.amateur.jcRate);
        if (roll < cr) toCollege(rng, p, year);
        else if (roll < cr + jr) toJuniorCollege(rng, p, year);
        else if (roll < cr + jr + ruleValue(r.independentRate)) toIndependent(p, year);
        else { removed.push(p.id); continue; }
      }
    } else if (a.level === 'junior_college' && a.grade >= jcYears(state)) {
      // 미지명 2년제 졸업: 4년제 3학년 편입 · 독립리그 · 선수 생활 중단
      const roll = rng.next();
      const tr = ruleValue(r.jcTransferRate ?? DEFAULT_RULES.amateur.jcTransferRate);
      if (roll < tr) transferToFourYear(rng, p, year);
      else if (roll < tr + 0.3) toIndependent(p, year);
      else { removed.push(p.id); continue; }
    } else if (a.level === 'college' && a.grade >= 4) {
      if (rng.chance(0.35)) toIndependent(p, year); else { removed.push(p.id); continue; }
    } else if (a.level === 'college' && a.applied && (wasEligible || refused)) {
      if (!ruleValue(dr.earlyUndraftedReturn)) { setEarlyOutcome(p, refused ? 'refused_left' : 'undrafted_left', {}, year); if (rng.chance(0.4)) toIndependent(p, year); else { removed.push(p.id); continue; } }
      else { a.history.push({ year, event: refused ? '얼리 드래프트 지명 후 계약 거부 → 대학 복귀' : '얼리 드래프트 미지명 → 대학 복귀' }); a.earlyApplication = { ...(a.earlyApplication || { year }), status: refused ? 'refused_returned' : 'undrafted_returned' }; setEarlyOutcome(p, refused ? 'refused_returned' : 'undrafted_returned', {}, year); }
    } else if (a.level === 'independent') {
      if (p.age >= 27 || (p.age >= 24 && rng.chance(0.35))) { removed.push(p.id); continue; }
    } else if (a.level === 'international') { removed.push(p.id); continue; }
    a.status = 'active'; a.applied = false; a.optOut = false;
    if (a.level === 'high_school' || a.level === 'college' || a.level === 'junior_college') a.grade += 1;
    // 아마추어 1년 성장 (프로와 같은 성장 모델, 출장 기회 0.7, 아마추어 지도자 수준 45)
    developPlayer(rng, p, { playing: 0.7, coach: { hitting: 45, pitching: 45, fielding: 45, development: 45 } });
    p.amateur.visibility = visibilityOf(p);
    if (a.level === 'college' && a.grade === 1) a.history.push({ year: year + 1, event: '대학 입학' });
    addSeasonLine(p, amateurSeasonLine(rng, p, year));
    syncAmateurFields(state, p, year + 1);
  }
  for (const id of removed) delete state.amateurs[id];
  // 규모 유지: 대학 학년별·독립리그 인원이 설정 규모를 크게 넘으면 주목도가 낮은 선수부터 정리(선수 생활 중단)
  const trim = (list, cap) => { if (list.length <= cap) return; list.sort((x, y) => x.amateur.visibility - y.amateur.visibility || x.potential - y.potential); for (const p of list.slice(0, list.length - cap)) delete state.amateurs[p.id]; };
  for (let g = 1; g <= 4; g++) trim(Object.values(state.amateurs).filter(p => p.amateur.level === 'college' && p.amateur.grade === g), Math.round(ruleValue(r.collegePerGrade) * 1.4));
  for (let g = 1; g <= jcYears(state); g++) trim(Object.values(state.amateurs).filter(p => p.amateur.level === 'junior_college' && p.amateur.grade === g), Math.round(jcPerGrade(state) * 1.4));
  trim(Object.values(state.amateurs).filter(p => p.amateur.level === 'independent'), ruleValue(r.independent) * 3);
  // 새 유입: 고교 1학년, 대학 신입(부족분), 독립리그, 해외
  for (let i = 0; i < ruleValue(r.hsPerGrade); i++) generateAmateur(state, rng, { level: 'high_school', grade: 1, year: year + 1 });
  const fresh = Object.values(state.amateurs).filter(p => p.amateur.level === 'college' && p.amateur.grade === 1).length;
  for (let i = fresh; i < ruleValue(r.collegePerGrade); i++) generateAmateur(state, rng, { level: 'college', grade: 1, year: year + 1 });
  const freshJc = Object.values(state.amateurs).filter(p => p.amateur.level === 'junior_college' && p.amateur.grade === 1).length;
  for (let i = freshJc; i < jcPerGrade(state); i++) generateAmateur(state, rng, { level: 'junior_college', grade: 1, year: year + 1 });
  for (let i = 0; i < ruleValue(r.independent); i++) generateAmateur(state, rng, { level: 'independent', grade: 0, year: year + 1 });
  for (let i = 0; i < ruleValue(r.international); i++) generateAmateur(state, rng, { level: 'international', grade: 0, year: year + 1 });
  for (const p of Object.values(state.amateurs)) if (!p.amateur.stats.length) { addSeasonLine(p, amateurSeasonLine(rng, p, year)); syncAmateurFields(state, p, year + 1); }
  saveAmRng(state, rng);
}

function toCollege(rng, p, year) {
  const a = p.amateur;
  a.highSchool = a.schoolName;
  a.level = 'college'; a.grade = 0; a.enrollYear = year + 1;
  a.schoolName = collegeNameFor(rng, a.region);
  a.history.push({ year: year + 1, event: `${a.schoolName} 진학` });
}
function toJuniorCollege(rng, p, year) {
  const a = p.amateur;
  a.highSchool = a.schoolName;
  a.level = 'junior_college'; a.grade = 0; a.enrollYear = year + 1;
  a.schoolName = schoolNameFor(rng, 'junior_college', a.region);
  a.history.push({ year: year + 1, event: `${a.schoolName} 진학(2년제)` });
}
/** 2년제 졸업 → 4년제 3학년 편입 (2년 이수를 인정) */
function transferToFourYear(rng, p, year) {
  const a = p.amateur;
  a.juniorCollege = { schoolName: a.schoolName, enrollYear: a.enrollYear, graduated: year };
  a.level = 'college'; a.grade = 2; a.enrollYear = year + 1; a.transfer = true;
  a.schoolName = collegeNameFor(rng, a.region);
  a.history.push({ year: year + 1, event: `${a.juniorCollege.schoolName} 졸업 → ${a.schoolName} 3학년 편입` });
}
function toIndependent(p, year) {
  const a = p.amateur;
  if (a.level === 'high_school') a.highSchool = a.schoolName;
  if (a.level === 'junior_college') a.juniorCollege = { schoolName: a.schoolName, enrollYear: a.enrollYear, graduated: year };
  a.level = 'independent'; a.grade = 0;
  a.schoolName = '독립리그';
  a.history.push({ year: year + 1, event: '독립리그 입단' });
}

// ---------------- 드래프트 대상 유형 · 아마추어 경력 필드 ----------------

const jcYears = state => (state.rules?.draft?.juniorCollege?.years ?? DEFAULT_RULES.draft.juniorCollege.years);
const jcPerGrade = state => ruleValue(state.rules?.amateur?.jcPerGrade ?? DEFAULT_RULES.amateur.jcPerGrade);

/** 아마추어 레벨 → 유형 키 */
export function typeKeyOfLevel(level) {
  return level === 'college' ? 'four_year_college' : level === 'junior_college' ? 'junior_college' : level === 'independent' ? 'independent_league' : level === 'international' ? 'international' : 'high_school';
}

/** 아마추어 시즌 기록 추가: 최근 4시즌은 상세, 통산은 유형(레벨)별 합계로 보존 */
export function addSeasonLine(p, line) {
  const a = p.amateur;
  a.stats.push(line);
  if (a.stats.length > 4) a.stats.shift();
  const c = (a.amateurCareerStats ||= { seasons: 0, total: {}, byLevel: {} });
  c.seasons += 1;
  const add = (o) => { for (const [k, v] of Object.entries(line)) if (typeof v === 'number' && k !== 'year') o[k] = (o[k] || 0) + v; };
  add(c.total);
  const lvRec = (c.byLevel[line.level] ||= {});
  add(lvRec);
  lvRec.seasons = (lvRec.seasons || 0) + 1;
  a.amateurGamesPlayed = c.total.g || 0;
}

/**
 * 아마추어 경력 필드 계산(생성·학년 진행·신청·마이그레이션 때 호출). 모든 값은 level·grade·applied 에서 유도되므로
 * 다시 계산해도 같은 결과가 나온다.
 * amateurCareerType: high_school | junior_college | four_year_college | early_draft_entry | independent_league | international
 * draftEntryType: regular(졸업 예정 자동 대상) | early(신청 필요) | open(신청자) | null(올해 대상 아님)
 * graduationStatus: enrolled | expected | graduated | left_early | not_applicable
 */
export function syncAmateurFields(state, p, year = state.year) {
  const a = p.amateur;
  if (!a) return p;
  const yrs = state.rules?.draft?.earlyEntry?.collegeYears ?? 2;
  const jy = jcYears(state);
  const lv = a.level;
  const early = lv === 'college' && a.grade < 4 && a.grade >= yrs && a.applied;
  a.amateurCareerType = early ? 'early_draft_entry' : typeKeyOfLevel(lv);
  a.schoolType = LEVEL_SCHOOL[lv] || null;
  a.collegeEnrollmentYear = (lv === 'college' || lv === 'junior_college') ? a.enrollYear ?? null : (a.juniorCollege?.enrollYear ?? null);
  a.collegeYearsCompleted = lv === 'college' ? a.grade : lv === 'junior_college' ? a.grade : a.juniorCollege ? jy : 0;
  if (a.status === 'signed' || a.status === 'drafted') {
    // 지명·입단 시점 값 유지
  } else if (lv === 'high_school') a.graduationStatus = a.grade >= 3 ? 'expected' : 'enrolled';
  else if (lv === 'junior_college') a.graduationStatus = a.grade >= jy ? 'expected' : 'enrolled';
  else if (lv === 'college') a.graduationStatus = a.grade >= 4 ? 'expected' : 'enrolled';
  else a.graduationStatus = 'not_applicable';
  const et = entryType(state, p, year);
  a.draftEntryType = !et ? null : et === 'early_draft_entry' ? 'early' : (et === 'independent_league' || et === 'international') ? 'open' : 'regular';
  a.draftEligibilityYear = lv === 'high_school' ? year + Math.max(0, 3 - a.grade)
    : lv === 'junior_college' ? year + Math.max(0, jy - a.grade)
    : lv === 'college' ? (a.grade >= 4 || (a.applied && a.grade >= yrs) ? year : year + Math.max(0, yrs - a.grade))
    : year;
  // 얼리 신청 기록: 이번 시즌 기록이면 신청 여부를 따라가고(신청·미신청), 결과 상태(지명·복귀 등)는 그대로 둔다. 새 시즌 기록은 prepareApplications 가 만든다
  if (lv === 'college' && a.grade >= yrs && a.grade < 4 && a.status === 'active') {
    const ea = a.earlyApplication;
    if (!ea) a.earlyApplication = { year, status: a.applied ? 'applied' : 'not_applied' };
    else if (['applied', 'not_applied'].includes(ea.status) && (ea.year === year || a.applied)) a.earlyApplication = { year, status: a.applied ? 'applied' : 'not_applied' };
    if (a.applied && !a.earlyDraft?.applications?.some(x => x.year === year)) recordEarlyApplication(state, p, year);
  }
  if (lv !== 'college' || a.grade >= 4) { if (a.earlyApplication && a.earlyApplication.status === 'applied' && lv !== 'college') a.earlyApplication.status = 'closed'; }
  a.amateurGamesPlayed = a.amateurCareerStats?.total?.g ?? (a.stats || []).reduce((x, l) => x + (l.g || 0), 0);
  return p;
}

/** 경력 유형(프로 선수 포함). 아마추어 기록이 없는 초기 생성 선수는 학력으로 추정(기본값) */
export function careerTypeOf(p) {
  if (p.amateur?.amateurCareerType) return p.amateur.amateurCareerType;
  if (p.foreign) return 'international';
  return p.education === '대졸' ? 'four_year_college' : p.education === '전문대졸' ? 'junior_college' : 'high_school';
}

/** 구버전 아마추어 기록 → 경력 필드 채우기 (세이브 v6) */
export function migrateAmateurFields(state) {
  const fill = p => {
    const a = p.amateur;
    if (!a) return;
    if (!a.amateurCareerStats) {
      const c = { seasons: 0, total: {}, byLevel: {} };
      for (const line of a.stats || []) {
        c.seasons += 1;
        for (const [k, v] of Object.entries(line)) if (typeof v === 'number' && k !== 'year') { c.total[k] = (c.total[k] || 0) + v; (c.byLevel[line.level] ||= {})[k] = ((c.byLevel[line.level] ||= {})[k] || 0) + v; }
        c.byLevel[line.level].seasons = (c.byLevel[line.level].seasons || 0) + 1;
      }
      a.amateurCareerStats = c;
    }
    syncAmateurFields(state, p);
    // 구버전: 얼리 신청 기록이 이력에만 있던 선수 → 얼리드래프트 이력 생성
    if (!a.earlyDraft && (a.applied || (a.history || []).some(h => h.event === '얼리 드래프트 신청'))) {
      const y = (a.history || []).filter(h => h.event === '얼리 드래프트 신청').map(h => h.year).pop() ?? state.year;
      recordEarlyApplication(state, p, y);
      const app = a.earlyDraft.applications.at(-1);
      if (p.draft?.type === 'early_draft_entry') Object.assign(app, { outcome: 'signed', round: p.draft.round, pickNo: p.draft.no, teamId: p.draft.teamId, bonus: p.draft.bonus });
      else if (a.status === 'drafted') app.outcome = 'drafted';
    }
  };
  for (const p of Object.values(state.amateurs || {})) fill(p);
  for (const p of Object.values(state.players || {})) if (p.amateur) {
    const keep = p.amateur.amateurCareerType;
    fill(p);
    // 입단 선수: 지명 당시 유형을 보존(draft.type 이 있으면 그것)
    if (AMATEUR_TYPES[p.draft?.type]) p.amateur.amateurCareerType = p.draft.type; else if (keep) p.amateur.amateurCareerType = keep;
    p.amateur.draftEntryType = p.amateur.draftEntryType ?? null;
  }
}

// ---------------- 얼리드래프트 이력 ----------------
/**
 * 얼리드래프트 신청 이력(기록 전용 — 드래프트 가치·평가·계약에는 쓰지 않는다): 신청 시점의 학교·학년·대학 경력과 결과를 보존한다.
 * a.earlyDraft = { applications: [{ year, school, grade, collegeSeasons, collegeGames, collegeStats, outcome, round, pickNo, teamId, bonus }] }
 * outcome: applied(신청) → drafted(지명) → signed(입단) | refused(계약 거부) | undrafted_returned(미지명·대학 복귀)
 */
export function collegeExperience(p) {
  const c = p.amateur?.amateurCareerStats?.byLevel?.college || {};
  const games = c.g || 0;
  return { seasons: c.seasons || 0, games, stats: c, level: clamp(games / 70, 0, 1) };
}
export function recordEarlyApplication(state, p, year = state.year) {
  const a = p.amateur;
  const ex = collegeExperience(p);
  const ed = (a.earlyDraft ||= { applications: [] });
  if (ed.applications.some(x => x.year === year)) return ed;
  ed.applications.push({ year, school: a.schoolName, grade: a.grade, collegeSeasons: ex.seasons, collegeGames: ex.games, collegeStats: { ...ex.stats }, outcome: 'applied' });
  return ed;
}
export function setEarlyOutcome(p, outcome, extra = {}, year = null) {
  const app = p.amateur?.earlyDraft?.applications?.at(-1);
  if (!app || (year != null && app.year !== year)) return; // 지난해 신청 기록은 건드리지 않는다
  Object.assign(app, { outcome, ...extra });
}
