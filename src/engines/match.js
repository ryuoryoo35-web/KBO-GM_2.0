// 경기 시뮬레이션 엔진 v2 — 투구 단위
//  투구: 구종 선택(구사율·카운트) → 구속·위력·제구(피로 반영) → 스트라이크존 → 스윙/컨택/파울
//  인플레이: 타구 속도·발사각·방향 → 타구 유형·비거리 → 펜스(구장)·수비수 능력 → 안타/장타/홈런/아웃/실책
//  주자: 포스·태그업·추가 진루·주루사, 도루·견제사·폭투·포일
//  모든 기록은 이 엔진의 플레이 결과에서만 만들어진다.
import { clamp } from '../core/rng.js';
import { defenseAt, battingValue, PITCH_KO } from './player.js';
import { nextCount, forceAdvance, advanceAll, isSaveSituation } from './rules.js';
import { fenceDistance, NEUTRAL_STADIUM } from '../data/stadiums.js';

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
  return { id, pos, order, ph: 0, pr: 0, pa: 0, ab: 0, r: 0, h: 0, d2: 0, d3: 0, hr: 0, rbi: 0, bb: 0, ibb: 0, so: 0, kl: 0, hbp: 0, sf: 0, sh: 0, sb: 0, cs: 0, pk: 0, oob: 0, gidp: 0, e: 0, pb: 0 };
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
      used: new Set(s.lineup.map(l => l.id)), subs: [],
      hnr: { att: 0, advance: 0, hit: 0, doubled: 0, ksCs: 0, cs: 0, sb: 0, foul: 0, other: 0 }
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
    return { p, pen, cond, clutch, lim };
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
  function maybeChangePitcher(fs, atInningStart) {
    const app = curApp(fs);
    const pl = curPitLine(fs);
    const lim = pitchLimit(P(fs.pitcher), app.starter);
    const lead = leadOf(fs);
    const runners = bases.filter(Boolean).length;
    const late = inning >= 7;
    const close = Math.abs(lead) <= 2;
    // 감독 투수 운용 성향(tactics.hook 0~100): 낮을수록 선발·구원을 길게 믿고, 높을수록 빨리 바꿈. 중요한 경기일수록 빨라짐
    const hook = (fs.tactics.hook ?? 50) - 50 + importance * 15; // + 빠른 교체
    const h = clamp(hook / 50, -1, 1.3);
    const avail = availableRelievers(fs);
    if (!avail.length) return;
    const closerOk = fs.closer && avail.includes(fs.closer);
    const bs = battingSide();
    const nextB = P(bs.lineup[bs.idx].id);
    const nextHand = nextB.bats === 'S' ? (P(fs.pitcher).throws === 'L' ? 'R' : 'L') : nextB.bats;
    // 9회 이후 세이브 상황 → 마무리 (중요 경기는 8회 2사 주자 있을 때도)
    if (fs.pitcher !== fs.closer && closerOk && isSaveSituation(lead, runners)) {
      if ((atInningStart && inning >= 9) || (importance >= 0.5 && inning === 8 && outs === 2 && runners > 0)) return bringIn(fs, fs.closer, '마무리');
    }
    if (atInningStart && inning >= 9 && lead === 0 && closerOk && fs.pitcher !== fs.closer && !app.starter && pl.outs >= 3) return bringIn(fs, fs.closer, '동점 상황');
    let need = false, why = '';
    if (pl.pitches >= lim * (1.05 - hook * 0.004)) { need = true; why = '투구수'; }
    if (app.starter) {
      if (pl.r >= 6 - Math.round(h * 1.5) || (pl.r >= 5 - Math.round(h) && inning <= 5)) { need = true; why = '난조'; }
      // 리드 지키기: 빠른 교체형은 6회부터, 선발 신뢰형은 8회부터 리드 상황에서 불펜 가동
      const protectFrom = h >= 0.3 ? 6 : h <= -0.3 ? 8 : 7;
      if (inning >= protectFrom && lead >= 1 && lead <= 3 && pl.pitches >= lim * (0.85 - hook * 0.002) && atInningStart) { need = true; why = '리드 지키기'; }
    } else {
      // 한 이닝을 마친 구원은 다음 이닝 교체. 선발 신뢰형 감독은 무실점·투구수 여유가 있는 중간 투수에게 한 이닝 더 맡김
      const stretch = h <= -0.3 && fs.pitcher !== fs.closer && pl.r === 0 && pl.outs < 6 && pl.pitches < lim * 0.55;
      if (atInningStart && pl.outs >= 3 && (app.entryInning ?? inning) < inning && !stretch && !(fs.pitcher === fs.closer && importance >= 0.5 && pl.outs < 6)) need = true;
      if (pl.r >= 3 && !atInningStart) { need = true; why = '난조'; }
      // 리드 위기: 이번 등판 실점 + 동점 주자가 누상 또는 타석 → 교체 (빠른 교체형 1실점, 균형 2실점, 신뢰형 3실점부터. 마무리 제외)
      const crisisRuns = h >= 0.3 ? 1 : h <= -0.3 ? 3 : 2;
      if (!atInningStart && fs.pitcher !== fs.closer && pl.r >= crisisRuns && lead >= 1 && lead <= runners + 1) { need = true; why = '리드 위기'; }
    }
    // 위기: 7회 이후 접전 + 득점권 주자 + (지친 투수 또는 이 경기에서 이 타자에게 2안타 이상 허용)
    const faced = app.faced[nextB.id] || 0;
    if (!need && !atInningStart && late && close && (bases[1] || bases[2]) && (pl.pitches >= lim * (0.9 - h * 0.15) || faced >= 2)) { need = true; why = faced >= 2 ? '상대 전적' : '위기'; }
    if (!need) return;
    let pick = null;
    const crisis = late && close && (bases[1] || bases[2]);
    if (late && Math.abs(lead) <= 3) {
      pick = fs.setup.filter(id => avail.includes(id)).sort((a, b) => relieverScore(b, nextHand) - relieverScore(a, nextHand))[0] || null;
      if (!pick && inning >= 9 && closerOk && lead >= 0) pick = fs.closer;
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
    if (pick) bringIn(fs, pick, why);
  }

  // ---------- 선수 교체(대타·대주자) ----------
  /** 교체 선수가 그 자리 수비를 맡을 수 있는지: 지명타자 자리, 해당 포지션 경험, 또는 포수가 아닌 코너 포지션 */
  const canPlay = (p, pos) => pos === 'DH' || !!p.field.positions[pos] || (pos !== 'C' && ['LF', 'RF', '1B'].includes(pos));
  const hitValueVs = (p, pit) => battingValue(p) + ((pit.throws === 'L' ? p.bat.vsL : p.bat.vsR) - 52) * 0.35 + ((p.condition ?? 100) - 100) * 0.15 - Math.max(0, (p.fatigue || 0) - 40) * 0.08;
  const runValue = p => p.bat.speed * 0.6 + p.bat.baserun * 0.4;
  function substitute(side, slot, newId, type) {
    const old = side.lineup[slot];
    const pos = old.pos;
    side.lineup[slot] = { id: newId, pos };
    if (pos !== 'DH') side.defense[pos] = newId;
    side.bench = side.bench.filter(id => id !== newId);
    side.used.add(newId);
    const line = newBatLine(newId, pos, slot + 1);
    line[type === 'PH' ? 'ph' : 'pr'] = 1;
    let at = -1;
    side.bat.forEach((l, i) => { if (l.order === slot + 1) at = i; });
    side.bat.splice(at + 1, 0, line);
    side.subs.push({ inn: inning, top, type, out: old.id, in: newId, pos, order: slot + 1 });
    say(`${type === 'PH' ? '대타' : '대주자'}: ${P(newId).name} (${P(old.id).name} 대신, ${pos === 'DH' ? '지명타자' : POS_KO_SHORT[pos]} 자리)`);
  }
  /** 대타: 7회 이후(득점권이면 6회) 지고 있거나 접전일 때, 상대 투수 손을 감안해 확실히 나은 타자가 벤치에 있으면 */
  function maybePinchHit(bs, fs) {
    if (!bs.bench.length) return;
    const lead = leadOf(bs);
    const risp = !!(bases[1] || bases[2]);
    if (!(inning >= 7 || (inning >= 6 && risp)) || lead < -3 || lead > 1) return;
    const slot = bs.idx, cur = P(bs.lineup[slot].id), pit = P(fs.pitcher), pos = bs.lineup[slot].pos;
    const cand = bs.bench.map(P).filter(p => !p.isPitcher && canPlay(p, pos)).sort((a, b) => hitValueVs(b, pit) - hitValueVs(a, pit))[0];
    if (!cand) return;
    const need = (risp ? 3 : 5) - (inning >= 9 ? 1 : 0) - (bs.tactics.style === 'aggressive' ? 1 : 0);
    if (hitValueVs(cand, pit) - hitValueVs(cur, pit) >= need) substitute(bs, slot, cand.id, 'PH');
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
      if (!cand || runValue(cand) - rv < 18) continue;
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
    const tac = (bs.tactics.steal ?? 50) / 50;
    const p = 0.07 * tac * Math.exp((b.contact + b.avoidK - 120) / 25) * Math.exp((rv - 55) / 30);
    return rng.chance(clamp(p, 0, 0.35));
  }
  /** 히트앤런 주자 스타트 결과(타자가 공을 맞히지 못했을 때): 도루와 같지만 미리 출발해 조금 유리 */
  function hnrRunnerGoes(bs, fs, ps) {
    const r = bases[0];
    const rp = P(r.id);
    const catcher = fielder(fs, 'C');
    const succ = clamp(CAL.stealBase + 0.05 + (rp.bat.steal - 55) * 0.005 + (rp.bat.speed - 55) * 0.004 - (catcher.field.arm - 55) * 0.005 - (ps.p.pitch.hold - 50) * 0.003, 0.3, 0.95);
    const line = lineOf(bs, r.id);
    if (rng.chance(succ)) { line.sb += 1; bases[1] = r; bases[0] = null; mid.push({ type: 'SB', runner: r.id, to: 2, hnr: true }); say(`${rp.name} 히트앤런 스타트 — 2루 안착`); return true; }
    line.cs += 1; bases[0] = null; addOut(); mid.push({ type: 'CS', runner: r.id, hnr: true }); say(`${rp.name} 히트앤런 실패 — 2루에서 아웃 (포수 ${catcher.name})`);
    return false;
  }

  // ---------- 타석 도중 이벤트 ----------
  function stealCheck(bs, fs, ps) {
    if (bs.stoleThisPA) return false;
    let base = -1;
    if (bases[0] && !bases[1]) base = 1; else if (bases[1] && !bases[2] && !bases[0]) base = 2;
    if (base < 0) return false;
    const r = bases[base - 1];
    const rp = P(r.id);
    if (inning >= 7 && Math.abs(leadOf(bs)) >= 4) return false;
    const tac = (bs.tactics.steal ?? 50) / 50;
    const attemptP = (CAL.stealAttempt / 3) * tac * Math.exp((rp.bat.steal - 55) / 22) * (base === 2 ? 0.25 : 1) * (outs === 2 ? 0.8 : 1);
    if (!rng.chance(clamp(attemptP, 0, 0.2))) return false;
    bs.stoleThisPA = true;
    const catcher = fielder(fs, 'C');
    const succ = clamp(CAL.stealBase + (rp.bat.steal - 55) * 0.007 + (rp.bat.speed - 55) * 0.003 - (catcher.field.arm - 55) * 0.005 - (ps.p.pitch.hold - 50) * 0.003 - (base === 2 ? 0.04 : 0), 0.3, 0.95);
    const line = lineOf(bs, r.id);
    if (rng.chance(succ)) {
      line.sb += 1; bases[base] = r; bases[base - 1] = null;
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
    const pr = CAL.pickoff * Math.exp((ps.p.pitch.pickoff - 50) / 18) * Math.exp(-(P(r.id).bat.baserun - 50) / 18) * (idx === 1 ? 0.4 : 1);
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

  function shouldBunt(bs, batter) {
    if (outs !== 0 || !bases[0] || bases[2]) return false;
    const diff = leadOf(bs);
    const tac = (bs.tactics.bunt ?? 50) / 50;
    if (diff < -1 || diff > 0) return false;
    const weak = battingValue(batter) < 50;
    const lateP = inning >= 7 ? 0.35 : 0.06;
    return rng.chance(clamp(lateP * tac * (weak ? 1.6 : 0.6), 0, 0.8));
  }

  // ---------- 타석 ----------
  function plateAppearance() {
    const bs = battingSide(), fs = fieldingSide();
    const pl = curPitLine(fs);
    const app = curApp(fs);
    mid = [];
    bs.stoleThisPA = false;
    maybePinchRun(bs);
    maybePinchHit(bs, fs);
    const batter = P(bs.lineup[bs.idx].id);
    const bl = lineOf(bs, batter.id);
    const before = { inn: inning, top, bat: batter.id, pit: fs.pitcher, outs, bases: bases.map(r => (r ? r.id : null)), score: [away.runs, home.runs] };
    let seq = '';
    let hnr = null; // 히트앤런 결과
    const finishPA = (result, extra = {}) => {
      bs.timesFaced[`${fs.pitcher}|${batter.id}`] = (bs.timesFaced[`${fs.pitcher}|${batter.id}`] || 0) + 1;
      if (traceOn) pas.push({ ...before, res: result, seq, mid, after: { outs, bases: bases.map(r => (r ? r.id : null)), score: [away.runs, home.runs] }, ...extra });
      bs.idx = (bs.idx + 1) % 9;
    };

    // 고의4구
    if (inning >= 8 && !bases[0] && (bases[1] || bases[2]) && outs < 2 && Math.abs(leadOf(bs)) <= 1) {
      const next = P(bs.lineup[(bs.idx + 1) % 9].id);
      if (battingValue(batter) - battingValue(next) > 9 && rng.chance(0.6)) {
        bl.pa += 1; bl.bb += 1; bl.ibb += 1; pl.bf += 1; pl.bb += 1;
        say(`${batter.name} 고의4구`);
        const f = forceAdvance(bases, runnerOf(batter.id, fs)); bases = f.bases; scoreAll(f.scored, bl);
        return finishPA('ibb');
      }
    }

    // 희생번트
    if (shouldBunt(bs, batter)) {
      bl.pa += 1; pl.bf += 1; pl.pitches += rng.int(1, 3);
      const r = rng.next();
      const [b1, b2] = bases;
      if (r < 0.74) { bl.sh += 1; addOut(); bases = [null, b1, b2]; say(`${batter.name} 희생번트 성공`); return finishPA('sh'); }
      if (r < 0.86) { bl.ab += 1; addOut(); bases = [runnerOf(batter.id, fs), b2 ? b1 : null, null]; say(`${batter.name} 번트 실패 — 선행 주자 아웃`); return finishPA('fc'); }
      if (r < 0.93) { bl.ab += 1; bl.h += 1; pl.h += 1; bs.hits += 1; const f = forceAdvance(bases, runnerOf(batter.id, fs)); bases = f.bases; say(`${batter.name} 번트 안타`); return finishPA('1b'); }
      bl.ab += 1; addOut(); say(`${batter.name} 번트 뜬공 아웃`); return finishPA('po');
    }

    // 투구 단위 진행
    let count = { balls: 0, strikes: 0 }, weak = false, lastPitch = null, ps = null, be = null, hnrTried = false, hnrOn = false;
    while (true) {
      ps = pitcherState(fs);
      be = batterEff(batter, ps, bs);
      hnrOn = false;
      if (!hnrTried && shouldHitAndRun(bs, batter, count)) { hnrTried = true; hnrOn = true; bs.hnr.att += 1; say(`작전: 히트앤런 (${P(bases[0].id).name} 스타트)`); }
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
        const swingP = hnrOn ? (inZone ? 0.97 : 0.72) : inZone
          ? clamp(CAL.zSwing + aggressive + (strikes === 2 ? 0.2 : 0) - (balls === 3 ? 0.1 : 0) + (balls === 0 && strikes === 0 ? -0.12 : 0) - (be.eye - 55) * 0.001, 0.3, 0.97)
          : clamp(CAL.oSwing + aggressive + (strikes === 2 ? 0.12 : 0) - (be.eye - 55) * 0.0045 + (pq - 55) * 0.0015 + (mv - 55) * 0.0015 + (pitch.type === 'FB' ? -0.03 : 0.02), 0.08, 0.6);
        if (rng.chance(swingP)) {
          const contactP = (inZone
            ? clamp(CAL.zContact + (be.contact - 55) * 0.0026 + (be.avoidK - 55) * 0.0024 - (pq - 55) * 0.0032, 0.55, 0.98)
            : clamp(CAL.oContact + (be.contact - 55) * 0.0028 + (be.avoidK - 55) * 0.003 - (pq - 55) * 0.0028 - (mv - 55) * 0.0024, 0.3, 0.9)) + (hnrOn ? 0.04 : 0); // 히트앤런: 짧게 맞히는 스윙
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
    const out = ballInPlay(bs, fs, batter, bl, pl, ps, hnr === 'inplay' ? { ...be, power: be.power - 6 } : be, weak, lastPitch, hnr === 'inplay');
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
    const evKmh = clamp(rng.normal(CAL.ev + powerEv(be.power) + (be.contact - 55) * 0.12 - (pq - 55) * 0.14 - (mvp - 55) * 0.08 + styleEv - (weak ? 9 : 0), CAL.evSd - (be.contact - 55) * 0.05), 50, 190);
    const sinkerish = pitch.type === 'FO' || pitch.name === '싱커' || pitch.name === '투심' ? -3 : 0;
    // 컨택이 좋을수록 발사각이 안정적(라인드라이브↑), 무브먼트가 좋을수록 땅볼↑
    const la = clamp(rng.normal(CAL.la + (be.power - 55) * 0.1 - t.gbTend * 0.22 - (mvp - 55) * 0.08 + sinkerish + (be.style === '파워형' ? 2 : 0), CAL.laSd - (be.contact - 55) * 0.15), -40, 80);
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

    if ((type === 'fb' || type === 'ld') && dist >= fence) hit = 'hr';
    else if (type === 'gb') {
      let p = (CAL.gbHit + (evKmh - CAL.ev) * 0.004 + (be.speed - 55) * 0.0025 + (be.contact - 55) * 0.0009 - (def - 55) * 0.0028) * parkHit;
      if (evKmh < 95) p = 0.06 + (be.speed - 55) * 0.004; // 느린 땅볼 → 내야안타는 주력 싸움
      if (rng.chance(clamp(p, 0.02, 0.6))) hit = Math.abs(angle) > 38 && evKmh > 140 && rng.chance(0.35) ? '2b' : '1b';
    } else if (type === 'ld') {
      if (rng.chance(clamp((CAL.ldHit + (evKmh - CAL.ev) * 0.003 + (be.contact - 55) * 0.0012 - (def - 55) * 0.0018) * parkHit, 0.3, 0.92))) {
        const ratio = dist / fence;
        const gap = Math.abs(angle) > 12 && Math.abs(angle) < 32;
        const d2 = clamp((ratio > 0.72 ? 0.45 : 0.12) + (gap ? 0.1 : 0) + (be.gap - 55) * 0.004, 0.03, 0.75);
        const d3 = clamp(0.015 + (be.speed - 55) * 0.0012 + (gap && ratio > 0.8 ? 0.03 : 0), 0.002, 0.08);
        const x = rng.next();
        hit = x < d3 ? '3b' : x < d3 + d2 ? '2b' : '1b';
      }
    } else if (type === 'fb') {
      const ratio = dist / fence;
      if (ratio > 0.9) {
        if (rng.chance(clamp((CAL.fbWallHit - (def - 55) * 0.004) * parkHit, 0.1, 0.7))) hit = rng.chance(clamp(0.08 + (be.speed - 55) * 0.004 + (pos === 'CF' ? 0.06 : 0), 0.01, 0.3)) ? '3b' : '2b';
      } else if (dist < 65) {
        if (rng.chance(clamp(CAL.fbShallowHit - (def - 55) * 0.004, 0.08, 0.6))) hit = '1b';
      } else if (rng.chance(clamp(CAL.fbRoutineHit - (def - 55) * 0.0015, 0.01, 0.15))) hit = rng.chance(0.55) ? '2b' : '1b';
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
        const dpP = clamp(0.46 - (be.speed - 55) * 0.008 + (pivot - 55) * 0.005 + (evKmh - CAL.ev) * 0.003 - (pos === '1B' ? 0.12 : 0), 0.12, 0.8);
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
            if (b3) { if (b2 || rng.chance(0.5)) scoreRun(b3, bl); else n3 = b3; }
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
        if (b3 && rng.chance(clamp(0.5 + (spd(b3) - 55) * 0.008 + (Math.abs(angle) < 10 ? -0.1 : 0), 0.2, 0.85))) { scoreRun(b3, bl); n3 = null; }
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
        const tagP = clamp(0.35 + (dist - 60) * 0.012 + (spd(b3) - 55) * 0.008 - (armOF - 55) * 0.005, 0.1, 0.97);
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
    const aggr = (bs.tactics.style === 'aggressive' ? 0.08 : bs.tactics.style === 'conservative' ? -0.08 : 0);
    const tryAdvance = (runner, baseP) => {
      const p = clamp(baseP + (spd(runner) - 55) * 0.008 - (ofArm - 55) * 0.004 + aggr, 0.03, 0.97);
      if (!rng.chance(p)) return 'hold';
      const outRisk = clamp(0.06 + (ofArm - 55) * 0.003 - (spd(runner) - 55) * 0.002 - (p - 0.5) * 0.08, 0.01, 0.25);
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

  // ---------- 경기 진행 ----------
  let walkoff = false;
  while (true) {
    const bs = battingSide(), fs = fieldingSide();
    if (!top && inning >= 9 && home.runs > away.runs) break;
    bs.line.push(0);
    outs = 0; bases = [null, null, null]; virtOuts = 0;
    maybeChangePitcher(fs, true);
    while (outs < 3) {
      if (!top && inning >= 9 && home.runs > away.runs) { walkoff = true; break; }
      maybeChangePitcher(fs, false);
      plateAppearance();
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

  const sideOut = s => ({ teamId: s.team.id, runs: s.runs, hits: s.hits, errors: s.errors, lob: s.lob, line: s.line, batters: s.bat, pitchers: s.pitLines, subs: s.subs, hnr: s.hnr, lineup: s.lineup, defense: s.defense });
  return { innings: inning, winner, tie: home.runs === away.runs, weather, home: sideOut(home), away: sideOut(away), log, pas: traceOn ? pas : undefined };
}
