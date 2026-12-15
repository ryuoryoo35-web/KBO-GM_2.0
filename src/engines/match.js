// 경기 시뮬레이션 엔진 v2 — 투구 단위
//  투구: 구종 선택(구사율·카운트) → 구속·위력·제구(피로 반영) → 스트라이크존 → 스윙/컨택/파울
//  인플레이: 타구 속도·발사각·방향 → 타구 유형·비거리 → 펜스(구장)·수비수 능력 → 안타/장타/홈런/아웃/실책
//  주자: 포스·태그업·추가 진루·주루사, 도루·견제사·폭투·포일
//  모든 기록은 이 엔진의 플레이 결과에서만 만들어진다.
import { clamp } from '../core/rng.js';
import { defenseAt, battingValue, PITCH_KO } from './player.js';
import { nextCount, forceAdvance, advanceAll, isSaveSituation } from './rules.js';
import { fenceDistance, NEUTRAL_STADIUM } from '../data/stadiums.js';
import { eff, lvl, skill, perceive, hnorm, stealSuccessP, sacBuntP, buntHitP, buntSkill } from './tactics.js';

/** 보정 상수 — scripts/balance.js 로 다시즌 검증 (docs/BALANCE_REPORT.md) */
export const CAL = {
  zone: 0.47, zSwing: 0.66, oSwing: 0.29, zContact: 0.872, oContact: 0.645, zFoul: 0.50, oFoul: 0.55, hbp: 0.0045,
  ev: 131, evSd: 13.5, la: 12, laSd: 25, drag: 0.70,
  gbHit: 0.27, ldHit: 0.69, fbShallowHit: 0.33, fbWallHit: 0.42, fbRoutineHit: 0.055, puHit: 0.015,
  err: 0.03, wp: 0.0042, pb: 0.0011, pickoff: 0.0011,
  stealAttempt: 0.1, stealBase: 0.735, sendHome: 0.62
};

const OF = ['LF', 'CF', 'RF'];
const POS_KO_SHORT = { P: '투수', C: '포수', '1B': '1루수', '2B': '2루수', '3B': '3루수', SS: '유격수', LF: '좌익수', CF: '중견수', RF: '우익수' };

export function makeWeather(rng, stadium, month = 6) {
  if (stadium && stadium.dome) return { desc: '돔', temp: 22, wind: 'none', windSpeed: 0, hrMult: 1, distMult: 1 };
  const baseTemp = { 3: 11, 4: 16, 5: 21, 6: 25, 7: 28, 8: 29, 9: 24, 10: 17, 11: 10 }[month] ?? 22;
  const temp = Math.round(baseTemp + rng.normal(0, 3));
  const windSpeed = Math.max(0, Math.round(rng.normal(3, 2)));
  const wind = windSpeed < 2 ? 'none' : rng.pick(['out', 'in', 'cross', 'cross']);
  const sky = rng.weighted([['맑음', 5], ['구름', 3], ['흐림', 2]]);
  // 비거리 배수: 기온 1℃당 약 0.15%, 풍속 1m/s당 약 0.8% (단순 모델)
  const distMult = clamp(1 + (temp - 22) * 0.0015 + (wind === 'out' ? windSpeed * 0.008 : wind === 'in' ? -windSpeed * 0.008 : 0), 0.94, 1.06);
  return { desc: sky, temp, wind, windSpeed, distMult, hrMult: distMult };
}
const WIND_KO = { none: '무풍', out: '외야 방향', in: '홈 방향', cross: '측풍' };
export const weatherText = w => (w.desc === '돔' ? '돔구장' : `${w.desc} ${w.temp}℃ · ${WIND_KO[w.wind]}${w.windSpeed ? ` ${w.windSpeed}m/s` : ''}`);

function newBatLine(id, pos, order) {
  return { id, pos, order, ph: 0, pr: 0, ds: 0, pa: 0, ab: 0, r: 0, h: 0, d2: 0, d3: 0, hr: 0, rbi: 0, bb: 0, ibb: 0, so: 0, kl: 0, hbp: 0, sf: 0, sh: 0, sb: 0, cs: 0, pk: 0, oob: 0, gidp: 0, e: 0, pb: 0 };
}
function newPitLine(id, gs) {
  return { id, gs: gs ? 1 : 0, outs: 0, bf: 0, h: 0, r: 0, er: 0, bb: 0, so: 0, kl: 0, hr: 0, hbp: 0, wp: 0, pko: 0, pitches: 0, w: 0, l: 0, sv: 0, hld: 0, bs: 0 };
}

/** 투수 한계 투구수 (체력·보직) */
export function pitchLimit(p, isStarter) {
  const st = p.pitch.stamina;
  return isStarter ? Math.round(38 + st * 0.8) : Math.round(14 + st * 0.55);
}

/** 경기 중 피로 패널티: 한계의 80%부터 서서히, 한계를 넘으면 빠르게 (+ 경기 전 누적 피로) */
export function fatiguePenalty(pitches, limit, pregame = 0) {
  return Math.max(0, pitches - limit * 0.8) * 0.22 + Math.max(0, pitches - limit) * 0.4 + pregame * 0.15;
}

/** 타구 비거리(m): 속도(km/h)·발사각(도) 단순 탄도 + 공기저항 근사 */
/** 파워 → 타구 속도 가산(75 초과 구간은 증가 폭 완화: 극단적 홈런 수 방지) */
export const powerEv = pw => (Math.min(pw, 75) - 55) * 0.38 + Math.max(0, pw - 75) * 0.22;

export function carryDistance(evKmh, laDeg, mult = 1) {
  if (laDeg <= 0) return 0;
  const v = evKmh / 3.6;
  // 공기 저항 근사: 진공 포물선은 45°에서 최대지만 실제 타구는 25~30° 부근에서 가장 멀리 간다.
  // 28°까지는 사인 곡선으로 증가, 이후 선형 감소(높이 뜬 공은 체공 시간 동안 감속).
  const la = Math.min(laDeg, 80);
  const shape = la <= 28 ? Math.sin((la / 28) * Math.PI / 2) : Math.max(0.15, 1 - (la - 28) * 0.014);
  return (v * v / 9.8) * shape * CAL.drag * mult;
}

/**
 * 경기 진행
 * cfg: home/away { team, lineup:[{id,pos}], sp, bullpen:[ids], closer, setup:[ids], tactics },
 *      players, rng, stadium, weather, maxInnings, log(중계 기록), trace(타석별 상세 기록), importance(0~1)
 */
export function simulateGame(cfg) {
  const { players, rng } = cfg;
  const stadium = { ...NEUTRAL_STADIUM, ...(cfg.stadium || {}) };
  const weather = cfg.weather || { distMult: 1 };
  const maxInnings = cfg.maxInnings ?? 11;
  const logOn = cfg.log !== false;
  const traceOn = !!cfg.trace;
  const importance = cfg.importance ?? 0;
  const P = id => players[id];
  // v0.6: 경기 중 작전 지시(사용자 구단). control = { side: 'home'|'away', orders: { [결정 번호]: 지시 }, after: 마지막으로 답한 번호, mode: 'every'|'key'|'none' }
  const control = cfg.control || null;
  let dseq = 0, subSeq = 0;

  const mkSide = (s, key) => {
    const defense = {};
    for (const l of s.lineup) if (l.pos !== 'DH') defense[l.pos] = l.id;
    return {
      key, team: s.team, tactics: s.tactics || {}, lineup: s.lineup.map(l => ({ ...l })), idx: 0,
      bat: s.lineup.map((l, i) => newBatLine(l.id, l.pos, i + 1)), defense,
      pitcher: s.sp, pitLines: [newPitLine(s.sp, true)], apps: [{ id: s.sp, entryLead: 0, entryRunners: 0, blown: false, starter: true, saveOpp: false, faced: {} }],
      bullpen: (s.bullpen || []).filter(id => id !== s.sp && P(id) && !P(id).injury), closer: s.closer, setup: s.setup || [],
      runs: 0, hits: 0, errors: 0, line: [], lob: 0, timesFaced: {},
      // 벤치(대타·대주자 후보)와 이미 출전한 선수(교체되어 나간 선수는 재출전 불가)
      bench: (s.bench || []).filter(id => P(id) && !P(id).injury && !s.lineup.some(l => l.id === id)),
      used: new Set(s.lineup.map(l => l.id)), subs: [], dsubs: [], // subs: 대타·대주자 / dsubs: 대수비·수비 위치 변경
      hnr: { att: 0, advance: 0, hit: 0, doubled: 0, ksCs: 0, cs: 0, sb: 0, foul: 0, other: 0 },
      // v0.6: 감독(성향·능력·전술)과 작전 기록
      M: s.mgr || { id: `M-${s.team?.id || key}`, style: 'balanced', m: null, coach: {}, tactics: s.tactics || {} },
      ctl: !!control && control.side === key,
      long: s.long || [], lefty: s.lefty || [],
      align: { infield: 'normal', outfield: 'normal', shift: false },
      tac: { sbAtt: 0, sb: 0, dsAtt: 0, ds2: 0, buntAtt: 0, buntOk: 0, bhAtt: 0, bh: 0, rnh: 0, ph: 0, pr: 0, defSub: 0, posChg: 0, ibb: 0, shiftPA: 0, inPA: 0, dpPA: 0, deepPA: 0, pc: {}, orders: 0, lefty: 0, tto: 0, long: 0 }
    };
  };
  const away = mkSide(cfg.away, 'away');
  const home = mkSide(cfg.home, 'home');
  const log = [], pas = [];
  let inning = 1, top = true, outs = 0, bases = [null, null, null], virtOuts = 0;
  const leadEvents = [];
  let mid = []; // 타석 도중 이벤트(도루·폭투 등)

  const battingSide = () => (top ? away : home);
  const fieldingSide = () => (top ? home : away);
  const curPitLine = s => s.pitLines[s.pitLines.length - 1];
  const curApp = s => s.apps[s.apps.length - 1];
  const leadOf = s => s.runs - (s === home ? away : home).runs;
  const mask = () => (bases[0] ? 1 : 0) | (bases[1] ? 2 : 0) | (bases[2] ? 4 : 0);
  const say = txt => { if (logOn) log.push({ inning, top, text: txt, outs, bases: mask(), score: [away.runs, home.runs] }); };
  const lineOf = (side, id) => side.bat.find(l => l.id === id);
  const runnerOf = (id, fs, earned = true) => ({ id, resp: fs.pitcher, earned });
  const fielder = (fs, pos) => (pos === 'P' ? P(fs.pitcher) : P(fs.defense[pos]));
  const defAt = (fs, pos) => (pos === 'P' ? 45 : defenseAt(fielder(fs, pos), pos));
  const spd = r => (r ? P(r.id).bat.speed * 0.6 + P(r.id).bat.baserun * 0.4 : 55);

  function addOut(n = 1) { outs += n; virtOuts += n; curPitLine(fieldingSide()).outs += n; }

  // ---------- 득점 ----------
  function scoreRun(runner, rbiTo, { unearned = false } = {}) {
    const bs = battingSide(), fs = fieldingSide();
    const before = leadOf(bs);
    bs.runs += 1;
    bs.line[bs.line.length - 1] += 1;
    lineOf(bs, runner.id).r += 1;
    const rp = fs.pitLines.find(l => l.id === runner.resp) || curPitLine(fs);
    rp.r += 1;
    if (runner.earned && !unearned && virtOuts < 3) rp.er += 1;
    if (rbiTo) rbiTo.rbi += 1;
    const after = leadOf(bs);
    if (before <= 0 && after > 0) leadEvents.push({ side: bs.key, w: bs.pitcher, l: runner.resp });
    if (before < 0 && after >= 0) {
      const a = curApp(fs);
      a.blown = true;
      if (a.saveOpp && !a.bsCounted) { curPitLine(fs).bs = 1; a.bsCounted = true; }
    }
  }
  const scoreAll = (list, rbiTo, opt) => { for (const r of list) scoreRun(r, rbiTo, opt); };

  // ---------- 능력치 ----------
  function pitcherState(fs) {
    const p = P(fs.pitcher);
    const app = curApp(fs);
    const pl = curPitLine(fs);
    const lim = pitchLimit(p, app.starter);
    // 구원투수는 짧은 이닝 전력투구: 한계 투구수 전까지 구위·제구 소폭 보정(선발과 같은 능력치라도 불펜에서 조금 더 강함)
    const relief = !app.starter && pl.pitches < lim ? 1.5 : 0;
    const pen = fatiguePenalty(pl.pitches, lim, p.fatigue || 0) - relief;
    const cond = ((p.condition ?? 100) - 100) * 0.1;
    const late = inning >= 7 && Math.abs(leadOf(fs)) <= 2;
    const clutch = (late || bases[1] || bases[2]) ? (p.pitch.clutch - 50) * 0.12 : 0;
    // 주자 견제(슬라이드 스텝): 1루 주자가 있을 때 견제를 강하게 할수록 도루는 줄지만 투구 집중도가 약간 떨어짐
    const hold = bases[0] && !bases[1] ? (eff(fs.M, 'holdRunners') - 50) * 0.02 : 0;
    return { p, pen, cond: cond - Math.max(0, hold), clutch, lim };
  }
  function batterEff(b, ps, side) {
    const pit = ps.p;
    const bSide = b.bats === 'S' ? (pit.throws === 'L' ? 'R' : 'L') : b.bats;
    const batVs = pit.throws === 'L' ? b.bat.vsL : b.bat.vsR;
    const pitVs = bSide === 'L' ? pit.pitch.vsL : pit.pitch.vsR;
    const plat = (batVs - 52) * 0.35 - (pitVs - 52) * 0.35;
    const cond = ((b.condition ?? 100) - 100) * 0.15 + ((b.morale ?? 70) - 70) * 0.03 - Math.max(0, (b.fatigue || 0) - 40) * 0.08;
    const tto = (side.timesFaced[`${pit.id}|${b.id}`] || 0) >= 2 ? 2.5 : 0; // 같은 투수와 세 번째 대결부터 타자 유리
    const m = plat + cond + tto;
    return { bSide, contact: b.bat.contact + m, power: b.bat.power + m * 0.8, eye: b.bat.eye + m * 0.6, avoidK: b.bat.avoidK + m, gap: b.bat.gap + m * 0.6, speed: b.bat.speed, style: b.bat.style, direction: b.bat.direction };
  }

  /** 구종 선택: 구사율 × 카운트 상황 가중치 */
  function choosePitch(p, balls, strikes) {
    const w = p.pitch.pitches.map(x => {
      let k = x.usage;
      if (x.type === 'FB') { if (balls > strikes) k *= 1.5; if (balls === 0 && strikes === 0) k *= 1.15; if (strikes === 2 && balls < 2) k *= 0.8; }
      else { if (strikes === 2 && balls < 3) k *= 1.35; if (balls === 3) k *= 0.6; }
      return [x, Math.max(1, k)];
    });
    return rng.weighted(w);
  }

  // ---------- 투수 교체 ----------
  function availableRelievers(fs) { return fs.bullpen.filter(id => !fs.pitLines.some(l => l.id === id) && !P(id).injury); }
  function bringIn(fs, id, why) {
    const runners = bases.filter(Boolean).length;
    const lead = leadOf(fs);
    fs.pitcher = id;
    const nl = newPitLine(id, false); nl.ent = [inning, lead, runners, outs]; // 등판 상황: 이닝·리드·주자 수·아웃 (분석용, 합산 제외)
    fs.pitLines.push(nl);
    fs.apps.push({ id, entryLead: lead, entryRunners: runners, blown: false, starter: false, entryInning: inning, entryOuts: outs, saveOpp: isSaveSituation(lead, runners), faced: {} }); // 공식 규칙: 이닝과 무관하게 세이브 상황에서 등판한 구원투수
    say(`투수 교체: ${P(id).name}${why ? ` (${why})` : ''}`);
  }
  const relieverScore = (id, vsHand) => {
    const t = P(id).pitch;
    const v = t.stuff * 0.33 + t.movement * 0.2 + t.control * 0.25 + (t.velocity - 145) * 1.2 + (t.aptRP - 50) * 0.1 - (P(id).fatigue || 0) * 0.25;
    return vsHand ? v + ((vsHand === 'L' ? t.vsL : t.vsR) - 52) * 0.3 : v;
  };
  /** 감독이 보는 투구 수 한도: 실제 한계(체력) × 전술 한도 조정, 투수 운용 능력·투수코치가 낮으면 한계를 잘못 읽는다 */
  function seenLimit(fs, app) {
    const p = P(fs.pitcher);
    let lim = pitchLimit(p, app.starter);
    if (app.starter) lim *= 1 + eff(fs.M, 'pitchCap') / 100;
    const sk = skill(fs.M, 'pitching', 'pitching');
    return Math.round(lim * (1 + hnorm(fs.M.id, 'lim', p.name) * 0.09 * (1 - sk)));
  }
  /** 투수 교체 판단(부작용 없음): { pick, why } 또는 null */
  function pitchDecision(fs, atInningStart) {
    const app = curApp(fs);
    const pl = curPitLine(fs);
    const lim = seenLimit(fs, app);
    const lead = leadOf(fs);
    const runners = bases.filter(Boolean).length;
    const late = inning >= 7;
    const close = Math.abs(lead) <= 2;
    // 투수 운용 성향(hook 0~100): 낮을수록 선발·구원을 길게 믿고, 높을수록 빨리 바꿈. 불펜 조기 투입·중요 경기일수록 빨라짐
    const hook = (eff(fs.M, 'hook') - 50) + importance * 15 + (eff(fs.M, 'bullpenEarly') - 50) * 0.25;
    const h = clamp(hook / 50, -1, 1.3);
    const avail = availableRelievers(fs);
    if (!avail.length) return null;
    const closerOk = fs.closer && avail.includes(fs.closer);
    const bs = battingSide();
    const nextB = P(bs.lineup[bs.idx].id);
    const curP = P(fs.pitcher);
    const nextHand = nextB.bats === 'S' ? (curP.throws === 'L' ? 'R' : 'L') : nextB.bats;
    // 9회 이후 세이브 상황 → 마무리 (중요 경기는 8회 2사 주자 있을 때도)
    if (fs.pitcher !== fs.closer && closerOk && isSaveSituation(lead, runners)) {
      if ((atInningStart && inning >= 9) || (importance >= 0.5 && inning === 8 && outs === 2 && runners > 0)) return { pick: fs.closer, why: '마무리' };
    }
    // 마무리를 승부처에 쓰는 운용: 8회 이후 1~2점 리드 득점권 위기
    if (eff(fs.M, 'closer') === 'leverage' && closerOk && fs.pitcher !== fs.closer && !atInningStart && inning >= 8 && lead >= 1 && lead <= 2 && (bases[1] || bases[2])) return { pick: fs.closer, why: '승부처 마무리 투입' };
    if (atInningStart && inning >= 9 && lead === 0 && closerOk && fs.pitcher !== fs.closer && !app.starter && pl.outs >= 3) return { pick: fs.closer, why: '동점 상황' };
    // 좌완 원포인트: 임무(좌타자 상대)를 마치면 교체
    if (app.spec && pl.bf >= 1 && nextHand === 'R' && avail.some(id => id !== fs.closer)) {
      const pick = avail.filter(id => id !== fs.closer).sort((a, b) => relieverScore(b, 'R') - relieverScore(a, 'R'))[0];
      return { pick, why: '원포인트 임무 완료' };
    }
    if (!atInningStart && late && close && (bases[1] || bases[2]) && nextHand === 'L' && curP.throws === 'R' && battingValue(nextB) >= 56 && eff(fs.M, 'lefty') >= 45 && fs.pitcher !== fs.closer) {
      const lefties = avail.filter(id => id !== fs.closer && P(id).throws === 'L' && P(id).pitch.vsL >= 55);
      const pick = lefties.sort((a, b) => relieverScore(b, 'L') - relieverScore(a, 'L'))[0];
      if (pick && relieverScore(pick, 'L') >= relieverScore(fs.pitcher, 'L') - 2) return { pick, why: '좌완 원포인트', spec: true };
    }
    let need = false, why = '';
    if (pl.pitches >= lim * (1.05 - hook * 0.004)) { need = true; why = '투구수'; }
    if (app.starter) {
      if (pl.r >= 6 - Math.round(h * 1.5) || (pl.r >= 5 - Math.round(h) && inning <= 5)) { need = true; why = '난조'; }
      // 리드 지키기: 빠른 교체형은 6회부터, 선발 신뢰형은 8회부터 리드 상황에서 불펜 가동
      const protectFrom = h >= 0.3 ? 6 : h <= -0.3 ? 8 : 7;
      if (inning >= protectFrom && lead >= 1 && lead <= 3 && pl.pitches >= lim * (0.85 - hook * 0.002) && atInningStart) { need = true; why = '리드 지키기'; }
      // 타순 3회차: 데이터형 운용은 접전에서 상대 타순이 세 번째 돌기 전에 교체
      if (!need && eff(fs.M, 'tto') && atInningStart && inning >= 5 && inning <= 7 && lead >= -1 && lead <= 3 && pl.bf >= 18) { need = true; why = '타순 3회차'; }
    } else {
      // 한 이닝을 마친 구원은 다음 이닝 교체. 선발 신뢰형 감독은 무실점·투구수 여유가 있는 중간 투수에게 한 이닝 더 맡김
      const stretch = h <= -0.3 && fs.pitcher !== fs.closer && pl.r === 0 && pl.outs < 6 && pl.pitches < lim * 0.55;
      const longMan = app.long && pl.pitches < lim * 0.8 && pl.r <= 2; // 롱릴리프는 투구 수가 허락하면 계속
      if (atInningStart && pl.outs >= 3 && (app.entryInning ?? inning) < inning && !stretch && !longMan && !(fs.pitcher === fs.closer && importance >= 0.5 && pl.outs < 6)) need = true;
      if (pl.r >= 3 && !atInningStart) { need = true; why = '난조'; }
      // 리드 위기: 이번 등판 실점 + 동점 주자가 누상 또는 타석 → 교체 (빠른 교체형 1실점, 균형 2실점, 신뢰형 3실점부터. 마무리 제외)
      const crisisRuns = h >= 0.3 ? 1 : h <= -0.3 ? 3 : 2;
      if (!atInningStart && fs.pitcher !== fs.closer && pl.r >= crisisRuns && lead >= 1 && lead <= runners + 1) { need = true; why = '리드 위기'; }
    }
    // 위기: 7회 이후 접전 + 득점권 주자 + (지친 투수 또는 이 경기에서 이 타자에게 2안타 이상 허용)
    const faced = app.faced[nextB.id] || 0;
    if (!need && !atInningStart && late && close && (bases[1] || bases[2]) && (pl.pitches >= lim * (0.9 - h * 0.15) || faced >= 2)) { need = true; why = faced >= 2 ? '상대 전적' : '위기'; }
    if (!need) return null;
    let pick = null, long = false;
    const crisis = late && close && (bases[1] || bases[2]);
    if (late && Math.abs(lead) <= 3) {
      pick = fs.setup.filter(id => avail.includes(id)).sort((a, b) => relieverScore(b, nextHand) - relieverScore(a, nextHand))[0] || null;
      if (!pick && inning >= 9 && closerOk && lead >= 0) pick = fs.closer;
    }
    // 선발이 일찍 무너지면 롱릴리프(체력 좋은 투수)로 이닝을 메운다
    if (!pick && app.starter && inning <= 4 && eff(fs.M, 'longRelief') >= 40) {
      const pool = avail.filter(id => id !== fs.closer && !fs.setup.includes(id));
      const longs = pool.filter(id => fs.long.includes(id));
      const cand = (longs.length ? longs : pool).sort((a, b) => P(b).pitch.stamina - P(a).pitch.stamina)[0];
      if (cand && P(cand).pitch.stamina >= 45) { pick = cand; long = true; why = why || '롱릴리프'; }
    }
    if (!pick) {
      const pool = avail.filter(id => id !== fs.closer && !fs.setup.includes(id));
      const nonCloser = avail.filter(id => id !== fs.closer);
      const list = pool.length ? pool : nonCloser.length ? nonCloser : avail;
      const sorted = list.slice().sort((a, b) => relieverScore(b, crisis ? nextHand : null) - relieverScore(a, crisis ? nextHand : null));
      // 접전·위기·세이브 상황이면 가장 좋은 투수, 큰 점수 차면 추격조
      const saveSit = lead >= 1 && isSaveSituation(lead, runners);
      pick = Math.abs(lead) <= 2 || crisis || saveSit ? sorted[0] : sorted[sorted.length - 1];
    }
    return pick ? { pick, why, long } : null;
  }
  function maybeChangePitcher(fs, atInningStart) {
    const d = pitchDecision(fs, atInningStart);
    if (!d) return;
    bringIn(fs, d.pick, d.why);
    const a = curApp(fs);
    if (d.spec) { a.spec = true; fs.tac.lefty += 1; }
    if (d.long) { a.long = true; fs.tac.long += 1; }
    if (d.why === '타순 3회차') fs.tac.tto += 1;
    fs.tac.pc[d.why || '교대'] = (fs.tac.pc[d.why || '교대'] || 0) + 1;
  }

  // ---------- 선수 교체(대타·대주자) ----------
  /** 교체 선수가 그 자리 수비를 맡을 수 있는지: 지명타자 자리, 해당 포지션 경험, 또는 포수가 아닌 코너 포지션 */
  const canPlay = (p, pos) => pos === 'DH' || !!p.field.positions[pos] || (pos !== 'C' && ['LF', 'RF', '1B'].includes(pos));
  const hitValueVs = (p, pit, side = null) => battingValue(p) + ((pit.throws === 'L' ? p.bat.vsL : p.bat.vsR) - 52) * 0.35 * (side ? 0.5 + eff(side.M, 'platoon') / 100 : 1) + ((p.condition ?? 100) - 100) * 0.15 - Math.max(0, (p.fatigue || 0) - 40) * 0.08;
  const runValue = p => p.bat.speed * 0.6 + p.bat.baserun * 0.4;
  function substitute(side, slot, newId, type) {
    const old = side.lineup[slot];
    const pos = old.pos;
    side.lineup[slot] = { id: newId, pos };
    if (pos !== 'DH') side.defense[pos] = newId;
    side.bench = side.bench.filter(id => id !== newId);
    side.used.add(newId);
    const line = newBatLine(newId, pos, slot + 1);
    line[type === 'PH' ? 'ph' : type === 'PR' ? 'pr' : 'ds'] = 1;
    let at = -1;
    side.bat.forEach((l, i) => { if (l.order === slot + 1) at = i; });
    side.bat.splice(at + 1, 0, line);
    (type === 'DEF' ? side.dsubs : side.subs).push({ n: ++subSeq, inn: inning, top, type, out: old.id, in: newId, pos, order: slot + 1 });
    if (type !== 'DEF' && pos !== 'DH' && (P(newId).field.positions[pos] ?? 0) < 0.5) side.needReorg = true;
    if (type === 'PH') side.tac.ph += 1; else if (type === 'PR') side.tac.pr += 1; else side.tac.defSub += 1;
    say(`${type === 'PH' ? '대타' : type === 'PR' ? '대주자' : '대수비'}: ${P(newId).name} (${P(old.id).name} 대신, ${pos === 'DH' ? '지명타자' : POS_KO_SHORT[pos]} 자리)`);
  }
  /** 감독이 보는 타격 가치(타자 운용 능력이 낮으면 선수 가치를 잘못 읽음) */
  const seenHit = (side, p, pit) => hitValueVs(p, pit, side) + hnorm(side.M.id, 'hv', p.name) * 7 * (1 - skill(side.M, 'hitting'));
  /** 대수비: 리드 상황 경기 후반, 수비가 확실히 나은 벤치 선수로 교체 (대수비 성향이 강할수록 일찍·자주) */
  function defensiveSubs(fs) {
    if (!fs.bench.length) return;
    const lead = leadOf(fs), d = eff(fs.M, 'defSub');
    if (inning < (d >= 70 ? 7 : 8) || lead < 1 || lead > 3 || d <= 10) return;
    const thr = 12 - (d - 50) * 0.18; // 대수비 성향 50: 수비 가치 +12 이상, 80: +6.6, 100: +3
    for (const pos of ['SS', 'CF', '2B', '3B', 'C', 'RF', 'LF', '1B']) {
      const slot = fs.lineup.findIndex(l => l.pos === pos);
      if (slot < 0 || !fs.bench.length) continue;
      const cur = P(fs.lineup[slot].id);
      const cand = fs.bench.map(P).filter(p => !p.isPitcher && (p.field.positions[pos] ?? 0) >= 0.7).sort((a, b) => defenseAt(b, pos) - defenseAt(a, pos))[0];
      if (cand && defenseAt(cand, pos) - defenseAt(cur, pos) >= thr) substitute(fs, slot, cand.id, 'DEF');
    }
  }
  /** 교체 후 수비 재구성: 제 포지션이 아닌 곳에 선 선수는 다른 야수와 자리를 바꾸거나 벤치 수비수로 교체 */
  function reorganizeDefense(fs) {
    for (let guard = 0; guard < 3; guard++) {
      let changed = false;
      const slots = fs.lineup.map((l, i) => i).filter(i => fs.lineup[i].pos !== 'DH');
      for (const a of slots) {
        const pa = P(fs.lineup[a].id), posA = fs.lineup[a].pos;
        if ((pa.field.positions[posA] ?? 0) >= 0.5) continue;
        const dA = defenseAt(pa, posA);
        let best = null, gain = 4;
        for (const b of slots) {
          if (b === a) continue;
          const pb = P(fs.lineup[b].id), posB = fs.lineup[b].pos;
          const g = defenseAt(pa, posB) + defenseAt(pb, posA) - dA - defenseAt(pb, posB);
          if (g > gain) { gain = g; best = b; }
        }
        if (best != null) {
          const posB = fs.lineup[best].pos;
          fs.lineup[a].pos = posB; fs.lineup[best].pos = posA;
          fs.defense[posB] = fs.lineup[a].id; fs.defense[posA] = fs.lineup[best].id;
          fs.dsubs.push({ inn: inning, top, type: 'POS', out: null, in: fs.lineup[a].id, pos: posB, swap: fs.lineup[best].id, swapPos: posA });
          fs.tac.posChg += 1;
          say(`수비 위치 변경: ${pa.name} ${POS_KO_SHORT[posB]}, ${P(fs.lineup[best].id).name} ${POS_KO_SHORT[posA]}`);
          changed = true; continue;
        }
        const cand = fs.bench.map(P).filter(p => !p.isPitcher && (p.field.positions[posA] ?? 0) >= 0.7).sort((x, y) => defenseAt(y, posA) - defenseAt(x, posA))[0];
        if (cand && defenseAt(cand, posA) - dA >= 8) { substitute(fs, a, cand.id, 'DEF'); changed = true; }
      }
      if (!changed) break;
    }
  }
  /** 사용자 지시: 두 야수 자리 맞바꾸기 */
  function swapPositions(fs, posA, posB) {
    const a = fs.lineup.findIndex(l => l.pos === posA), b = fs.lineup.findIndex(l => l.pos === posB);
    if (a < 0 || b < 0 || posA === 'DH' || posB === 'DH' || a === b) return false;
    fs.lineup[a].pos = posB; fs.lineup[b].pos = posA;
    fs.defense[posB] = fs.lineup[a].id; fs.defense[posA] = fs.lineup[b].id;
    fs.dsubs.push({ inn: inning, top, type: 'POS', out: null, in: fs.lineup[a].id, pos: posB, swap: fs.lineup[b].id, swapPos: posA });
    fs.tac.posChg += 1;
    say(`수비 위치 변경: ${P(fs.lineup[a].id).name} ${POS_KO_SHORT[posB]}, ${P(fs.lineup[b].id).name} ${POS_KO_SHORT[posA]}`);
    return true;
  }
  /** 대타: 7회 이후(득점권이면 6회) 지고 있거나 접전일 때, 상대 투수 손을 감안해 확실히 나은 타자가 벤치에 있으면 */
  function maybePinchHit(bs, fs) {
    if (!bs.bench.length) return;
    const lead = leadOf(bs);
    const risp = !!(bases[1] || bases[2]);
    if (!(inning >= 7 || (inning >= 6 && risp)) || lead < -3 || lead > 1) return;
    const d = pinchHitChoice(bs, fs);
    if (d) substitute(bs, bs.idx, d.cand.id, 'PH');
  }
  /** 대타 판단(부작용 없음): 대타 활용 성향·플래툰 비중·스타 선수 존중·타자 운용 능력(가치 판단 오차) */
  function pinchHitChoice(bs, fs) {
    const risp = !!(bases[1] || bases[2]);
    const slot = bs.idx, cur = P(bs.lineup[slot].id), pit = P(fs.pitcher), pos = bs.lineup[slot].pos;
    const cand = bs.bench.map(P).filter(p => !p.isPitcher && canPlay(p, pos)).sort((a, b) => seenHit(bs, b, pit) - seenHit(bs, a, pit))[0];
    if (!cand) return null;
    const starKeep = bs.M.style === 'star' && cur.ovr >= 62 ? 4 : 0;
    const need = (risp ? 3 : 5) - (inning >= 9 ? 1 : 0) - (eff(bs.M, 'pinchHit') - 50) / 25 + starKeep;
    const diff = seenHit(bs, cand, pit) - seenHit(bs, cur, pit);
    return diff >= need ? { cand, diff, need } : null;
  }
  /** 대주자: 7회 이후 동점·역전 주자가 걸린 접전에서, 느린 주자를 훨씬 빠른 벤치 선수로 */
  function maybePinchRun(bs) {
    if (!bs.bench.length || inning < 7) return;
    const lead = leadOf(bs);
    if (lead < -2 || lead > 0) return; // 동점 또는 1~2점 차 추격 중
    for (const idx of [1, 0, 2]) {
      const r = bases[idx];
      if (!r) continue;
      const slot = bs.lineup.findIndex(l => l.id === r.id);
      if (slot < 0) continue;
      const pos = bs.lineup[slot].pos;
      const rv = runValue(P(r.id));
      const cand = bs.bench.map(P).filter(p => !p.isPitcher && canPlay(p, pos) && p.bat.speed >= 60).sort((a, b) => runValue(b) - runValue(a))[0];
      if (!cand || runValue(cand) - rv < 18 - (eff(bs.M, 'running') - 50) / 10) continue;
      substitute(bs, slot, cand.id, 'PR');
      bases[idx] = { id: cand.id, resp: r.resp, earned: r.earned }; // 책임 투수·자책 여부는 원래 주자 것을 그대로 승계
      mid.push({ type: 'PR', out: r.id, in: cand.id, base: idx + 1 });
      return;
    }
  }

  // ---------- 히트앤런 ----------
  /** 1루 주자(2루 비어 있음)·2아웃 전·타자 컨택 양호·불리하지 않은 카운트에서 감독 성향에 따라 */
  function shouldHitAndRun(bs, batterP, count) {
    if (!bases[0] || bases[1] || outs >= 2) return false;
    // 1-0, 1-1, 2-0, 2-1, 3-1, 3-2 (풀카운트는 주자 자동 스타트 성격 — 삼진이면 주자까지 잡힐 위험)
    const { balls: c1, strikes: c2 } = count;
    if (!((c1 === 1 && c2 <= 1) || (c1 === 2 && c2 <= 1) || (c1 === 3 && c2 >= 1))) return false;
    const lead = leadOf(bs);
    if (lead < -3 || lead > 3) return false;
    const b = batterP.bat, rv = runValue(P(bases[0].id));
    if (b.contact < 55 || b.avoidK < 50 || rv < 48) return false;
    const tac = lvl(bs.M, 'hitAndRun');
    const p = 0.07 * tac * Math.exp((b.contact + b.avoidK - 120) / 25) * Math.exp((rv - 55) / 30);
    return rng.chance(clamp(p, 0, 0.35));
  }
  /** 히트앤런 주자 스타트 결과(타자가 공을 맞히지 못했을 때): 도루와 같지만 미리 출발해 조금 유리 */
  function hnrRunnerGoes(bs, fs, ps) {
    const r = bases[0];
    const rp = P(r.id);
    const catcher = fielder(fs, 'C');
    const succ = clamp(CAL.stealBase + 0.05 + (rp.bat.steal - 55) * 0.005 + (rp.bat.speed - 55) * 0.004 - (catcher.field.arm - 55) * 0.005 - (ps.p.pitch.hold - 50) * 0.003 - (eff(fs.M, 'holdRunners') - 50) * 0.0012, 0.3, 0.95);
    const line = lineOf(bs, r.id);
    if (rng.chance(succ)) { line.sb += 1; bases[1] = r; bases[0] = null; mid.push({ type: 'SB', runner: r.id, to: 2, hnr: true }); say(`${rp.name} 히트앤런 스타트 — 2루 안착`); return true; }
    line.cs += 1; bases[0] = null; addOut(); mid.push({ type: 'CS', runner: r.id, hnr: true }); say(`${rp.name} 히트앤런 실패 — 2루에서 아웃 (포수 ${catcher.name})`);
    return false;
  }

  // ---------- 타석 도중 이벤트 ----------
  /** 도루 판단(부작용 없음): 실제 성공 확률, 감독(또는 그린라이트 주자)이 읽은 확률, 시도 기준 */
  function stealRead(bs, fs, ps, base) {
    const r = bases[base - 1];
    const rp = P(r.id), catcher = fielder(fs, 'C');
    const trueP = stealSuccessP({ runner: rp, catcher, pitcher: ps.p, toBase: base + 1, hold: eff(fs.M, 'holdRunners') });
    const green = eff(bs.M, 'greenLight') >= 1 && rp.bat.baserun >= 58;
    const est = green
      ? clamp(trueP + hnorm(rp.name, 'gl', ps.p.name, catcher.name) * 0.1 * (1 - clamp((rp.bat.baserun - 30) / 70, 0, 1)), 0, 1)
      : perceive(bs.M, trueP, skill(bs.M, 'fieldRun', 'running'), 'st', rp.name, catcher.name, ps.p.name);
    const lead = leadOf(bs);
    const thr = 0.7 - (eff(bs.M, 'steal') - 50) * 0.0025 - (inning >= 7 && lead >= -1 && lead <= 0 ? 0.02 : 0) + (base === 2 ? 0.03 : 0);
    return { r, rp, catcher, trueP, est, thr, green };
  }
  function stealCheck(bs, fs, ps, forced = null) {
    if (bs.stoleThisPA) return false;
    if (bs.lock && !forced) return false; // 사용자 지시가 있는 타석: 지시한 작전만
    // 더블 스틸(1·2루)
    if (bases[0] && bases[1] && !bases[2] && (forced === 'doubleSteal' || (!forced && rng.chance(clamp((CAL.stealAttempt / 3) * 0.3 * lvl(bs.M, 'steal') * Math.exp((P(bases[1].id).bat.steal - 55) / 22), 0, 0.08))))) {
      const rd = stealRead(bs, fs, ps, 2);
      if (!forced && (rd.est < rd.thr + 0.03 || (inning >= 7 && Math.abs(leadOf(bs)) >= 4))) return false;
      bs.stoleThisPA = true; bs.tac.dsAtt += 1;
      const lead = bases[1], trail = bases[0];
      const ll = lineOf(bs, lead.id), tl = lineOf(bs, trail.id);
      if (rng.chance(rd.trueP)) {
        ll.sb += 1; bs.tac.sb += 1; bs.tac.ds2 += 1;
        bases[2] = lead; bases[1] = null; bases[0] = null;
        if (rng.chance(0.95)) { tl.sb += 1; bases[1] = trail; } else { tl.cs += 1; addOut(); }
        mid.push({ type: 'DS', runners: [lead.id, trail.id] });
        say(`더블 스틸 — ${P(lead.id).name} 3루, ${P(trail.id).name} 2루`);
      } else {
        ll.cs += 1; addOut(); tl.sb += 1;
        bases[2] = null; bases[1] = trail; bases[0] = null;
        mid.push({ type: 'DS', runners: [lead.id, trail.id], cs: lead.id });
        say(`더블 스틸 실패 — ${P(lead.id).name} 3루에서 아웃 (포수 ${rd.catcher.name})`);
      }
      bs.tac.sbAtt += 1;
      return true;
    }
    let base = -1;
    if (bases[0] && !bases[1]) base = 1; else if (bases[1] && !bases[2] && !bases[0]) base = 2;
    if (base < 0) return false;
    if (!forced) {
      const rp0 = P(bases[base - 1].id);
      if (inning >= 7 && Math.abs(leadOf(bs)) >= 4) return false;
      // 도루 기회(주자 도루 능력·전술 강도·상대 견제) → 감독(또는 그린라이트 주자)이 성공 가능성을 읽고 기준을 넘을 때만 시도
      const hold = 1 - (eff(fs.M, 'holdRunners') - 50) * 0.006;
      const attemptP = (CAL.stealAttempt / 3) * 1.7 * lvl(bs.M, 'steal') * Math.exp((rp0.bat.steal - 55) / 22) * (base === 2 ? 0.25 : 1) * (outs === 2 ? 0.8 : 1) * hold;
      if (!rng.chance(clamp(attemptP, 0, 0.25))) return false;
      const rd0 = stealRead(bs, fs, ps, base);
      if (rd0.est < rd0.thr) return false;
    }
    const rd = stealRead(bs, fs, ps, base);
    const { r, rp, catcher } = rd;
    bs.stoleThisPA = true;
    bs.tac.sbAtt += 1;
    const line = lineOf(bs, r.id);
    if (rng.chance(rd.trueP)) {
      line.sb += 1; bs.tac.sb += 1; bases[base] = r; bases[base - 1] = null;
      mid.push({ type: 'SB', runner: r.id, to: base + 1 });
      say(`${rp.name} ${base + 1}루 도루 성공`);
    } else {
      line.cs += 1; bases[base - 1] = null; addOut();
      mid.push({ type: 'CS', runner: r.id });
      say(`${rp.name} ${base + 1}루 도루 실패 (포수 ${catcher.name})`);
    }
    return true;
  }
  function pickoffCheck(bs, ps) {
    const idx = bases[0] && !bases[1] ? 0 : bases[1] && !bases[2] ? 1 : -1;
    if (idx < 0) return false;
    const r = bases[idx];
    const pr = CAL.pickoff * Math.exp((ps.p.pitch.pickoff - 50) / 18) * Math.exp(-(P(r.id).bat.baserun - 50) / 18) * (idx === 1 ? 0.4 : 1) * (0.6 + eff(fieldingSide().M, 'holdRunners') / 125);
    if (!rng.chance(pr)) return false;
    lineOf(bs, r.id).pk += 1; curPitLine(fieldingSide()).pko += 1;
    bases[idx] = null; addOut();
    mid.push({ type: 'PK', runner: r.id });
    say(`${P(r.id).name} 견제사`);
    return true;
  }
  function wildPitchCheck(fs, ps, pitch, isBall) {
    if (!bases[0] && !bases[1] && !bases[2]) return;
    const pc = ps.p.pitch.control - ps.pen;
    const wpP = CAL.wp * (pitch.type !== 'FB' ? 1.6 : 0.6) * Math.exp(-(pc - 55) / 20) * (isBall ? 1.6 : 0.3);
    const catcher = fielder(fs, 'C');
    const pbP = CAL.pb * Math.exp(-(catcher.field.glove * 0.5 + catcher.field.framing * 0.5 - 55) / 15) * (isBall ? 1.5 : 0.4);
    const r = rng.next();
    if (r >= wpP + pbP) return;
    const isWP = r < wpP;
    const { bases: nb, scored } = advanceAll(bases, 1);
    if (isWP) curPitLine(fs).wp += 1; else { const cl = lineOf(fs, catcher.id); if (cl) cl.pb += 1; }
    bases = nb;
    mid.push({ type: isWP ? 'WP' : 'PB', scored: scored.map(x => x.id) });
    say(isWP ? '폭투 — 주자 진루' : `포일(포수 ${catcher.name}) — 주자 진루`);
    for (const s of scored) scoreRun(s, null, { unearned: !isWP }); // 포일 득점은 비자책
  }

  /** 번트 판단(부작용 없음 · 확률 반환): 희생번트는 무사 1(·2)루 접전, 감독이 타자를 약하다고 읽을 때 / 기습번트는 빠른 타자 */
  function buntRead(bs, fs, batter) {
    const out = { sac: 0, hit: 0, why: '' };
    const diff = leadOf(bs);
    const sk = skill(bs.M, 'game');
    const seen = battingValue(batter) + hnorm(bs.M.id, 'bv', batter.name) * 10 * (1 - sk);
    if (outs === 0 && bases[0] && !bases[2] && diff >= -1 && diff <= 0) {
      const lateP = inning >= 7 ? 0.35 : 0.06;
      const weak = seen < 50;
      out.sac = clamp(lateP * lvl(bs.M, 'bunt') * (weak ? 1.6 : 0.6), 0, 0.8);
      out.why = `무사 ${bases[1] ? '1·2루' : '1루'} ${diff === 0 ? '동점' : '1점 차'}${weak ? ', 타자 타격 가치 낮게 판단' : ''}`;
    }
    if (!bases[2] && outs < 2 && Math.abs(diff) <= 3 && batter.bat.speed >= 65 && !batter.isPitcher) {
      const third = fielder(fs, '3B');
      const est = perceive(bs.M, buntHitP(batter, third ? third.field.range : 50, 40), sk, 'bh', batter.name);
      if (est >= 0.4) out.hit = clamp(0.05 * lvl(bs.M, 'bunt') * (eff(bs.M, 'greenLight') ? 1.4 : 1), 0, 0.15);
    }
    return out;
  }
  function buntDefense(fs) {
    const pit = P(fs.pitcher), c = fielder(fs, '1B'), t = fielder(fs, '3B');
    return ((c?.field.glove ?? 50) + (t?.field.glove ?? 50) + (t?.field.range ?? 50) + (pit.field?.glove ?? 45)) / 4;
  }

  // ---------- 타석 ----------
  /** 수비 위치 선택(부작용 없음): 전술 설정 + 상황(자동) + 시프트 판단(타구 방향 성향을 읽는 정확도 = 경기 운영·데이터) */
  function chooseAlign(fs, bs, batter) {
    const lead = leadOf(fs);
    const inf = eff(fs.M, 'infield'), of = eff(fs.M, 'outfield');
    let infield = 'normal', outfield = 'normal', shift = false;
    const late = inning >= 7;
    if (inf === 'in' || inf === 'auto') { if (bases[2] && outs < 2 && (inf === 'in' || (late && lead >= -1 && lead <= 1) || (inning >= 9 && lead <= 0))) infield = 'in'; }
    if (infield === 'normal' && bases[0] && outs < 2 && (inf === 'dp' || inf === 'auto')) infield = 'dp';
    if (of === 'deep' || of === 'shallow') outfield = of;
    else if (of === 'auto') {
      if ((inning >= 8 && lead >= 1 && lead <= 2) || batter.bat.power >= 72) outfield = 'deep';
      else if (bases[1] && batter.bat.power <= 42 && (late || inning >= 6)) outfield = 'shallow';
    }
    if (!bases[0]) {
      const pullTrue = batter.bat.direction === 'pull' ? 1 : batter.bat.direction === 'spray' ? 0 : 0.4;
      const seen = pullTrue + hnorm(fs.M.id, 'pull', batter.name) * 0.35 * (1 - skill(fs.M, 'game', 'data'));
      if (seen >= 0.9 - (eff(fs.M, 'shift') - 50) * 0.006) shift = true;
    }
    return { infield, outfield, shift };
  }
  /** 사용자 지시 적용(공격): 대주자·대타 → 작전 */
  function applyBatOrders(bs, fs, o) {
    for (const pr of o.pr || []) {
      const idx = pr.base - 1, r = bases[idx];
      if (!r || !bs.bench.includes(pr.id)) continue;
      const slot = bs.lineup.findIndex(l => l.id === r.id);
      if (slot < 0) continue; // 사용자 지시: 포지션이 맞지 않으면 다음 수비 때 감독이 수비 위치를 정리(reorganizeDefense)
      substitute(bs, slot, pr.id, 'PR');
      bases[idx] = { id: pr.id, resp: r.resp, earned: r.earned };
      mid.push({ type: 'PR', out: r.id, in: pr.id, base: idx + 1 });
    }
    if (o.ph && bs.bench.includes(o.ph)) substitute(bs, bs.idx, o.ph, 'PH');
    bs.tac.orders += 1;
  }
  /** 사용자 지시 적용(수비): 투수 교체 · 대수비 · 수비 위치 변경 · 수비 위치 */
  function applyFieldOrders(fs, o) {
    if (o.pitcher && availableRelievers(fs).includes(o.pitcher)) bringIn(fs, o.pitcher, '감독 지시');
    for (const d of o.defsub || []) {
      const slot = fs.lineup.findIndex(l => l.pos === d.pos);
      if (slot >= 0 && d.pos !== 'DH' && fs.bench.includes(d.id) && canPlay(P(d.id), d.pos)) substitute(fs, slot, d.id, 'DEF');
    }
    for (const [a, b] of o.swap || []) swapPositions(fs, a, b);
    fs.tac.orders += 1;
  }

  /** 고의4구 판단: 8회 이후 접전, 1루 비고 득점권 주자, 다음 타자가 확실히 약하다고 읽을 때 */
  function ibbRead(fs, bs, batter) {
    if (!(inning >= 8 && !bases[0] && (bases[1] || bases[2]) && outs < 2 && Math.abs(leadOf(bs)) <= 1)) return false;
    const next = P(bs.lineup[(bs.idx + 1) % 9].id);
    const gap = battingValue(batter) - battingValue(next) + hnorm(fs.M.id, 'ibb', batter.name, next.name) * 6 * (1 - skill(fs.M, 'game'));
    return gap > 9 && rng.chance(clamp(0.6 * lvl(fs.M, 'ibb'), 0, 0.95));
  }

  // ---------- 타석 ----------
  function plateAppearance(dp = null) {
    const bs = battingSide(), fs = fieldingSide();
    const pl = curPitLine(fs);
    const app = curApp(fs);
    mid = [];
    bs.stoleThisPA = false;
    bs.lock = null; bs.runOrder = null;
    const batOrder = dp && bs.ctl && dp.o && !dp.o.auto ? dp.o : null;
    const fieldOrder = dp && fs.ctl && dp.o && !dp.o.auto ? dp.o : null;
    if (batOrder) {
      applyBatOrders(bs, fs, batOrder);
      bs.lock = batOrder.play || 'swing';
      bs.runOrder = batOrder.run || null;
    } else {
      maybePinchRun(bs);
      maybePinchHit(bs, fs);
    }
    const batter = P(bs.lineup[bs.idx].id);
    const bl = lineOf(bs, batter.id);
    // 수비 위치: 감독 판단(또는 지시)
    fs.align = chooseAlign(fs, bs, batter);
    if (fieldOrder?.align) fs.align = { ...fs.align, ...fieldOrder.align };
    if (fs.align.shift) fs.tac.shiftPA += 1;
    if (fs.align.infield === 'in') fs.tac.inPA += 1;
    if (fs.align.infield === 'dp') fs.tac.dpPA += 1;
    if (fs.align.outfield === 'deep') fs.tac.deepPA += 1;
    const before = { inn: inning, top, bat: batter.id, pit: fs.pitcher, outs, bases: bases.map(r => (r ? r.id : null)), score: [away.runs, home.runs] };
    let seq = '';
    let hnr = null; // 히트앤런 결과
    const finishPA = (result, extra = {}) => {
      bs.timesFaced[`${fs.pitcher}|${batter.id}`] = (bs.timesFaced[`${fs.pitcher}|${batter.id}`] || 0) + 1;
      if (traceOn) pas.push({ ...before, res: result, seq, mid, align: { ...fs.align }, after: { outs, bases: bases.map(r => (r ? r.id : null)), score: [away.runs, home.runs] }, ...extra });
      bs.idx = (bs.idx + 1) % 9;
    };

    // 고의4구: 감독이 다음 타자가 확실히 약하다고 읽을 때 (고의4구 성향 · 경기 운영 능력)
    const ibbWanted = fieldOrder ? !!fieldOrder.ibb : (!fs.ctl || !dp?.o || dp.o.auto) && ibbRead(fs, bs, batter);
    if (ibbWanted) {
      bl.pa += 1; bl.bb += 1; bl.ibb += 1; pl.bf += 1; pl.bb += 1; fs.tac.ibb += 1;
      say(`${batter.name} 고의4구`);
      const f = forceAdvance(bases, runnerOf(batter.id, fs)); bases = f.bases; scoreAll(f.scored, bl);
      return finishPA('ibb');
    }

    // 번트: 희생번트 · 기습번트
    const br = batOrder ? null : buntRead(bs, fs, batter);
    let play = batOrder ? bs.lock : br && br.sac && rng.chance(br.sac) ? 'bunt' : br && br.hit && rng.chance(br.hit) ? 'buntHit' : null;
    if (play === 'bunt' && !bases.some(Boolean)) play = 'buntHit';
    if (play === 'bunt') {
      bl.pa += 1; pl.bf += 1; pl.pitches += rng.int(1, 3); bs.tac.buntAtt += 1;
      const charge = eff(fs.M, 'buntDefense');
      const pS = sacBuntP(batter, buntDefense(fs), charge);
      const r = rng.next();
      const [b1, b2, b3] = bases;
      const rest = (1 - pS) / 0.26;
      if (r < pS) {
        bl.sh += 1; addOut(); bs.tac.buntOk += 1;
        let n3 = b2;
        if (b3) { if (outs < 3) scoreRun(b3, bl); }
        bases = [null, b1, n3 || null];
        say(`${batter.name} 희생번트 성공`); return finishPA('sh');
      }
      if (r < pS + 0.12 * rest) { bl.ab += 1; addOut(); const lead = b2 || b1; bases = [runnerOf(batter.id, fs), b2 ? b1 : null, null]; if (b3) bases[2] = b3; say(`${batter.name} 번트 실패 — 선행 주자 아웃`); void lead; return finishPA('fc'); }
      if (r < pS + 0.19 * rest) { bl.ab += 1; bl.h += 1; pl.h += 1; bs.hits += 1; const f = forceAdvance(bases, runnerOf(batter.id, fs)); bases = f.bases; scoreAll(f.scored, bl); say(`${batter.name} 번트 안타`); return finishPA('1b'); }
      bl.ab += 1; addOut(); say(`${batter.name} 번트 뜬공 아웃`); return finishPA('po');
    }
    if (play === 'buntHit') {
      bl.pa += 1; pl.bf += 1; pl.pitches += rng.int(1, 2); bs.tac.bhAtt += 1;
      const third = fielder(fs, '3B');
      const pH = buntHitP(batter, third ? third.field.range : 50, fs.align.infield === 'in' ? 70 : 40);
      if (rng.chance(pH)) {
        bl.ab += 1; bl.h += 1; pl.h += 1; bs.hits += 1; bs.tac.bh += 1;
        const f = forceAdvance(bases, runnerOf(batter.id, fs)); bases = f.bases; scoreAll(f.scored, bl);
        say(`${batter.name} 기습번트 안타`); return finishPA('1b');
      }
      bl.ab += 1; addOut();
      if (outs < 3 && bases[0] && !bases[1] && rng.chance(0.7)) bases = [null, bases[0], bases[2]];
      say(`${batter.name} 기습번트 — 1루에서 아웃`); return finishPA('go');
    }

    // 투구 단위 진행
    let count = { balls: 0, strikes: 0 }, weak = false, lastPitch = null, ps = null, be = null, hnrTried = false, hnrOn = false, rnh = false;
    const ap = eff(bs.M, 'approach');
    let forcedSteal = bs.lock === 'steal' || bs.lock === 'doubleSteal' ? bs.lock : null;
    while (true) {
      ps = pitcherState(fs);
      be = batterEff(batter, ps, bs);
      hnrOn = false;
      if (!hnrTried && bases[0] && !bases[1] && outs < 2 && (bs.lock === 'hnr' || bs.lock === 'rnh')) {
        // 지시: 히트앤드런(타자는 무조건 스윙) / 런앤히트(주자 스타트, 타자는 스트라이크만 스윙)
        hnrTried = true; hnrOn = true; rnh = bs.lock === 'rnh'; bs.hnr.att += 1; if (rnh) bs.tac.rnh += 1;
        say(`작전: ${rnh ? '런앤히트' : '히트앤런'} (${P(bases[0].id).name} 스타트)`);
      } else if (!hnrTried && !bs.lock && shouldHitAndRun(bs, batter, count)) {
        hnrTried = true; hnrOn = true;
        // 선구안이 좋은 타자 + 타자 유리 카운트면 런앤히트(볼은 고른다)
        rnh = batter.bat.eye >= 60 && count.balls > count.strikes;
        bs.hnr.att += 1; if (rnh) bs.tac.rnh += 1;
        say(`작전: ${rnh ? '런앤히트' : '히트앤런'} (${P(bases[0].id).name} 스타트)`);
      }
      if (forcedSteal && !hnrOn) { const fsx = forcedSteal; forcedSteal = null; if (stealCheck(bs, fs, ps, fsx) && outs >= 3) { if (traceOn) pas.push({ ...before, res: 'interrupted', seq, mid, after: { outs, bases: bases.map(r => (r ? r.id : null)), score: [away.runs, home.runs] } }); return; } }
      if (!hnrOn && (pickoffCheck(bs, ps) || stealCheck(bs, fs, ps)) && outs >= 3) {
        // 이닝 종료 → 타석 미완료(기록 없음), 같은 타자가 다음 이닝 선두
        if (traceOn) pas.push({ ...before, res: 'interrupted', seq, mid, after: { outs, bases: bases.map(r => (r ? r.id : null)), score: [away.runs, home.runs] } });
        return;
      }
      const pitch = choosePitch(ps.p, count.balls, count.strikes);
      lastPitch = pitch;
      pl.pitches += 1;
      const fbVelo = ps.p.pitch.pitches[0].velo;
      const velo = pitch.velo - ps.pen * 0.12;
      const deception = pitch.type === 'FB' ? (velo - 145) * 1.1 : Math.max(0, fbVelo - velo - 8) * 0.25;
      const pq = pitch.power * 0.55 + ps.p.pitch.stuff * 0.45 - ps.pen + ps.cond + ps.clutch + deception;
      const pc = pitch.control * 0.5 + ps.p.pitch.control * 0.5 - ps.pen * 1.2 + ps.cond + ps.clutch * 0.5;
      const mv = ps.p.pitch.movement - ps.pen;
      const { balls, strikes } = count;
      const zoneP = clamp(CAL.zone + (pc - 55) * 0.0035 + (pitch.type === 'FB' ? 0.04 : -0.04) + (balls === 3 ? 0.1 : balls === 2 ? 0.04 : 0) - (strikes === 2 && balls < 2 ? 0.07 : 0), 0.22, 0.8);
      const inZone = rng.chance(zoneP);
      let ev;
      if (!inZone && rng.chance(CAL.hbp * clamp(1 - (pc - 55) * 0.015, 0.4, 2))) ev = 'hbp';
      else {
        const aggressive = be.style === '파워형' ? 0.03 : be.style === '선구형' ? -0.04 : 0;
        // 타격 접근(전술): 장타 = 타자 유리 카운트에서 적극 스윙 / 출루 = 2스트라이크 전 기다림(선구안이 좋을수록 볼을 더 잘 거름) / 컨택 = 넓게 맞히기
        const apZ = ap === 'power' ? (balls > strikes ? 0.04 : 0.01) : ap === 'obp' ? (strikes < 2 ? -0.06 : 0) : ap === 'contact' ? 0.02 : 0;
        const apO = ap === 'obp' ? -0.035 * clamp(be.eye / 55, 0.5, 1.4) : ap === 'contact' ? 0.015 : ap === 'power' ? 0.01 : 0;
        const swingP = hnrOn && !rnh ? (inZone ? 0.97 : 0.72) : inZone
          ? clamp(CAL.zSwing + aggressive + apZ + (strikes === 2 ? 0.2 : 0) - (balls === 3 ? 0.1 : 0) + (balls === 0 && strikes === 0 ? -0.12 : 0) - (be.eye - 55) * 0.001 + (rnh ? 0.15 : 0), 0.3, 0.97)
          : clamp(CAL.oSwing + aggressive + apO + (strikes === 2 ? 0.12 : 0) - (be.eye - 55) * 0.0045 + (pq - 55) * 0.0015 + (mv - 55) * 0.0015 + (pitch.type === 'FB' ? -0.03 : 0.02), 0.08, 0.6);
        if (rng.chance(swingP)) {
          const contactP = (inZone
            ? clamp(CAL.zContact + (be.contact - 55) * 0.0026 + (be.avoidK - 55) * 0.0024 - (pq - 55) * 0.0032, 0.55, 0.98)
            : clamp(CAL.oContact + (be.contact - 55) * 0.0028 + (be.avoidK - 55) * 0.003 - (pq - 55) * 0.0028 - (mv - 55) * 0.0024, 0.3, 0.9)) + (hnrOn ? 0.04 : 0) // 히트앤런: 짧게 맞히는 스윙
            + (ap === 'power' ? -0.025 : ap === 'contact' ? 0.02 : 0); // 큰 스윙은 헛스윙↑, 짧은 스윙은 컨택↑
          if (!rng.chance(contactP)) ev = 'swinging';
          else if (rng.chance(inZone ? CAL.zFoul : CAL.oFoul)) ev = 'foul';
          else { ev = 'inplay'; weak = !inZone; }
        } else ev = inZone ? 'called' : 'ball';
      }
      seq += { ball: 'B', called: 'C', swinging: 'S', foul: 'F', hbp: 'H', inplay: 'X' }[ev];
      count = nextCount(count, ev);
      if (hnrOn) {
        if (ev === 'foul') { hnr = 'foul'; bs.hnr.foul += 1; say('히트앤런 — 파울, 주자 귀루'); }
        else if (ev === 'inplay') hnr = 'inplay'; // 타구 처리에서 결과 확정
        else if (ev === 'hbp' || count.result === 'bb') { hnr = 'other'; bs.hnr.other += 1; }
        else { // 헛스윙·스트라이크·볼: 주자는 이미 뛰고 있음 → 도루 판정
          const safe = hnrRunnerGoes(bs, fs, ps);
          hnr = count.result && count.result.startsWith('k_') ? (safe ? 'sb' : 'ksCs') : safe ? 'sb' : 'cs';
          bs.hnr[hnr] += 1;
        }
      }
      if (!count.result && (ev === 'ball' || ev === 'called' || ev === 'swinging')) wildPitchCheck(fs, ps, pitch, ev === 'ball');
      if (count.result) break;
    }

    bl.pa += 1; pl.bf += 1;
    const r = count.result;
    if (r === 'k_looking' || r === 'k_swinging') {
      bl.ab += 1; bl.so += 1; pl.so += 1; addOut();
      if (r === 'k_looking') { bl.kl += 1; pl.kl += 1; }
      say(`${batter.name} ${r === 'k_looking' ? '루킹' : '헛스윙'} 삼진 (${PITCH_KO[lastPitch.type] === '기타' ? lastPitch.name : PITCH_KO[lastPitch.type]})`);
      return finishPA(r === 'k_looking' ? 'kl' : 'ks', hnr ? { hnr } : {});
    }
    if (r === 'bb' || r === 'hbp') {
      if (r === 'bb') { bl.bb += 1; pl.bb += 1; } else { bl.hbp += 1; pl.hbp += 1; }
      say(`${batter.name} ${r === 'bb' ? '볼넷' : '몸에 맞는 공'}`);
      const f = forceAdvance(bases, runnerOf(batter.id, fs)); bases = f.bases; scoreAll(f.scored, bl);
      return finishPA(r, hnr ? { hnr } : {});
    }
    const out = ballInPlay(bs, fs, batter, bl, pl, ps, hnr === 'inplay' ? { ...be, power: be.power - 6, ap } : { ...be, ap }, weak, lastPitch, hnr === 'inplay');
    if (hnr === 'inplay') { hnr = out.hnr || 'other'; bs.hnr[hnr] += 1; }
    if (['1b', '2b', '3b', 'hr'].includes(out.res)) app.faced[batter.id] = (app.faced[batter.id] || 0) + 1;
    return finishPA(out.res, { bb: out.bb, ...(hnr ? { hnr } : {}) });
  }

  // ---------- 인플레이 ----------
  function fielderFor(type, angle, dist) {
    if (type === 'gb') return angle < -27 ? '3B' : angle < -9 ? 'SS' : angle < -3 ? (rng.chance(0.5) ? 'SS' : 'P') : angle < 9 ? (rng.chance(0.4) ? 'P' : '2B') : angle < 27 ? '2B' : '1B';
    if (type === 'pu' || (type === 'ld' && dist < 40)) {
      if (type === 'pu' && dist < 25 && Math.abs(angle) < 20) return rng.chance(0.4) ? 'C' : 'P';
      return angle < -22 ? '3B' : angle < 0 ? 'SS' : angle < 22 ? '2B' : '1B';
    }
    return angle < -15 ? 'LF' : angle <= 15 ? 'CF' : 'RF';
  }

  function ballInPlay(bs, fs, batter, bl, pl, ps, be, weak, pitch, hnrPlay = false) {
    const t = ps.p.pitch;
    const pq = pitch.power * 0.55 + t.stuff * 0.45 - ps.pen;
    const styleEv = be.style === '파워형' ? 2 : be.style === '컨택형' ? -1.5 : 0;
    const mvp = ps.p.pitch.movement - ps.pen;
    const apEv = be.ap === 'power' ? 2 : be.ap === 'contact' ? -1.5 : 0;
    const evKmh = clamp(rng.normal(CAL.ev + powerEv(be.power) + (be.contact - 55) * 0.12 - (pq - 55) * 0.14 - (mvp - 55) * 0.08 + styleEv + apEv - (weak ? 9 : 0), CAL.evSd - (be.contact - 55) * 0.05), 50, 190);
    const sinkerish = pitch.type === 'FO' || pitch.name === '싱커' || pitch.name === '투심' ? -3 : 0;
    // 컨택이 좋을수록 발사각이 안정적(라인드라이브↑), 무브먼트가 좋을수록 땅볼↑
    const la = clamp(rng.normal(CAL.la + (be.power - 55) * 0.1 - t.gbTend * 0.22 - (mvp - 55) * 0.08 + sinkerish + (be.style === '파워형' ? 2 : 0) + (be.ap === 'power' ? 2 : be.ap === 'contact' ? -1.5 : 0), CAL.laSd - (be.contact - 55) * 0.15), -40, 80);
    const pullSign = be.bSide === 'R' ? -1 : 1;
    const dirMean = (be.direction === 'pull' ? 14 : be.direction === 'spray' ? -6 : 4) * pullSign;
    const angle = clamp(rng.normal(dirMean, 17), -45, 45);
    const type = la < 10 ? 'gb' : la < 25 ? 'ld' : la < 50 ? 'fb' : 'pu';
    const dist = type === 'gb' ? 0 : carryDistance(evKmh, la, (weather.distMult || 1) * (1 + (stadium.hr - 100) / 100 * 0.065));
    const fence = fenceDistance(stadium, angle);
    const bb = { ev: Math.round(evKmh), la: Math.round(la), dir: Math.round(angle), dist: Math.round(dist), type };
    const pos = fielderFor(type, angle, dist);
    bb.pos = pos;
    const def = defAt(fs, pos);
    const parkHit = 1 + (stadium.runs - 100) / 100 * 0.35;
    let hit = null;
    // v0.6 수비 위치: 전진 수비(땅볼·직선타 안타↑, 3루 주자 홈 저지) · 병살 대비 · 시프트(당겨친 타구↓, 밀어친 타구↑) · 외야 후진/전진
    const al = fs.align || {};
    const pulled = be.bSide === 'R' ? angle < -5 : angle > 5, oppo = be.bSide === 'R' ? angle > 5 : angle < -5;
    const shiftGb = al.shift ? (pulled ? -0.08 : oppo ? 0.1 : 0) : 0, shiftLd = al.shift ? (pulled ? -0.04 : oppo ? 0.05 : 0) : 0;
    const inGb = al.infield === 'in' ? 0.07 : al.infield === 'dp' ? 0.015 : 0, inLd = al.infield === 'in' ? 0.03 : 0;
    const ofWall = al.outfield === 'deep' ? 0.75 : al.outfield === 'shallow' ? 1.3 : 1, ofShort = al.outfield === 'deep' ? 1.35 : al.outfield === 'shallow' ? 0.65 : 1;
    const ofRoutine = al.outfield === 'deep' ? 1.2 : al.outfield === 'shallow' ? 0.85 : 1, ofGap = al.outfield === 'deep' ? 0.85 : al.outfield === 'shallow' ? 1.15 : 1;
    bb.align = al.shift || al.infield !== 'normal' || al.outfield !== 'normal' ? `${al.shift ? 'S' : ''}${al.infield === 'in' ? 'I' : al.infield === 'dp' ? 'D' : ''}${al.outfield === 'deep' ? 'O' : al.outfield === 'shallow' ? 'o' : ''}` : undefined;

    if ((type === 'fb' || type === 'ld') && dist >= fence) hit = 'hr';
    else if (type === 'gb') {
      let p = (CAL.gbHit + (evKmh - CAL.ev) * 0.004 + (be.speed - 55) * 0.0025 + (be.contact - 55) * 0.0009 - (def - 55) * 0.0028) * parkHit + shiftGb + inGb;
      if (evKmh < 95) p = 0.06 + (be.speed - 55) * 0.004 + (al.infield === 'in' ? -0.03 : 0); // 느린 땅볼 → 내야안타는 주력 싸움
      if (rng.chance(clamp(p, 0.02, 0.6))) hit = Math.abs(angle) > 38 && evKmh > 140 && rng.chance(0.35) ? '2b' : '1b';
    } else if (type === 'ld') {
      if (rng.chance(clamp((CAL.ldHit + (evKmh - CAL.ev) * 0.003 + (be.contact - 55) * 0.0012 - (def - 55) * 0.0018) * parkHit + shiftLd + inLd, 0.3, 0.92))) {
        const ratio = dist / fence;
        const gap = Math.abs(angle) > 12 && Math.abs(angle) < 32;
        const d2 = clamp(((ratio > 0.72 ? 0.45 : 0.12) + (gap ? 0.1 : 0) + (be.gap - 55) * 0.004) * ofGap, 0.03, 0.75);
        const d3 = clamp(0.015 + (be.speed - 55) * 0.0012 + (gap && ratio > 0.8 ? 0.03 : 0), 0.002, 0.08);
        const x = rng.next();
        hit = x < d3 ? '3b' : x < d3 + d2 ? '2b' : '1b';
      }
    } else if (type === 'fb') {
      const ratio = dist / fence;
      if (ratio > 0.9) {
        if (rng.chance(clamp((CAL.fbWallHit - (def - 55) * 0.004) * parkHit * ofWall, 0.1, 0.75))) hit = rng.chance(clamp(0.08 + (be.speed - 55) * 0.004 + (pos === 'CF' ? 0.06 : 0), 0.01, 0.3)) ? '3b' : '2b';
      } else if (dist < 65) {
        if (rng.chance(clamp((CAL.fbShallowHit - (def - 55) * 0.004) * ofShort, 0.05, 0.65))) hit = '1b';
      } else if (rng.chance(clamp((CAL.fbRoutineHit - (def - 55) * 0.0015) * ofRoutine, 0.01, 0.18))) hit = rng.chance(0.55) ? '2b' : '1b';
    } else if (rng.chance(CAL.puHit)) hit = '1b';

    if (hit) {
      bl.ab += 1; bl.h += 1; pl.h += 1; bs.hits += 1;
      const batterR = runnerOf(batter.id, fs);
      if (hit === 'hr') {
        bl.hr += 1; pl.hr += 1;
        const n = bases.filter(Boolean).length;
        const scored = [bases[2], bases[1], bases[0]].filter(Boolean);
        bases = [null, null, null]; scoreAll(scored, bl); scoreRun(batterR, bl);
        if (hnrPlay) { say(`${batter.name} 히트앤런 성공 — 홈런`); return { res: 'hr', bb: { ...bb }, hnr: 'hit' }; }
        say(`${batter.name} ${n === 3 ? '만루 ' : n ? `${n + 1}점 ` : '솔로 '}홈런! (비거리 ${Math.round(dist)}m)`);
        return { res: 'hr', bb };
      }
      runnersOnHit(bs, fs, hit, pos, angle, batterR, bl, hnrPlay);
      say(`${batter.name} ${POS_KO_SHORT[pos]} ${hit === '1b' ? '앞 안타' : hit === '2b' ? '방면 2루타' : '방면 3루타'}`);
      return { res: hit, bb, hnr: 'hit' };
    }

    // 실책
    const f = fielder(fs, pos);
    const glove = pos === 'P' ? 50 : f.field.glove, arm = pos === 'P' ? 50 : f.field.arm;
    const errP = CAL.err * (type === 'gb' ? 1.5 : type === 'fb' ? 0.55 : type === 'pu' ? 0.25 : 0.4) * Math.exp(-((type === 'gb' ? glove * 0.6 + arm * 0.4 : glove) - 55) / 18);
    if (rng.chance(errP)) {
      bl.ab += 1; fs.errors += 1; virtOuts += 1;
      const fl = lineOf(fs, f.id); if (fl) fl.e += 1;
      const throwing = type === 'gb' && rng.chance(0.35);
      const { bases: nb, scored } = advanceAll(bases, throwing ? 2 : 1);
      for (const s of scored) scoreRun(s, null);
      bases = nb;
      const br = runnerOf(batter.id, fs, false);
      if (throwing) bases[1] = br; else bases[0] = br;
      say(`${batter.name} ${POS_KO_SHORT[pos]} ${throwing ? '송구' : '포구'} 실책으로 출루`);
      return { res: 'roe', bb, hnr: 'advance' };
    }

    bl.ab += 1;
    const [b1, b2, b3] = bases;
    if (type === 'gb' && hnrPlay && b1 && !b2) {
      // 히트앤런 땅볼: 주자가 미리 출발해 병살·포스아웃 없이 타자만 아웃, 주자 2루 진루(진루타)
      addOut();
      let n3 = b3;
      if (b3 && outs < 3 && rng.chance(clamp(0.5 + (spd(b3) - 55) * 0.008, 0.2, 0.85))) { scoreRun(b3, bl); n3 = null; }
      bases = [null, b1, n3];
      say(`${batter.name} ${POS_KO_SHORT[pos]} 땅볼 아웃 — 히트앤런으로 주자 2루 진루`);
      return { res: 'go', bb, hnr: 'advance' };
    }
    if (type === 'gb') {
      if (b1 && outs < 2) {
        const pivot = (fielder(fs, 'SS').field.dpTurn + fielder(fs, '2B').field.dpTurn) / 2;
        const dpP = clamp(0.46 - (be.speed - 55) * 0.008 + (pivot - 55) * 0.005 + (evKmh - CAL.ev) * 0.003 - (pos === '1B' ? 0.12 : 0) + (al.infield === 'dp' ? 0.06 : al.infield === 'in' ? -0.08 : 0), 0.12, 0.85);
        if (rng.chance(dpP)) {
          bl.gidp += 1; addOut(2);
          bases = [null, null, null];
          if (outs < 3) { if (b3) scoreRun(b3, null); if (b2) bases[2] = b2; } // 병살 타점 없음
          else bases = [null, b2 || null, b3 || null]; // 3아웃: 득점 없음, 남은 주자는 잔루
          say(`${batter.name} ${POS_KO_SHORT[pos]} 땅볼 병살타`);
          return { res: 'gidp', bb };
        }
        addOut();
        if (outs < 3) {
          if (rng.chance(0.65)) {
            let n3 = null;
            if (b3 && b2 && al.infield === 'in' && rng.chance(0.6)) {
              // 만루 전진 수비: 홈에서 포스아웃(득점 없음), 나머지 주자 한 베이스씩
              bases = [runnerOf(batter.id, fs), b1, b2];
              say(`${batter.name} ${POS_KO_SHORT[pos]} 땅볼 — 전진 수비로 홈 포스아웃`);
              return { res: 'fc', bb };
            }
            if (b3) { if (b2 || rng.chance(al.infield === 'in' ? 0.2 : 0.5)) scoreRun(b3, bl); else n3 = b3; }
            if (b2) n3 = b2;
            bases = [runnerOf(batter.id, fs), null, n3];
            say(`${batter.name} ${POS_KO_SHORT[pos]} 땅볼 (선행주자 포스아웃)`);
            return { res: 'fc', bb };
          }
          if (b3) scoreRun(b3, bl);
          bases = [null, b1, b2 || null];
          say(`${batter.name} ${POS_KO_SHORT[pos]} 땅볼 아웃, 주자 진루`);
          return { res: 'go', bb };
        }
        say(`${batter.name} ${POS_KO_SHORT[pos]} 땅볼 아웃`);
        return { res: 'go', bb };
      }
      addOut();
      if (outs < 3) {
        let n3 = b3;
        if (b3 && rng.chance(clamp(0.5 + (spd(b3) - 55) * 0.008 + (Math.abs(angle) < 10 ? -0.1 : 0) - (al.infield === 'in' ? 0.33 : 0), 0.08, 0.85))) { scoreRun(b3, bl); n3 = null; }
        const n2adv = b2 && !n3 && rng.chance(angle > 0 ? 0.75 : 0.4);
        bases = n2adv ? [null, null, b2] : [null, b2, n3];
      }
      say(`${batter.name} ${POS_KO_SHORT[pos]} 땅볼 아웃`);
      return { res: 'go', bb };
    }
    if (OF.includes(pos)) {
      addOut();
      const deep = dist > 80;
      const armOF = fielder(fs, pos).field.arm;
      if (outs < 3 && b3 && type === 'fb' && dist > 60) {
        const tagP = clamp(0.35 + (dist - 60) * 0.012 + (spd(b3) - 55) * 0.008 - (armOF - 55) * 0.005 + (al.outfield === 'deep' ? 0.05 : al.outfield === 'shallow' ? -0.08 : 0), 0.1, 0.97);
        if (rng.chance(tagP)) {
          bl.ab -= 1; bl.sf += 1; bases[2] = null; scoreRun(b3, bl);
          if (b2 && deep && rng.chance(0.35)) { bases[2] = b2; bases[1] = null; }
          say(`${batter.name} ${POS_KO_SHORT[pos]} 희생플라이`);
          return { res: 'sf', bb };
        }
      }
      if (outs < 3 && b2 && !b3 && deep && rng.chance(pos === 'RF' ? 0.45 : 0.25)) { bases[2] = b2; bases[1] = null; }
      say(`${batter.name} ${POS_KO_SHORT[pos]} ${type === 'fb' ? '뜬공' : '직선타'} 아웃`);
      if (hnrPlay) return { res: type === 'fb' ? 'fo' : 'lo', bb, hnr: doubledOff(bs, fs, type === 'ld' ? 0.55 : dist < 70 ? 0.2 : 0.05) };
      return { res: type === 'fb' ? 'fo' : 'lo', bb };
    }
    addOut();
    say(`${batter.name} ${POS_KO_SHORT[pos]} ${type === 'pu' ? '내야 뜬공' : '직선타'} 아웃`);
    if (hnrPlay) return { res: type === 'pu' ? 'po' : 'lo', bb, hnr: doubledOff(bs, fs, type === 'pu' ? 0.3 : 0.7) };
    return { res: type === 'pu' ? 'po' : 'lo', bb };
  }

  /** 히트앤런 중 타구가 잡히면 이미 뛴 1루 주자가 귀루하지 못하고 아웃될 수 있음 */
  function doubledOff(bs, fs, p) {
    const r = bases[0];
    if (!r || outs >= 3) return 'other';
    if (!rng.chance(clamp(p - (runValue(P(r.id)) - 55) * 0.004, 0.02, 0.9))) return 'other';
    lineOf(bs, r.id).oob += 1; bases[0] = null; addOut();
    mid.push({ type: 'OOB', runner: r.id, hnr: true });
    say(`${P(r.id).name} 귀루 실패 — 더블 아웃`);
    return 'doubled';
  }

  /** 안타 시 주자 진루 (추가 진루 시도·주루사 포함). hnr: 히트앤런으로 1루 주자가 미리 출발 */
  function runnersOnHit(bs, fs, hit, pos, angle, batterR, bl, hnr = false) {
    const [b1, b2, b3] = bases;
    const ofArm = OF.includes(pos) ? fielder(fs, pos).field.arm : 55;
    const two = outs === 2 ? 0.18 : 0;
    // 추가 진루 성향(전술·지시) + 주루코치 판단: 위험이 크다고 읽으면 멈춤(판단 정확도 = 수비·주루 지도 + 주루코치)
    const run = bs.runOrder === 'aggressive' ? 85 : bs.runOrder === 'hold' ? 15 : eff(bs.M, 'running');
    const aggr = (run - 50) * 0.0016;
    const al = fs.align || {};
    const ofPos = al.outfield === 'shallow' ? -0.12 : al.outfield === 'deep' ? 0.08 : 0;
    const sk = skill(bs.M, 'fieldRun', 'running');
    const tryAdvance = (runner, baseP) => {
      const p = clamp(baseP + (spd(runner) - 55) * 0.008 - (ofArm - 55) * 0.004 + aggr + (OF.includes(pos) ? ofPos : 0), 0.03, 0.97);
      if (!rng.chance(p)) return 'hold';
      const outRisk = clamp(0.06 + (ofArm - 55) * 0.003 - (spd(runner) - 55) * 0.002 - (p - 0.5) * 0.08 + (aggr > 0 ? aggr * 0.4 : 0), 0.01, 0.3);
      const seen = outRisk + hnorm(bs.M.id, 'run', P(runner.id).name, ofArm) * 0.05 * (1 - sk);
      if (seen > 0.16 + (run - 50) * 0.002) return 'hold';
      return rng.chance(outRisk) ? 'out' : 'safe';
    };
    const thrownOut = r => { lineOf(bs, r.id).oob += 1; addOut(); mid.push({ type: 'OOB', runner: r.id }); say(`${P(r.id).name} 추가 진루 시도 중 아웃`); };
    if (hit === '1b') {
      if (b3) scoreRun(b3, bl);
      let n2 = null, n3 = null;
      if (b2) {
        const a = tryAdvance(b2, (OF.includes(pos) ? CAL.sendHome : 0.35) + two);
        if (a === 'safe') scoreRun(b2, bl); else if (a === 'out') thrownOut(b2); else n3 = b2;
      }
      if (b1) {
        const a = n3 || outs >= 3 ? 'hold' : tryAdvance(b1, 0.24 + two * 0.5 + (pos === 'RF' ? 0.12 : 0) + (hnr ? 0.4 : 0));
        if (a === 'safe') n3 = b1; else if (a === 'out') thrownOut(b1); else n2 = b1;
      }
      bases = [batterR, n2, n3];
    } else if (hit === '2b') {
      bl.d2 += 1;
      if (b3) scoreRun(b3, bl);
      if (b2) scoreRun(b2, bl);
      let n3 = null;
      if (b1) { const a = tryAdvance(b1, 0.38 + two + (Math.abs(angle) > 30 ? 0.1 : 0) + (hnr ? 0.35 : 0)); if (a === 'safe') scoreRun(b1, bl); else if (a === 'out') thrownOut(b1); else n3 = b1; }
      bases = [null, batterR, n3];
    } else {
      bl.d3 += 1;
      for (const rn of [b3, b2, b1]) if (rn) scoreRun(rn, bl);
      bases = [null, null, batterR];
    }
    // 주루사로 이닝 종료되어도 누상에 남은 주자(타자 주자 포함)는 공식 기록상 잔루
  }

  // ---------- 경기 중 작전 지시(사용자) ----------
  /** 결정 지점: 사용자 구단의 매 타석 직전. 지시가 있으면 반환, 없고 멈출 조건이면 상황을 담아 중단(pause) */
  function decisionPoint(atStart) {
    if (!control) return null;
    const bs = battingSide(), fs = fieldingSide();
    const mine = bs.ctl ? 'bat' : fs.ctl ? 'field' : null;
    if (!mine) return null;
    dseq += 1;
    const o = control.orders?.[dseq];
    if (o) return { o, mine, seq: dseq };
    if (dseq > (control.after ?? 0)) {
      const side = mine === 'bat' ? bs : fs;
      const pl = curPitLine(fs);
      const key = bases.some(Boolean) || (inning >= 7 && Math.abs(leadOf(side)) <= 3) || (mine === 'field' && (pl.pitches >= pitchLimit(P(fs.pitcher), curApp(fs).starter) * 0.8 || (atStart && inning >= 6)));
      if (control.mode === 'every' || (control.mode === 'key' && key)) throw { pause: true, seq: dseq, situation: snapshot(mine, atStart) };
    }
    return { o: null, mine, seq: dseq };
  }
  /** 현재 상황 + 감독 AI 판단 근거(부작용 없음) */
  function snapshot(mine, atStart) {
    const bs = battingSide(), fs = fieldingSide();
    const me = mine === 'bat' ? bs : fs;
    const batter = P(bs.lineup[bs.idx].id), pit = P(fs.pitcher);
    const pl = curPitLine(fs), app = curApp(fs);
    const ps = pitcherState(fs);
    const advice = [];
    if (mine === 'bat') {
      for (const base of [1, 2]) {
        if (!bases[base - 1] || bases[base]) continue;
        if (base === 2 && bases[0]) continue;
        const rd = stealRead(bs, fs, ps, base);
        advice.push({ kind: 'steal', base, text: `${rd.rp.name} ${base + 1}루 도루: 감독 판단 성공 확률 ${Math.round(rd.est * 100)}% (시도 기준 ${Math.round(rd.thr * 100)}%) → ${rd.est >= rd.thr ? '기회가 오면 시도' : '시도 안 함'}` });
      }
      const br = buntRead(bs, fs, batter);
      if (br.sac) advice.push({ kind: 'bunt', text: `희생번트 고려 상황(${br.why}) — AI 시도 확률 ${Math.round(br.sac * 100)}%, 성공 예상 ${Math.round(sacBuntP(batter, buntDefense(fs), eff(fs.M, 'buntDefense')) * 100)}%` });
      if (br.hit) advice.push({ kind: 'buntHit', text: `기습번트 가능(주력 ${batter.bat.speed}) — 안타 예상 ${Math.round(buntHitP(batter, fielder(fs, '3B')?.field.range ?? 50, 40) * 100)}%` });
      const lead = leadOf(bs);
      if (bs.bench.length && (inning >= 7 || (inning >= 6 && (bases[1] || bases[2]))) && lead >= -3 && lead <= 1) {
        const d = pinchHitChoice(bs, fs);
        advice.push({ kind: 'ph', text: d ? `대타 추천: ${d.cand.name} (타격 가치 +${d.diff.toFixed(1)}, 기준 ${d.need.toFixed(1)})` : '대타 효과가 기준에 못 미침 — 그대로' });
      }
      if (!advice.length) advice.push({ kind: 'none', text: '특별한 작전 상황 아님 — 강공' });
    } else {
      const d = pitchDecision(fs, atStart);
      advice.push({ kind: 'pitch', text: d ? `투수 교체 추천: ${P(d.pick).name} (${d.why})` : `${pit.name} 계속 (투구 수 ${pl.pitches}, 감독이 보는 한도 ${seenLimit(fs, app)})` });
      const al = chooseAlign(fs, bs, batter);
      advice.push({ kind: 'align', text: `수비 위치: 내야 ${({ normal: '정상', in: '전진', dp: '병살 대비' })[al.infield]}, 외야 ${({ normal: '정상', deep: '후진', shallow: '전진' })[al.outfield]}${al.shift ? ', 시프트' : ''} (${batter.name} 타구 성향 ${({ pull: '당겨치기', spray: '밀어치기', center: '중앙' })[batter.bat.direction] || '중앙'})` });
      if (inning >= 8 && !bases[0] && (bases[1] || bases[2]) && outs < 2 && Math.abs(leadOf(bs)) <= 1) advice.push({ kind: 'ibb', text: `고의4구 검토: 다음 타자 ${P(bs.lineup[(bs.idx + 1) % 9].id).name}` });
    }
    const side = s => ({
      teamId: s.team?.id, runs: s.runs, lineup: s.lineup.map((l, i) => ({ id: l.id, pos: l.pos, order: i + 1, name: P(l.id).name })),
      bench: s.bench.map(id => ({ id, name: P(id).name, bats: P(id).bats, pos: P(id).pos, speed: P(id).bat.speed, positions: Object.keys(P(id).field.positions), value: Math.round(hitValueVs(P(id), pit)) })),
      pitcher: s.pitcher, used: [...s.used]
    });
    return {
      mine, inning, top, outs, atStart, score: [away.runs, home.runs], line: [away.line.slice(), home.line.slice()],
      bases: bases.map(r => (r ? { id: r.id, name: P(r.id).name, speed: P(r.id).bat.speed, steal: P(r.id).bat.steal } : null)),
      batter: { id: batter.id, name: batter.name, bats: batter.bats, value: Math.round(hitValueVs(batter, pit)), speed: batter.bat.speed, direction: batter.bat.direction, order: bs.idx + 1 },
      pitcher: { id: pit.id, name: pit.name, throws: pit.throws, pitches: pl.pitches, limit: seenLimit(fs, app), runs: pl.r, outs: pl.outs, starter: !!app.starter },
      relievers: availableRelievers(fs).map(id => ({ id, name: P(id).name, throws: P(id).throws, fatigue: Math.round(P(id).fatigue || 0), score: Math.round(relieverScore(id)), role: id === fs.closer ? '마무리' : fs.setup.includes(id) ? '필승조' : fs.long.includes(id) ? '롱릴리프' : '' })),
      me: side(me), opp: side(me === bs ? fs : bs), defense: { ...fs.defense }, advice,
      log: log.slice(-12)
    };
  }

  // ---------- 경기 진행 ----------
  let walkoff = false;
  while (true) {
    const bs = battingSide(), fs = fieldingSide();
    if (!top && inning >= 9 && home.runs > away.runs) break;
    bs.line.push(0);
    outs = 0; bases = [null, null, null]; virtOuts = 0;
    // 수비 시작: 교체로 생긴 포지션 문제 정리(규칙상 필수) → 대수비(AI 감독) → 투수 교체
    if (fs.needReorg) { reorganizeDefense(fs); fs.needReorg = false; }
    if (!fs.ctl) { defensiveSubs(fs); maybeChangePitcher(fs, true); }
    let first = true;
    while (outs < 3) {
      if (!top && inning >= 9 && home.runs > away.runs) { walkoff = true; break; }
      const dp = decisionPoint(first);
      if (fs.ctl) {
        if (dp?.o && !dp.o.auto) applyFieldOrders(fs, dp.o);
        else { if (first) { defensiveSubs(fs); maybeChangePitcher(fs, true); } maybeChangePitcher(fs, false); }
      } else maybeChangePitcher(fs, false);
      plateAppearance(dp);
      first = false;
    }
    bs.lob += bases.filter(Boolean).length;
    if (walkoff) { say('끝내기!'); break; }
    if (!top) {
      if (inning >= 9 && home.runs !== away.runs) break;
      if (inning >= maxInnings) break;
      inning += 1;
    }
    top = !top;
  }

  // ---------- 승·패·세이브·홀드 ----------
  let winner = null;
  if (home.runs !== away.runs) {
    const ws = home.runs > away.runs ? home : away, ls = ws === home ? away : home;
    const ev = [...leadEvents].reverse().find(e => e.side === ws.key);
    let wId = ev ? ev.w : ws.apps[0].id;
    if (wId === ws.apps[0].id && ws.pitLines[0].outs < 15) {
      const rel = ws.pitLines.slice(1).sort((a, b) => b.outs - a.outs)[0];
      if (rel) wId = rel.id;
    }
    const lId = ev ? ev.l : ls.apps[0].id;
    ws.pitLines.find(l => l.id === wId).w = 1;
    (ls.pitLines.find(l => l.id === lId) || ls.pitLines[0]).l = 1;
    const lastApp = ws.apps[ws.apps.length - 1], lastLine = ws.pitLines[ws.pitLines.length - 1];
    if (ws.apps.length > 1 && lastApp.id !== wId && !lastApp.blown) {
      const a = lastApp, o = lastLine.outs;
      if ((a.entryLead >= 1 && a.entryLead <= 3 && o >= 3) || (a.entryLead >= 1 && a.entryLead <= a.entryRunners + 2 && o >= 1) || (a.entryLead >= 1 && o >= 9)) lastLine.sv = 1;
    }
    const holds = side => {
      for (let i = 1; i < side.apps.length; i++) {
        const a = side.apps[i], l = side.pitLines[i];
        if (side === ws && i === side.apps.length - 1) continue; // 경기를 끝낸 투수는 홀드 대상 아님
        if (!l.w && !l.l && !l.sv && !a.blown && isSaveSituation(a.entryLead, a.entryRunners) && l.outs >= 1) l.hld = 1;
      }
    };
    holds(ws); holds(ls);
    winner = ws.key;
  }

  const sideOut = s => ({ teamId: s.team.id, runs: s.runs, hits: s.hits, errors: s.errors, lob: s.lob, line: s.line, batters: s.bat, pitchers: s.pitLines, subs: s.subs, dsubs: s.dsubs, hnr: s.hnr, tac: s.tac, mgr: s.M?.id || null, lineup: s.lineup, defense: s.defense });
  return { innings: inning, winner, tie: home.runs === away.runs, weather, home: sideOut(home), away: sideOut(away), log, pas: traceOn ? pas : undefined };
}
