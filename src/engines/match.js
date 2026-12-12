// 경기 시뮬레이션 엔진 — 투구 단위(볼/스트라이크/헛스윙/파울/인플레이) → 타석 단위로 누적
// 모든 기록(박스스코어)은 타석·플레이 결과에서만 만들어지며, 시즌 기록은 박스스코어의 합으로 계산된다.
import { clamp } from '../core/rng.js';
import { defenseAt, battingValue } from './player.js';

/**
 * 보정 상수. scripts/calibrate.js 로 여러 시즌을 돌려 KBO 평균에 맞춘 값.
 * 목표(최근 KBO 정규시즌 평균 수준): 팀당 경기 득점 ≈ 4.8~5.2, 타율 ≈ .265~.280,
 * 삼진율 ≈ 18~20%, 볼넷율 ≈ 9~10%, 팀당 경기 홈런 ≈ 0.8~1.1
 */
export const CAL = {
  zone: 0.47, zSwing: 0.66, oSwing: 0.29, zContact: 0.865, oContact: 0.645,
  zFoul: 0.47, oFoul: 0.53, hbp: 0.0045,
  gb: 0.44, ld: 0.215, pu: 0.10,
  gbHit: 0.26, ldHit: 0.70, fbHit: 0.14, puHit: 0.015, fbHr: 0.105, hrPow: 0.042,
  err: 0.03,
  stealAttempt: 0.1, stealBase: 0.71
};

const IF_POS = ['1B', '2B', '3B', 'SS'];
const OF_POS = ['LF', 'CF', 'RF'];

export function makeWeather(rng, stadium, month = 6) {
  if (stadium && stadium.dome) return { desc: '돔', temp: 22, wind: 'none', windSpeed: 0, hrMult: 1 };
  const baseTemp = { 3: 11, 4: 16, 5: 21, 6: 25, 7: 28, 8: 29, 9: 24, 10: 17, 11: 10 }[month] ?? 22;
  const temp = Math.round(baseTemp + rng.normal(0, 3));
  const windSpeed = Math.max(0, Math.round(rng.normal(3, 2)));
  const wind = windSpeed < 2 ? 'none' : rng.pick(['out', 'in', 'cross', 'cross']);
  const sky = rng.weighted([['맑음', 5], ['구름', 3], ['흐림', 2]]);
  const windMult = wind === 'out' ? 1 + windSpeed * 0.025 : wind === 'in' ? 1 - windSpeed * 0.025 : 1;
  const hrMult = clamp((1 + (temp - 22) * 0.006) * windMult, 0.75, 1.3);
  return { desc: sky, temp, wind, windSpeed, hrMult };
}

const WIND_KO = { none: '무풍', out: '외야 방향', in: '홈 방향', cross: '측풍' };
export const weatherText = w => (w.desc === '돔' ? '돔구장' : `${w.desc} ${w.temp}℃ · ${WIND_KO[w.wind]}${w.windSpeed ? ` ${w.windSpeed}m/s` : ''}`);

function newBatLine(id, pos, order) {
  return { id, pos, order, pa: 0, ab: 0, r: 0, h: 0, d2: 0, d3: 0, hr: 0, rbi: 0, bb: 0, ibb: 0, so: 0, hbp: 0, sf: 0, sh: 0, sb: 0, cs: 0, gidp: 0, e: 0 };
}
function newPitLine(id, gs) {
  return { id, gs: gs ? 1 : 0, outs: 0, bf: 0, h: 0, r: 0, er: 0, bb: 0, so: 0, hr: 0, hbp: 0, pitches: 0, w: 0, l: 0, sv: 0, hld: 0 };
}

/** 투수 한계 투구수 (체력 기반) */
export function pitchLimit(p, isStarter) {
  const st = p.pitch.stamina;
  return isStarter ? Math.round(38 + st * 0.8) : Math.round(14 + st * 0.55);
}

/**
 * @param {object} cfg
 *  - home/away: { team, lineup:[{id,pos}], sp, bullpen:[ids], closer, setup:[ids], tactics }
 *  - players: { [id]: player }
 *  - rng, stadium, weather
 *  - maxInnings (정규시즌 11, 포스트시즌 15), log(true면 중계 문자 기록)
 */
export function simulateGame(cfg) {
  const { players, rng } = cfg;
  const stadium = cfg.stadium || { runs: 100, hr: 100 };
  const weather = cfg.weather || { hrMult: 1 };
  const maxInnings = cfg.maxInnings ?? 11;
  const logOn = cfg.log !== false;
  const P = id => players[id];

  const mkSide = (s, key) => {
    const bat = s.lineup.map((l, i) => newBatLine(l.id, l.pos, i + 1));
    const defense = {};
    for (const l of s.lineup) if (l.pos !== 'DH') defense[l.pos] = l.id;
    return {
      key, team: s.team, tactics: s.tactics || {}, lineup: s.lineup.map(l => ({ ...l })), idx: 0,
      bat, defense, pitcher: s.sp, pitLines: [newPitLine(s.sp, true)], apps: [{ id: s.sp, entryLead: 0, entryRunners: 0, blown: false, starter: true }],
      bullpen: (s.bullpen || []).filter(id => id !== s.sp && P(id) && !P(id).injury), closer: s.closer, setup: s.setup || [],
      pitches: 0, runs: 0, hits: 0, errors: 0, line: [], lob: 0
    };
  };
  const away = mkSide(cfg.away, 'away');
  const home = mkSide(cfg.home, 'home');
  const log = [];
  let inning = 1, top = true, outs = 0, bases = [null, null, null], virtOuts = 0;
  const leadEvents = []; // { side, pitcherW, pitcherL }

  const battingSide = () => (top ? away : home);
  const fieldingSide = () => (top ? home : away);
  const say = txt => { if (logOn) log.push({ inning, top, text: txt, outs, bases: (bases[0] ? 1 : 0) | (bases[1] ? 2 : 0) | (bases[2] ? 4 : 0), score: [away.runs, home.runs] }); };
  const curPitLine = s => s.pitLines[s.pitLines.length - 1];
  const curApp = s => s.apps[s.apps.length - 1];
  const leadOf = s => s.runs - (s === home ? away : home).runs;

  // ---------- 능력치 계산 ----------
  function platoon(b, pit) {
    const bSide = b.bats === 'S' ? (pit.throws === 'L' ? 'R' : 'L') : b.bats;
    const same = bSide === pit.throws;
    // 같은 손: 투수 유리. split(타자) 은 반대손 투수 상대 강점, split(투수) 은 같은손 타자 상대 강점
    return same ? -3 - Math.max(0, b.bat.split) * 0.3 + 0 - pit.pitch.split * 0.3 : 2 + Math.max(0, b.bat.split) * 0.5 + pit.pitch.split * 0.2;
  }
  function pitcherEff(fs) {
    const p = P(fs.pitcher);
    const app = curApp(fs);
    const lim = pitchLimit(p, app.starter);
    const pl = curPitLine(fs);
    const tired = Math.max(0, pl.pitches - lim) * 0.55 + (p.fatigue || 0) * 0.15;
    const cond = ((p.condition ?? 100) - 100) * 0.1;
    return { p, stuff: p.pitch.stuff - tired + cond, movement: p.pitch.movement - tired + cond, control: p.pitch.control - tired * 1.2 + cond, velo: p.pitch.velocity - tired * 0.12 };
  }
  function batterEff(b, pe) {
    const pl = platoon(b, pe.p);
    const cond = ((b.condition ?? 100) - 100) * 0.1;
    return { contact: b.bat.contact + pl + cond, power: b.bat.power + pl * 0.8 + cond, eye: b.bat.eye + pl * 0.6 + cond, avoidK: b.bat.avoidK + pl + cond, gap: b.bat.gap + pl * 0.6, speed: b.bat.speed };
  }
  const fielder = (fs, pos) => (pos === 'P' ? P(fs.pitcher) : P(fs.defense[pos]));
  const defAt = (fs, pos) => (pos === 'P' ? 45 : defenseAt(fielder(fs, pos), pos));

  // ---------- 득점·주자 ----------
  function scoreRun(runner, rbiTo) {
    const bs = battingSide(), fs = fieldingSide();
    const before = leadOf(bs);
    bs.runs += 1;
    bs.line[bs.line.length - 1] += 1;
    bs.bat.find(l => l.id === runner.id).r += 1;
    const rp = fs.pitLines.find(l => l.id === runner.resp) || curPitLine(fs);
    rp.r += 1;
    if (runner.earned && virtOuts < 3) rp.er += 1;
    if (rbiTo) rbiTo.rbi += 1;
    const after = leadOf(bs);
    if (before <= 0 && after > 0) leadEvents.push({ side: bs.key, w: bs.pitcher, l: runner.resp });
    if (before > 0 && after <= 0) { const a = curApp(fs); if (a) a.blown = true; }
    if (after === 0 && before < 0) { const a = curApp(fs); if (a) a.blown = true; }
  }
  const runnerOf = (id, fs, earned = true) => ({ id, resp: fs.pitcher, earned });
  const spd = r => (r ? P(r.id).bat.speed : 55);

  function forceAdvance(newRunner, rbiTo) {
    const [b1, b2, b3] = bases;
    if (!b1) bases = [newRunner, b2, b3];
    else if (!b2) bases = [newRunner, b1, b3];
    else if (!b3) bases = [newRunner, b1, b2];
    else { scoreRun(b3, rbiTo); bases = [newRunner, b1, b2]; }
  }

  function endHalfIfNeeded() { return outs >= 3; }

  // ---------- 투수 교체 ----------
  function availableRelievers(fs) {
    return fs.bullpen.filter(id => !fs.pitLines.some(l => l.id === id) && (P(id).fatigue || 0) < 55 && !P(id).injury);
  }
  function bringIn(fs, id, why) {
    const runners = bases.filter(Boolean).length;
    fs.pitcher = id;
    fs.pitLines.push(newPitLine(id, false));
    fs.apps.push({ id, entryLead: leadOf(fs), entryRunners: runners, blown: false, starter: false, entryInning: inning });
    say(`투수 교체: ${P(id).name}${why ? ` (${why})` : ''}`);
  }
  function maybeChangePitcher(fs, atInningStart) {
    const p = P(fs.pitcher);
    const app = curApp(fs);
    const pl = curPitLine(fs);
    const lim = pitchLimit(p, app.starter);
    const lead = leadOf(fs);
    const late = inning >= 8;
    const saveSit = lead >= 1 && lead <= 3;
    const hook = (fs.tactics.hook ?? 50) - 50; // + 빠른 교체
    const avail = availableRelievers(fs);
    if (!avail.length) return;
    const closerOk = fs.closer && avail.includes(fs.closer);
    // 9회 이후 세이브 상황 → 마무리
    if (atInningStart && inning >= 9 && saveSit && closerOk && fs.pitcher !== fs.closer) return bringIn(fs, fs.closer, '마무리');
    if (atInningStart && inning >= 9 && lead === 0 && closerOk && fs.pitcher !== fs.closer && !app.starter && pl.outs >= 3) return bringIn(fs, fs.closer, '동점 상황');
    let need = false;
    if (pl.pitches >= lim * (1.05 - hook * 0.004)) need = true;
    if (app.starter) {
      const runsAllowed = pl.r;
      if (runsAllowed >= 6 || (runsAllowed >= 5 && inning <= 5)) need = true;
      if (late && saveSit && pl.pitches >= lim * 0.85 && atInningStart) need = true;
    } else {
      if (atInningStart && pl.outs >= 3 && (app.entryInning ?? inning) < inning) need = true;
      if (pl.r >= 3 && !atInningStart) need = true;
    }
    if (!need) return;
    // 8회 세이브 상황 → 셋업
    let pick = null;
    if (late && Math.abs(lead) <= 3) {
      const setupAvail = fs.setup.filter(id => avail.includes(id));
      pick = setupAvail[0] || null;
      if (!pick && inning >= 9 && closerOk && lead >= 0) pick = fs.closer;
    }
    if (!pick) {
      // 접전이면 좋은 투수, 크게 벌어지면 추격조(약한 투수)부터
      const pool = avail.filter(id => id !== fs.closer && !fs.setup.includes(id));
      const list = pool.length ? pool : avail.filter(id => id !== fs.closer).length ? avail.filter(id => id !== fs.closer) : avail;
      const sorted = list.slice().sort((a, b) => relieverScore(b) - relieverScore(a));
      pick = Math.abs(lead) <= 2 ? sorted[0] : sorted[sorted.length - 1];
    }
    if (pick) bringIn(fs, pick, '');
  }
  const relieverScore = id => { const t = P(id).pitch; return t.stuff * 0.35 + t.movement * 0.25 + t.control * 0.25 + (t.velocity - 145) * 1.2; };

  // ---------- 작전 ----------
  function tryStealing(bs, fs) {
    const tac = (bs.tactics.steal ?? 50) / 50;
    let base = -1;
    if (bases[0] && !bases[1]) base = 1; else if (bases[1] && !bases[2] && !bases[0]) base = 2;
    if (base < 0 || outs >= 3) return false;
    const r = bases[base - 1];
    const rp = P(r.id);
    const diff = leadOf(bs);
    if (inning >= 7 && Math.abs(diff) >= 4) return false;
    const attemptP = CAL.stealAttempt * tac * Math.exp((rp.bat.steal - 55) / 18) * (base === 2 ? 0.25 : 1) * (outs === 2 ? 0.8 : 1);
    if (!rng.chance(clamp(attemptP, 0, 0.5))) return false;
    const catcher = fielder(fs, 'C');
    const succ = clamp(CAL.stealBase + (rp.bat.steal - 55) * 0.007 + (rp.bat.speed - 55) * 0.003 - (catcher.field.arm - 55) * 0.005 - (base === 2 ? 0.04 : 0), 0.35, 0.95);
    const line = bs.bat.find(l => l.id === r.id);
    if (rng.chance(succ)) {
      line.sb += 1;
      bases[base] = r; bases[base - 1] = null;
      say(`${rp.name} ${base + 1}루 도루 성공`);
    } else {
      line.cs += 1;
      bases[base - 1] = null;
      outs += 1; virtOuts += 1;
      curPitLine(fs).outs += 1;
      say(`${rp.name} ${base + 1}루 도루 실패 (포수 ${catcher.name})`);
    }
    return true;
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
    const slot = bs.lineup[bs.idx];
    const batter = P(slot.id);
    const bl = bs.bat.find(l => l.id === slot.id && !l.out) || bs.bat.find(l => l.id === slot.id);
    const pl = curPitLine(fs);

    // 도루 시도 (타석 전에)
    if (tryStealing(bs, fs) && outs >= 3) return; // 도루 실패로 이닝 종료 → 같은 타자가 다음 이닝 선두

    // 고의4구
    if (inning >= 8 && !bases[0] && (bases[1] || bases[2]) && outs < 2 && Math.abs(leadOf(bs)) <= 1) {
      const next = P(bs.lineup[(bs.idx + 1) % 9].id);
      if (battingValue(batter) - battingValue(next) > 9 && rng.chance(0.6)) {
        bl.pa += 1; bl.bb += 1; bl.ibb += 1; pl.bf += 1; pl.bb += 1;
        say(`${batter.name} 고의4구`);
        forceAdvance(runnerOf(batter.id, fs), bl);
        bs.idx = (bs.idx + 1) % 9;
        return;
      }
    }

    // 희생번트
    if (shouldBunt(bs, batter)) {
      bl.pa += 1; pl.bf += 1; pl.pitches += rng.int(1, 3);
      const r = rng.next();
      if (r < 0.74) {
        bl.sh += 1; outs += 1; virtOuts += 1; pl.outs += 1;
        const [b1, b2] = bases;
        bases = [null, b1, b2];
        say(`${batter.name} 희생번트 성공`);
      } else if (r < 0.86) {
        bl.ab += 1; outs += 1; virtOuts += 1; pl.outs += 1;
        const lead = bases[1] ? 1 : 0;
        const [b1, b2] = bases;
        bases = lead ? [runnerOf(batter.id, fs), b1, null] : [runnerOf(batter.id, fs), b2, null];
        say(`${batter.name} 번트 실패 — 선행 주자 아웃`);
      } else if (r < 0.93) {
        bl.ab += 1; bl.h += 1; pl.h += 1; bs.hits += 1;
        forceAdvance(runnerOf(batter.id, fs), null);
        say(`${batter.name} 번트 안타`);
      } else {
        bl.ab += 1; outs += 1; virtOuts += 1; pl.outs += 1;
        say(`${batter.name} 번트 뜬공 아웃`);
      }
      bs.idx = (bs.idx + 1) % 9;
      return;
    }

    // 투구 단위 진행
    const pe = pitcherEff(fs);
    const be = batterEff(batter, pe);
    let balls = 0, strikes = 0, result = null, weak = false;
    while (!result) {
      pl.pitches += 1;
      const zoneP = clamp(CAL.zone + (pe.control - 55) * 0.0035 + (balls === 3 ? 0.1 : balls === 2 ? 0.04 : 0) - (strikes === 2 && balls < 2 ? 0.07 : 0), 0.25, 0.78);
      const inZone = rng.chance(zoneP);
      if (!inZone && rng.chance(CAL.hbp * clamp(1 - (pe.control - 55) * 0.015, 0.4, 2))) { result = 'hbp'; break; }
      const swingP = inZone
        ? clamp(CAL.zSwing + (strikes === 2 ? 0.2 : 0) - (balls === 3 ? 0.1 : 0) + (balls === 0 && strikes === 0 ? -0.12 : 0) - (be.eye - 55) * 0.001, 0.3, 0.97)
        : clamp(CAL.oSwing + (strikes === 2 ? 0.12 : 0) - (be.eye - 55) * 0.0045 + (pe.stuff - 55) * 0.0015 + (pe.movement - 55) * 0.0015, 0.08, 0.6);
      if (rng.chance(swingP)) {
        const contactP = inZone
          ? clamp(CAL.zContact + (be.contact - 55) * 0.0026 + (be.avoidK - 55) * 0.0024 - (pe.stuff - 55) * 0.0032 - (pe.velo - 145) * 0.0035, 0.55, 0.98)
          : clamp(CAL.oContact + (be.contact - 55) * 0.0028 + (be.avoidK - 55) * 0.003 - (pe.stuff - 55) * 0.0028 - (pe.movement - 55) * 0.0024, 0.3, 0.9);
        if (!rng.chance(contactP)) { strikes += 1; if (strikes >= 3) result = 'k'; continue; }
        if (rng.chance(inZone ? CAL.zFoul : CAL.oFoul)) { if (strikes < 2) strikes += 1; continue; }
        result = 'bip'; weak = !inZone; break;
      }
      if (inZone) { strikes += 1; if (strikes >= 3) result = 'k'; } else { balls += 1; if (balls >= 4) result = 'bb'; }
    }

    bl.pa += 1; pl.bf += 1;
    if (result === 'k') {
      bl.ab += 1; bl.so += 1; pl.so += 1; outs += 1; virtOuts += 1; pl.outs += 1;
      say(`${batter.name} 삼진`);
    } else if (result === 'bb') {
      bl.bb += 1; pl.bb += 1;
      say(`${batter.name} 볼넷`);
      forceAdvance(runnerOf(batter.id, fs), bl);
    } else if (result === 'hbp') {
      bl.hbp += 1; pl.hbp += 1;
      say(`${batter.name} 몸에 맞는 공`);
      forceAdvance(runnerOf(batter.id, fs), bl);
    } else {
      ballInPlay(bs, fs, batter, bl, pl, pe, be, weak);
    }
    bs.idx = (bs.idx + 1) % 9;
  }

  function pickFielder(type, batter) {
    const pull = batter.bats === 'L' ? 1 : batter.bats === 'S' ? 0 : -1; // -1: 좌측(3루·좌익)으로 당김
    if (type === 'gb') return rng.weighted([['3B', 1 - pull * 0.35], ['SS', 1.15 - pull * 0.2], ['2B', 1.15 + pull * 0.2], ['1B', 0.8 + pull * 0.35], ['P', 0.25]]);
    if (type === 'pu') return rng.weighted([['C', 0.3], ['1B', 0.6], ['2B', 0.8], ['SS', 0.8], ['3B', 0.7], ['LF', 0.3], ['CF', 0.3], ['RF', 0.3]]);
    if (type === 'ld') return rng.weighted([['LF', 1 - pull * 0.3], ['CF', 1.1], ['RF', 1 + pull * 0.3], ['SS', 0.35], ['2B', 0.35], ['3B', 0.25], ['1B', 0.2]]);
    return rng.weighted([['LF', 1 - pull * 0.3], ['CF', 1.2], ['RF', 1 + pull * 0.3]]);
  }

  function ballInPlay(bs, fs, batter, bl, pl, pe, be, weak) {
    const t = pe.p.pitch;
    const gbP = clamp(CAL.gb + t.gbTend * 0.004 - (be.power - 55) * 0.003 + (weak ? 0.05 : 0), 0.25, 0.65);
    const ldP = clamp(CAL.ld + (be.contact - 55) * 0.0018 + (be.gap - 55) * 0.0008 - (pe.movement - 55) * 0.0012 - (weak ? 0.06 : 0), 0.1, 0.32);
    const rest = 1 - gbP - ldP;
    const puP = rest * clamp(CAL.pu + (pe.stuff - 55) * 0.002 + (weak ? 0.12 : 0), 0.04, 0.35);
    const r = rng.next();
    const type = r < gbP ? 'gb' : r < gbP + ldP ? 'ld' : r < gbP + ldP + puP ? 'pu' : 'fb';
    const pos = pickFielder(type, batter);
    const def = defAt(fs, pos);
    const parkHit = 1 + (stadium.runs - 100) / 100 * 0.5;
    const ofDef = (defAt(fs, 'LF') + defAt(fs, 'CF') + defAt(fs, 'RF')) / 3;
    let hit = null; // 'single'|'double'|'triple'|'hr'

    if (type === 'fb') {
      const hrP = CAL.fbHr * clamp(1 + (be.power - 55) * CAL.hrPow, 0.2, 3) * Math.exp(-(pe.movement - 55) / 45) * (stadium.hr / 100) * (weather.hrMult || 1) * (weak ? 0.5 : 1);
      if (rng.chance(clamp(hrP, 0.005, 0.4))) hit = 'hr';
      else if (rng.chance(clamp((CAL.fbHit + (be.gap - 55) * 0.0016 - (ofDef - 55) * 0.0018) * parkHit, 0.04, 0.3))) {
        const tr = clamp(0.07 + (be.speed - 55) * 0.003, 0.01, 0.2);
        hit = rng.chance(tr) ? 'triple' : rng.chance(0.62) ? 'double' : 'single';
      }
    } else if (type === 'ld') {
      if (rng.chance(clamp((CAL.ldHit + (be.contact - 55) * 0.0018 - (def - 55) * 0.0012) * parkHit, 0.45, 0.85))) {
        const d = clamp(0.22 + (be.gap - 55) * 0.004 + (be.power - 55) * 0.001, 0.08, 0.4);
        const tr = clamp(0.018 + (be.speed - 55) * 0.0012, 0.003, 0.06);
        const x = rng.next();
        hit = x < tr ? 'triple' : x < tr + d ? 'double' : 'single';
      }
    } else if (type === 'gb') {
      if (rng.chance(clamp((CAL.gbHit + (be.speed - 55) * 0.0022 + (be.contact - 55) * 0.0008 - (def - 55) * 0.0025) * parkHit * (weak ? 0.85 : 1), 0.1, 0.4))) {
        hit = rng.chance(0.05) && (pos === '3B' || pos === '1B') ? 'double' : 'single';
      }
    } else if (rng.chance(CAL.puHit)) hit = 'single';

    const posKo = { P: '투수', C: '포수', '1B': '1루수', '2B': '2루수', '3B': '3루수', SS: '유격수', LF: '좌익수', CF: '중견수', RF: '우익수' };
    if (hit) {
      bl.ab += 1; bl.h += 1; pl.h += 1; bs.hits += 1;
      if (hit === 'hr') {
        bl.hr += 1; pl.hr += 1;
        const runners = bases.filter(Boolean);
        for (const rn of runners) scoreRun(rn, bl);
        bases = [null, null, null];
        scoreRun(runnerOf(batter.id, fs), bl);
        say(`${batter.name} ${runners.length === 3 ? '만루 ' : runners.length ? `${runners.length + 1}점 ` : '솔로 '}홈런!`);
        return;
      }
      const [b1, b2, b3] = bases;
      const ofArm = pos === 'LF' || pos === 'CF' || pos === 'RF' ? fielder(fs, pos).field.arm : 55;
      const two = outs === 2 ? 0.18 : 0;
      if (hit === 'single') {
        if (b3) scoreRun(b3, bl);
        let n2 = null, n3 = null;
        if (b2) { if (rng.chance(clamp((type === 'gb' ? 0.45 : 0.6) + two + (spd(b2) - 55) * 0.008 - (ofArm - 55) * 0.004, 0.15, 0.95))) scoreRun(b2, bl); else n3 = b2; }
        if (b1) { if (!n3 && rng.chance(clamp(0.27 + two * 0.5 + (spd(b1) - 55) * 0.007 + (pos === 'RF' ? 0.1 : 0) - (ofArm - 55) * 0.003, 0.05, 0.7))) n3 = b1; else n2 = b1; }
        bases = [runnerOf(batter.id, fs), n2, n3];
        say(`${batter.name} ${posKo[pos]} 앞 안타`);
      } else if (hit === 'double') {
        bl.d2 += 1;
        if (b3) scoreRun(b3, bl);
        if (b2) scoreRun(b2, bl);
        let n3 = null;
        if (b1) { if (rng.chance(clamp(0.4 + two + (spd(b1) - 55) * 0.008 - (ofArm - 55) * 0.003, 0.1, 0.9))) scoreRun(b1, bl); else n3 = b1; }
        bases = [null, runnerOf(batter.id, fs), n3];
        say(`${batter.name} ${posKo[pos]} 방면 2루타`);
      } else {
        bl.d3 += 1;
        for (const rn of [b3, b2, b1]) if (rn) scoreRun(rn, bl);
        bases = [null, null, runnerOf(batter.id, fs)];
        say(`${batter.name} ${posKo[pos]} 방면 3루타`);
      }
      return;
    }

    // 아웃이 될 타구 — 실책 판정
    const f = fielder(fs, pos === 'P' ? 'P' : pos);
    const glove = pos === 'P' ? 50 : f.field.glove;
    const errP = CAL.err * (type === 'gb' ? 1.5 : type === 'fb' ? 0.6 : type === 'pu' ? 0.25 : 0.4) * Math.exp(-(glove - 55) / 18);
    if (rng.chance(errP)) {
      bl.ab += 1; fs.errors += 1; virtOuts += 1;
      const fl = fs.bat.find(l => l.id === f.id);
      if (fl) fl.e += 1;
      const [b1, b2, b3] = bases;
      if (b3) scoreRun(b3, null);
      bases = [runnerOf(batter.id, fs, false), b1, b2];
      say(`${batter.name} ${posKo[pos]} 실책으로 출루`);
      return;
    }

    bl.ab += 1;
    const [b1, b2, b3] = bases;
    if (type === 'gb') {
      if (b1 && outs < 2) {
        const dpP = clamp(0.47 - (be.speed - 55) * 0.008 + (def - 55) * 0.004 - (pos === 'P' ? 0.1 : 0), 0.15, 0.75);
        if (rng.chance(dpP)) {
          bl.gidp += 1; outs += 2; virtOuts += 2; pl.outs += 2;
          bases = [null, null, null];
          if (outs < 3) { if (b3) scoreRun(b3, null); if (b2) bases[2] = b2; }
          say(`${batter.name} ${posKo[pos]} 땅볼 병살타`);
          return;
        }
        // 선행주자 포스아웃(야수선택) 또는 타자 아웃
        outs += 1; virtOuts += 1; pl.outs += 1;
        if (outs < 3) {
          if (rng.chance(0.65)) {
            let n3 = null;
            if (b3) { if (b2 || rng.chance(0.5)) scoreRun(b3, bl); else n3 = b3; }
            if (b2) n3 = b2;
            bases = [runnerOf(batter.id, fs), null, n3];
            say(`${batter.name} ${posKo[pos]} 땅볼 (선행주자 포스아웃)`);
          } else {
            if (b3) scoreRun(b3, bl);
            bases = [null, b1, b2 || null];
            say(`${batter.name} ${posKo[pos]} 땅볼 아웃, 주자 진루`);
          }
        } else say(`${batter.name} ${posKo[pos]} 땅볼 아웃`);
        return;
      }
      outs += 1; virtOuts += 1; pl.outs += 1;
      if (outs < 3) {
        let n3 = b3;
        if (b3 && rng.chance(clamp(0.52 + (spd(b3) - 55) * 0.008, 0.2, 0.85))) { scoreRun(b3, bl); n3 = null; }
        if (b2 && !n3 && rng.chance(0.6)) { n3 = b2; bases = [null, null, n3]; } else bases = [null, b2, n3];
      }
      say(`${batter.name} ${posKo[pos]} 땅볼 아웃`);
      return;
    }
    if (type === 'fb' || (type === 'ld' && OF_POS.includes(pos))) {
      outs += 1; virtOuts += 1; pl.outs += 1;
      if (outs < 3 && b3 && type === 'fb' && rng.chance(clamp(0.58 + (spd(b3) - 55) * 0.008 - (fielder(fs, pos).field.arm - 55) * 0.004, 0.25, 0.9))) {
        bl.ab -= 1; bl.sf += 1;
        bases[2] = null;
        scoreRun(b3, bl);
        if (b2 && rng.chance(0.3)) { bases[2] = b2; bases[1] = null; }
        say(`${batter.name} ${posKo[pos]} 희생플라이`);
        return;
      }
      if (outs < 3 && b2 && !b3 && type === 'fb' && rng.chance(0.25)) { bases[2] = b2; bases[1] = null; }
      say(`${batter.name} ${posKo[pos]} ${type === 'fb' ? '뜬공' : '직선타'} 아웃`);
      return;
    }
    outs += 1; virtOuts += 1; pl.outs += 1;
    say(`${batter.name} ${posKo[pos]} ${type === 'pu' ? '내야 뜬공' : '직선타'} 아웃`);
  }

  // ---------- 경기 진행 ----------
  let walkoff = false;
  while (true) {
    const bs = battingSide(), fs = fieldingSide();
    // 9회 이후 말 공격 생략 (홈팀 리드)
    if (!top && inning >= 9 && home.runs > away.runs) break;
    bs.line.push(0);
    outs = 0; bases = [null, null, null]; virtOuts = 0;
    maybeChangePitcher(fs, true);
    while (outs < 3) {
      if (!top && inning >= 9 && home.runs > away.runs) { walkoff = true; break; }
      maybeChangePitcher(fs, false);
      plateAppearance();
    }
    if (outs >= 3) bs.lob += bases.filter(Boolean).length;
    if (walkoff) { say('끝내기!'); break; }
    if (!top) {
      if (inning >= 9 && home.runs !== away.runs) break;
      if (inning >= maxInnings) break; // 무승부
      inning += 1;
    }
    top = !top;
    // 원정 9회초 이후 이미 홈 리드 시 말 생략은 루프 시작에서 처리
  }

  // ---------- 승·패·세이브·홀드 ----------
  let winner = null;
  if (home.runs !== away.runs) {
    const ws = home.runs > away.runs ? home : away, ls = ws === home ? away : home;
    const ev = [...leadEvents].reverse().find(e => e.side === ws.key);
    let wId = ev ? ev.w : ws.apps[0].id;
    const starter = ws.apps[0];
    const spLine = ws.pitLines[0];
    if (wId === starter.id && spLine.outs < 15) {
      // 선발이 5이닝 미만 → 구원 중 가장 많은 아웃을 잡은 투수(공식기록원 재량 규칙 단순화)
      const rel = ws.pitLines.slice(1).sort((a, b) => b.outs - a.outs)[0];
      if (rel) wId = rel.id;
    }
    const lId = ev ? ev.l : ls.apps[0].id;
    ws.pitLines.find(l => l.id === wId).w = 1;
    (ls.pitLines.find(l => l.id === lId) || ls.pitLines[0]).l = 1;
    // 세이브: 승리 팀 마지막 투수
    const lastApp = ws.apps[ws.apps.length - 1];
    const lastLine = ws.pitLines[ws.pitLines.length - 1];
    const saveSitEntry = a => a.entryLead > 0 && (a.entryLead <= 3 || a.entryLead <= a.entryRunners + 2);
    if (ws.apps.length > 1 && lastApp.id !== wId && !lastApp.blown) {
      const a = lastApp, o = lastLine.outs;
      if ((a.entryLead >= 1 && a.entryLead <= 3 && o >= 3) || (a.entryLead >= 1 && a.entryLead <= a.entryRunners + 2 && o >= 1) || (a.entryLead >= 1 && o >= 9)) lastLine.sv = 1;
    }
    for (let i = 1; i < ws.apps.length - 1; i++) {
      const a = ws.apps[i], l = ws.pitLines[i];
      if (a.id !== wId && !a.blown && saveSitEntry(a) && l.outs >= 1) l.hld = 1;
    }
    for (let i = 1; i < ls.apps.length; i++) {
      const a = ls.apps[i], l = ls.pitLines[i];
      if (!l.l && !a.blown && saveSitEntry(a) && l.outs >= 1 && i < ls.apps.length - 1) l.hld = 1;
    }
    winner = ws.key;
  }

  const sideOut = s => ({
    teamId: s.team.id, runs: s.runs, hits: s.hits, errors: s.errors, lob: s.lob, line: s.line,
    batters: s.bat, pitchers: s.pitLines
  });
  return {
    innings: inning, winner, tie: home.runs === away.runs, weather,
    home: sideOut(home), away: sideOut(away), log
  };
}
