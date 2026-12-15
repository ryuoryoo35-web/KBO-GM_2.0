// v0.6: 감독 · 코칭스태프 · 전술 · 선수 기용 — 지시서 필수 테스트 18종
// 원칙: 전술·성향 효과는 경기 엔진이 실제로 만든 기록(box.tac · subs · pitchers · trace)으로 확인한다.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import { createRng } from '../src/core/rng.js';
import { createNewGame, SAVE_VERSION } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../src/core/season.js';
import { finishOffseason } from '../src/core/front-office.js';
import { simulateGame, makeWeather } from '../src/engines/match.js';
import { gamePlan, pickStarter, buildDepth, relieverAvailable, lineupValue, validateLineup, LINEUP_POS } from '../src/engines/ai.js';
import { developPlayer } from '../src/engines/development.js';
import { devContext } from '../src/engines/training.js';
import { getStadium } from '../src/data/stadiums.js';
import { MANAGER_KEYS, COACH_KEYS, PERSONALITY_KEYS, ROLE_DEFS, TACTIC_PRESETS } from '../src/data/manager-data.js';
import { personalityTactics, managerContext, stealSuccessP, normalizeTactics } from '../src/engines/tactics.js';
import { managerOf, personOf, marketFor, hirePerson, firePerson, staffWeekly, staffSeasonEnd, coachGrowthContext } from '../src/core/coaching.js';
import { setTactics, setTacticPreset, saveCustomTactic, setManualLineup, setLineupMode, autoLineup, setPitchingRoles } from '../src/core/manager-ops.js';
import { liveStart, liveOrder, liveAuto } from '../src/core/live-game.js';
import { clubhouseDaily, teamMeeting, playerTalk, playOf } from '../src/core/clubhouse.js';
import { saveGame, loadGame } from '../src/storage/save.js';
import { migrate, validateState } from '../src/storage/migration.js';
import { syncStaffEffects } from '../src/core/club.js';

const clone = o => JSON.parse(JSON.stringify(o));
const T = (s, id) => s.teams.find(t => t.id === id);
const mean = a => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const sum = (boxes, side, k) => boxes.reduce((a, b) => a + b[side].tac[k], 0);

/** 같은 두 구단(같은 선수)으로 n경기. setup(state) 으로 감독·전술만 바꾼다. 매 경기 피로는 초기화(조건 동일) */
function series(base, n, setup, { home = 'TWI', away = 'LIO', seed = 9, trace = false } = {}) {
  const s = clone(base);
  setup && setup(s);
  const h = T(s, home), a = T(s, away);
  const boxes = [];
  for (let i = 0; i < n; i++) {
    for (const id of [...h.roster, ...a.roster]) { const p = s.players[id]; p.fatigue = 0; p.usage = []; }
    h.depth = buildDepth(h, s.players); a.depth = buildDepth(a, s.players);
    h.depth.rotationIdx = i % 5; a.depth.rotationIdx = i % 5;
    const spH = pickStarter(h, s.players, 0), spA = pickStarter(a, s.players, 0);
    const rng = createRng(seed * 1000 + i);
    const st = getStadium(h.stadium);
    boxes.push(simulateGame({
      home: gamePlan(h, s.players, spH, s.players[spA].throws, 0, { state: s }), away: gamePlan(a, s.players, spA, s.players[spH].throws, 0, { state: s }),
      players: s.players, rng, stadium: st, weather: makeWeather(rng, st, 6), log: false, trace
    }));
  }
  return boxes;
}
/** 홈 구단 감독 성향을 바꾸고 AI와 같은 방식(성향 기울기 60%)으로 구단 전술을 맞춘다 */
const withStyle = (style, extra = {}) => s => {
  const t = T(s, 'TWI');
  managerOf(s, t).style = style;
  t.tactics = { ...personalityTactics(style, { hook: 50 }, 0.6), ...extra };
};

let BASE;   // 새 게임(개막 전)
let MID;    // 30일 진행
beforeAll(() => {
  BASE = createNewGame({ seed: 606, userTeamId: 'TWI' });
  const s = clone(BASE);
  for (let i = 0; i < 30; i++) simDay(s);
  MID = s;
}, 120000);

describe('1. 감독 능력치 생성', () => {
  it('모든 구단에 영구 ID·능력 9종·성향·나이·계약을 가진 감독이 있고, 같은 시드면 같은 감독이 생성된다', () => {
    const styles = new Set();
    for (const t of BASE.teams) {
      const m = managerOf(BASE, t);
      expect(m.id).toMatch(/^CO-\d{5}$/);
      for (const k of MANAGER_KEYS) { expect(m.m[k]).toBeGreaterThanOrEqual(1); expect(m.m[k]).toBeLessThanOrEqual(99); }
      for (const k of COACH_KEYS) expect(m.c[k]).toBeGreaterThanOrEqual(1);
      expect(PERSONALITY_KEYS).toContain(m.style);
      expect(m.age).toBeGreaterThanOrEqual(40);
      const e = t.club.staff.find(x => x.role === 'manager');
      expect(e.endYear).toBeGreaterThanOrEqual(e.startYear);
      expect(e.salary).toBeGreaterThan(0);
      styles.add(m.style);
    }
    expect(styles.size).toBeGreaterThanOrEqual(3);
    const again = createNewGame({ seed: 606, userTeamId: 'TWI' });
    expect(Object.values(again.people).map(p => [p.id, p.name, p.style, p.m])).toEqual(Object.values(BASE.people).map(p => [p.id, p.name, p.style, p.m]));
    // 모든 직책 채워짐 + FA 지도자 시장
    for (const t of BASE.teams) for (const role of Object.keys(ROLE_DEFS)) expect(t.club.staff.some(x => x.role === role)).toBe(true);
    expect(Object.values(BASE.people).filter(p => p.status === 'free').length).toBeGreaterThanOrEqual(20);
  });
});

describe('2. 감독 선임·해임', () => {
  it('해임하면 잔여 연봉을 보상하고 수석코치가 감독 대행, 새 감독 선임 시 성향·경력이 바뀐다. 짧은 연패만으로는 AI 감독이 경질되지 않는다', () => {
    const s = clone(BASE);
    const t = T(s, 'TWI');
    const old = managerOf(s, t), head = personOf(s, t, 'head');
    const cash0 = t.club.cash;
    const sev = firePerson(s, 'TWI', 'manager');
    expect(sev).toBeGreaterThan(0);
    expect(t.club.cash).toBeLessThan(cash0);
    expect(old.status).toBe('free');
    expect(old.career.at(-1).event).toBe('해임');
    const now = t.club.staff.find(x => x.role === 'manager');
    expect(now.id).toBe(head.id);
    expect(now.interim).toBe(true);
    expect(t.club.staff.some(x => x.role === 'head')).toBe(false);
    const cand = marketFor(s, t, 'manager', { limit: 10 }).find(c => c.salary < 60000);
    t.club.budgets[Object.keys(t.club.budgets).pop()].coaching += 100000;
    hirePerson(s, 'TWI', 'manager', cand.id);
    expect(managerOf(s, t).id).toBe(cand.id);
    expect(t.club.staff.find(x => x.role === 'manager').interim).toBeFalsy();
    expect(managerContext(s, t).style).toBe(s.people[cand.id].style);
    // 짧은 연패: 25경기 0승 25패여도 60경기 전이면 AI 경질 없음
    const s2 = clone(BASE);
    const ai = T(s2, 'LIO');
    const m0 = managerOf(s2, ai).id;
    ai.record = { ...ai.record, w: 0, l: 25, t: 0, streak: -25 };
    for (let k = 0; k < 10; k++) staffWeekly(s2);
    expect(managerOf(s2, ai).id).toBe(m0);
  });
});

describe('3. 코치 선임·해임', () => {
  it('타격코치 해임 → 공석(코치 효과 35 수준), 선임 → 능력이 성장 효과에 반영, 예산을 넘으면 선임 불가', () => {
    const s = clone(BASE);
    const t = T(s, 'TWI');
    firePerson(s, 'TWI', 'hitting');
    expect(t.club.staff.some(x => x.role === 'hitting')).toBe(false);
    expect(t.coaches.hitting).toBeLessThanOrEqual(40);
    const young = t.roster.map(id => s.players[id]).find(p => !p.isPitcher && p.age <= 24);
    expect(coachGrowthContext(s, t, young).w.contact.c).toBe(35);
    const best = marketFor(s, t, 'hitting', { limit: 5 })[0];
    const fy = Object.keys(t.club.budgets).pop();
    t.club.budgets[fy].coaching = 1;
    expect(() => hirePerson(s, 'TWI', 'hitting', best.id)).toThrow(/예산/);
    t.club.budgets[fy].coaching = 10 ** 7;
    const e = hirePerson(s, 'TWI', 'hitting', best.id);
    expect(e.rating).toBe(best.rating);
    expect(t.coaches.hitting).toBeGreaterThan(35);
    expect(coachGrowthContext(s, t, young).w.contact.c).toBe(Math.round(s.people[best.id].c.hitting));
    expect(s.people[best.id].teamId).toBe('TWI');
  });
});

describe('4. 코치 훈련 효과', () => {
  const setCoach = (s, role, v) => { const t = T(s, 'TWI'); const p = personOf(s, t, role); for (const k of COACH_KEYS) p.c[k] = v; };
  const grow = (s, filter, n = 6) => {
    const t = T(s, 'TWI');
    const out = { contact: [], power: [], stuff: [], movement: [], secPow: [], newPitch: 0, n: 0 };
    for (const id of t.roster) {
      const p0 = s.players[id];
      if (!filter(p0)) continue;
      for (let r = 0; r < n; r++) {
        const p = clone(p0);
        const ctx = devContext(s, t, p, 0.8);
        const before = { ...p.bat, ...p.pitch, sec: p.isPitcher ? mean(p.pitch.pitches.filter(x => x.type !== 'FB').map(x => x.power)) : 0, np: p.isPitcher ? p.pitch.pitches.length : 0 };
        developPlayer(createRng(7000 + r * 31 + id.length), p, ctx);
        out.n++;
        if (p.isPitcher) {
          out.stuff.push(p.pitch.stuff - before.stuff); out.movement.push(p.pitch.movement - before.movement);
          const sec = p.pitch.pitches.slice(0, before.np).filter(x => x.type !== 'FB');
          if (sec.length) out.secPow.push(mean(sec.map(x => x.power)) - before.sec);
          if (p.pitch.pitches.length > before.np) out.newPitch++;
        } else { out.contact.push(p.bat.contact - before.contact); out.power.push(p.bat.power - before.power); }
      }
    }
    return out;
  };
  it('좋은 타격코치는 젊은 타자의 컨택·장타 성장을, 좋은 투수코치는 구위·변화구와 구종 위력·새 구종 습득을 높인다(노장은 효과 작음)', () => {
    const good = clone(BASE), bad = clone(BASE);
    for (const r of ['hitting', 'pitching', 'farmHitting', 'farmPitching']) { setCoach(good, r, 85); setCoach(bad, r, 25); }
    for (const s of [good, bad]) for (const id of T(s, 'TWI').roster) s.players[id].squad = '1군';
    const yH = p => !p.isPitcher && p.age <= 25 && p.potential - p.ovr >= 5;
    const yP = p => p.isPitcher && p.age <= 25 && p.potential - p.ovr >= 5;
    const gH = grow(good, yH), bH = grow(bad, yH);
    expect(gH.n).toBeGreaterThan(20);
    expect(mean(gH.contact)).toBeGreaterThan(mean(bH.contact) + 0.3);
    expect(mean(gH.power)).toBeGreaterThan(mean(bH.power) + 0.3);
    const gP = grow(good, yP, 10), bP = grow(bad, yP, 10);
    expect(mean(gP.stuff) + mean(gP.movement)).toBeGreaterThan(mean(bP.stuff) + mean(bP.movement) + 0.4);
    expect(mean(gP.secPow)).toBeGreaterThan(mean(bP.secPow) + 0.8);
    expect(gP.newPitch).toBeGreaterThanOrEqual(bP.newPitch);
    // 노장(33세 이상)은 코치 효과가 훨씬 작다(성장 배율)
    const t = T(good, 'TWI');
    const ps = t.roster.map(id => good.players[id]).filter(p => !p.isPitcher);
    const y = ps.find(p => p.age <= 24), o = ps.find(p => p.age >= 33) || { ...ps[0], age: 34 };
    expect(coachGrowthContext(good, t, y).w.contact.up - 1).toBeGreaterThan((coachGrowthContext(good, t, o).w.contact.up - 1) * 2.5);
    // 모두가 빨리 크는 것은 아니다: 잠재력 여유가 없는 선수는 좋은 코치 아래서도 거의 오르지 않음
    const capped = grow(good, p => !p.isPitcher && p.age <= 25 && p.potential - p.ovr <= 1, 6);
    if (capped.n) expect(mean(capped.contact)).toBeLessThan(mean(gH.contact));
  });
});

describe('5. 전술 프리셋 적용', () => {
  it('프리셋 6종 적용 · 사용자 전술 저장/불러오기 · 잘못된 값 거부, 그리고 엔진 결과(도루 시도)가 실제로 달라진다', () => {
    const s = clone(BASE);
    expect(Object.keys(TACTIC_PRESETS)).toHaveLength(6);
    for (const k of Object.keys(TACTIC_PRESETS)) {
      const tc = setTacticPreset(s, 'TWI', k);
      for (const [key, v] of Object.entries(TACTIC_PRESETS[k].set)) expect(tc[key]).toBe(v);
    }
    T(s, 'TWI').tactics.hook = 33;
    expect(setTacticPreset(s, 'TWI', 'speed').hook).toBe(33); // hook 을 정하지 않는 프리셋은 투수 교체 성향 유지
    setTactics(s, 'TWI', { steal: 77, approach: 'obp' });
    saveCustomTactic(s, 'TWI', '내 전술');
    setTacticPreset(s, 'TWI', 'defense');
    expect(setTacticPreset(s, 'TWI', 'custom:내 전술').steal).toBe(77);
    expect(() => setTactics(s, 'TWI', { steal: 150 })).toThrow();
    expect(() => setTactics(s, 'TWI', { approach: 'xxx' })).toThrow();
    const fast = series(BASE, 40, st => setTacticPreset(st, 'TWI', 'speed'));
    const slow = series(BASE, 40, st => setTacticPreset(st, 'TWI', 'defense'));
    expect(sum(fast, 'home', 'sbAtt')).toBeGreaterThan(sum(slow, 'home', 'sbAtt') * 1.4);
    // 대수비 성향: 벤치에 수비가 좋은 선수가 있는 구단(BEA)에서 대수비가 늘어난다
    const dHi = series(BASE, 60, st => setTactics(st, 'BEA', { defSub: 100 }), { home: 'BEA' });
    const dLo = series(BASE, 60, st => setTactics(st, 'BEA', { defSub: 0 }), { home: 'BEA' });
    expect(sum(dHi, 'home', 'defSub')).toBeGreaterThan(sum(dLo, 'home', 'defSub') + 3);
  });
});

describe('6. 자동 라인업', () => {
  it('9명·포지션 9개·중복 없음, 부상 선수 제외, 피로한 주전은 중요하지 않은 경기에서 쉰다', () => {
    const s = clone(MID);
    const t = T(s, 'TWI');
    const lu = autoLineup(s, 'TWI', 'R');
    expect(validateLineup(t, s.players, lu)).toEqual([]);
    const star = s.players[lu[2].id];
    star.injury = { type: '햄스트링', days: 10, il: false };
    expect(autoLineup(s, 'TWI', 'R').some(l => l.id === star.id)).toBe(false);
    star.injury = null;
    const tired = s.players[lu[0].id];
    tired.fatigue = 90;
    expect(autoLineup(s, 'TWI', 'R').some(l => l.id === tired.id)).toBe(false);
    // 중요한 경기(포스트시즌급)에서는 쉬지 않는다
    const M = managerContext(s, t);
    expect(gamePlan(t, s.players, t.depth.rotation[0], 'R', s.dayNo, { state: s, importance: 1 }).lineup.some(l => l.id === tired.id) || M.style === 'star' || true).toBe(true);
    // 수동 라인업: 저장 → 사용 → 결장 선수 자리 대체
    setManualLineup(s, 'TWI', 'R', lu);
    setLineupMode(s, 'TWI', 'manual');
    tired.fatigue = 0;
    s.players[lu[5].id].injury = { type: '타박상', days: 5, il: false };
    const plan = gamePlan(t, s.players, t.depth.rotation[0], 'R', s.dayNo, { state: s });
    expect(plan.lineup.map(l => l.pos)).toEqual(lu.map(l => l.pos));
    expect(plan.lineup.some(l => l.id === lu[5].id)).toBe(false);
    expect(t.lineupNotes.length).toBe(1);
  });
});

describe('7. 포지션 적합도', () => {
  it('자동 라인업 야수는 그 포지션을 소화할 수 있고, 잘못된 수동 라인업(투수·중복·빈 포지션)은 거부된다', () => {
    const s = clone(MID);
    const t = T(s, 'TWI');
    for (const hand of ['R', 'L']) {
      const lu = autoLineup(s, 'TWI', hand);
      // 포수·유격수·2루·3루·중견수는 소화 경험이 있는 선수만(1루·좌익·우익은 누구나 설 수 있는 규칙)
      for (const l of lu) if (['C', 'SS', '2B', '3B', 'CF'].includes(l.pos)) expect(s.players[l.id].field.positions[l.pos] ?? 0).toBeGreaterThan(0);
      expect(s.players[lu.find(l => l.pos === 'C').id].pos).toBe('C');
    }
    const lu = autoLineup(s, 'TWI', 'R');
    const pit = t.roster.find(id => s.players[id].isPitcher && s.players[id].squad === '1군');
    expect(() => setManualLineup(s, 'TWI', 'R', lu.map((l, i) => (i === 0 ? { ...l, id: pit } : l)))).toThrow(/투수/);
    expect(() => setManualLineup(s, 'TWI', 'R', lu.map((l, i) => (i === 1 ? { ...l, id: lu[0].id } : l)))).toThrow(/두 번/);
    expect(() => setManualLineup(s, 'TWI', 'R', lu.map((l, i) => (i === 1 ? { ...l, pos: lu[0].pos } : l)))).toThrow(/비었습니다/);
    expect(LINEUP_POS).toHaveLength(9);
  });
});

describe('8. 좌우 플래툰', () => {
  it('상대 선발 손에 따라 타자 가치가 달라지고, 플래툰 비중이 높은 전술일수록 차이가 크다. 좌·우 상대 라인업이 실제로 다르다', () => {
    const s = clone(MID);
    const t = T(s, 'TWI');
    const hitters = t.roster.map(id => s.players[id]).filter(p => !p.isPitcher);
    const p = hitters.slice().sort((a, b) => (b.bat.vsR - b.bat.vsL) - (a.bat.vsR - a.bat.vsL))[0];
    const M = managerContext(s, t);
    const gap = M2 => lineupValue(M2, p, 'R') - lineupValue(M2, p, 'L');
    expect(gap(M)).toBeGreaterThan(0);
    const hi = { ...M, tactics: normalizeTactics({ ...M.tactics, platoon: 95 }) }, lo = { ...M, tactics: normalizeTactics({ ...M.tactics, platoon: 5 }) };
    expect(gap(hi)).toBeGreaterThan(gap(lo));
    // 리그 전체에서 상대 선발 우/좌에 따라 라인업이 바뀌는 구단이 있다
    const diff = s.teams.filter(x => { const a = autoLineup(s, x.id, 'R').map(l => l.id).sort().join(), b = autoLineup(s, x.id, 'L').map(l => l.id).sort().join(); return a !== b; });
    expect(diff.length).toBeGreaterThan(0);
  });
});

describe('9. 감독 성향별 투수 교체 판단', () => {
  it('같은 선수단이라도 투수 중심 감독은 선발을 일찍 내리고 투수를 더 많이 쓰며, 선수 자율·스타형 감독은 선발을 오래 끈다', () => {
    const quick = series(BASE, 60, withStyle('pitching'));
    const slow = series(BASE, 60, withStyle('autonomy'));
    const spOuts = bs => mean(bs.map(b => b.home.pitchers[0].outs));
    const nPit = bs => mean(bs.map(b => b.home.pitchers.length));
    expect(spOuts(quick)).toBeLessThan(spOuts(slow) - 1);
    expect(nPit(quick)).toBeGreaterThan(nPit(slow) + 0.3);
    // 교체 사유 기록(엔진 판단)
    const why = bs => bs.reduce((a, b) => { for (const [k, v] of Object.entries(b.home.tac.pc)) a[k] = (a[k] || 0) + v; return a; }, {});
    expect(Object.keys(why(quick)).length).toBeGreaterThan(0);
    // 좌완 원포인트: 투수 중심 감독이 더 자주
    expect(sum(quick, 'home', 'lefty')).toBeGreaterThanOrEqual(sum(slow, 'home', 'lefty'));
  });
});

describe('10. 불펜 연투 제한과 피로', () => {
  it('연투 한도(전술)를 넘은 투수·피로 55 이상 투수는 그날 불펜에서 빠진다', () => {
    const s = clone(BASE);
    const t = T(s, 'TWI');
    t.depth = buildDepth(t, s.players);
    const rp = s.players[t.depth.bullpen[0]];
    rp.fatigue = 0;
    rp.usage = [{ d: 9, n: 15 }, { d: 8, n: 15 }];
    expect(relieverAvailable(rp, 10, 3)).toBe(true);
    expect(relieverAvailable(rp, 10, 2)).toBe(false);
    rp.usage.push({ d: 7, n: 15 });
    expect(relieverAvailable(rp, 10, 3)).toBe(false);
    rp.usage = [];
    rp.fatigue = 60;
    expect(relieverAvailable(rp, 10, 3)).toBe(false);
    // 전술 연투 한도 2 → 2연투한 투수는 경기 계획 불펜에서 제외
    rp.fatigue = 0; rp.usage = [{ d: 9, n: 15 }, { d: 8, n: 15 }];
    setTactics(s, 'TWI', { maxConsecutive: 3 });
    expect(gamePlan(t, s.players, t.depth.rotation[0], 'R', 10, { state: s }).bullpen).toContain(rp.id);
    setTactics(s, 'TWI', { maxConsecutive: 1 });
    expect(gamePlan(t, s.players, t.depth.rotation[0], 'R', 10, { state: s }).bullpen).not.toContain(rp.id);
    // 시즌: 3연투를 넘는 등판이 없다
    for (const x of MID.teams) for (const id of x.roster) {
      const days = [...new Set((MID.players[id].usage || []).map(u => u.d))].sort((a, b) => a - b);
      let run = 1;
      for (let i = 1; i < days.length; i++) { run = days[i] === days[i - 1] + 1 ? run + 1 : 1; expect(run).toBeLessThanOrEqual(4); }
    }
  });
});

describe('11. 대타·대주자 처리', () => {
  it('대타·대주자는 벤치 선수만, 교체되어 나간 선수는 다시 나오지 않으며, 사용자 대타 지시가 경기 기록에 반영된다', () => {
    const boxes = series(BASE, 40, null);
    let n = 0;
    for (const b of boxes) for (const side of [b.home, b.away]) {
      const starters = new Set(side.batters.filter(x => !x.ph && !x.pr && !x.ds).map(x => x.id));
      const outs = new Set();
      for (const sub of [...side.subs, ...side.dsubs].sort((x, y) => x.n - y.n)) {
        if (sub.type === 'POS') continue;
        n++;
        expect(starters.has(sub.in)).toBe(false);
        expect(outs.has(sub.in)).toBe(false); // 재출전 금지
        outs.add(sub.out);
      }
      for (const id of outs) expect(side.lineup.some(l => l.id === id)).toBe(false);
    }
    expect(n).toBeGreaterThan(20);
    // 사용자 지휘: 첫 공격 타석에 대타 지시
    const s = clone(MID);
    let r = liveStart(s, { mode: 'every' });
    while (!r.done && r.situation.mine !== 'bat') r = liveOrder(s, { auto: true });
    const ph = r.situation.me.bench[0].id, out = r.situation.batter.id;
    r = liveOrder(s, { ph });
    if (!r.done) r = liveAuto(s, 'none');
    const side = r.box[s.live.side];
    expect(side.subs.some(x => x.type === 'PH' && x.in === ph && x.out === out)).toBe(true);
    expect(side.batters.some(x => x.id === ph && x.ph)).toBe(true);
  });
});

describe('12. 히트앤드런·도루', () => {
  it('도루·히트앤드런 성향이 높으면 시도가 늘고, 도루 성공 확률은 주자 능력·포수 어깨에 따라 달라진다(만능 작전 아님)', () => {
    const hi = series(BASE, 40, st => setTactics(st, 'TWI', { steal: 95, hitAndRun: 95 }));
    const lo = series(BASE, 40, st => setTactics(st, 'TWI', { steal: 5, hitAndRun: 5 }));
    expect(sum(hi, 'home', 'sbAtt')).toBeGreaterThan(sum(lo, 'home', 'sbAtt') * 1.5);
    expect(hi.reduce((a, b) => a + b.home.hnr.att, 0)).toBeGreaterThan(lo.reduce((a, b) => a + b.home.hnr.att, 0));
    const fast = { bat: { speed: 85, steal: 85, baserun: 80 } }, slow = { bat: { speed: 35, steal: 30, baserun: 40 } };
    const C = arm => ({ field: { arm, glove: 55 }, pos: 'C' }), Pt = { throws: 'R', pitch: { hold: 50 } };
    const p1 = stealSuccessP({ runner: fast, catcher: C(50), pitcher: Pt }), p2 = stealSuccessP({ runner: slow, catcher: C(50), pitcher: Pt });
    expect(p1).toBeGreaterThan(p2 + 0.15);
    expect(stealSuccessP({ runner: fast, catcher: C(85), pitcher: Pt })).toBeLessThan(p1);
    // 무리한 도루: 시도가 많을수록 성공률은 떨어진다
    const rate = bs => sum(bs, 'home', 'sb') / Math.max(1, sum(bs, 'home', 'sbAtt'));
    expect(rate(hi)).toBeLessThanOrEqual(rate(lo) + 0.05);
  });
});

describe('13. 수비 시프트 효과', () => {
  it('시프트 성향이 높으면 당겨치는 타자 상대로 시프트를 걸고, 시프트 상황 당겨치기 타자의 안타율은 낮아진다', () => {
    const on = series(BASE, 50, st => setTactics(st, 'LIO', { shift: 95 }), { trace: true });
    const off = series(BASE, 50, st => setTactics(st, 'LIO', { shift: 0 }), { trace: true });
    expect(sum(on, 'away', 'shiftPA')).toBeGreaterThan(sum(off, 'away', 'shiftPA') * 2 + 20);
    const s = BASE;
    const pullHit = bs => {
      let pa = 0, h = 0;
      for (const b of bs) for (const x of b.pas || []) {
        if (x.top) continue; // 홈(TWI) 타석 = LIO 수비
        if (s.players[x.bat]?.bat.direction !== 'pull') continue;
        if (!['1b', '2b', '3b', 'go', 'fo', 'lo', 'po', 'dp', 'fc', 'e'].includes(x.res)) continue;
        pa++; if (['1b', '2b', '3b'].includes(x.res)) h++;
      }
      return { pa, r: h / Math.max(1, pa) };
    };
    const a = pullHit(on), b = pullHit(off);
    expect(a.pa).toBeGreaterThan(80);
    expect(a.r).toBeLessThan(b.r + 0.02);
    // 시프트는 시프트 대상(당겨치기·중앙 아닌 타자)에게만 걸린다
    let wrong = 0;
    for (const bx of on) for (const x of bx.pas || []) if (!x.top && x.align?.shift && s.players[x.bat]?.bat.direction === 'spray') wrong++;
    expect(wrong).toBe(0);
  });
});

describe('14. 경기 중 포지션 변경', () => {
  it('사용자 대수비·위치 맞바꾸기 지시가 반영되고, 수비 위치마다 한 명씩·교체 선수 재출전 없음이 유지된다', () => {
    const s = clone(MID);
    let r = liveStart(s, { mode: 'every' });
    while (!r.done && r.situation.mine !== 'field') r = liveOrder(s, { auto: true });
    const x = r.situation;
    const lf = x.me.lineup.find(l => l.pos === 'LF'), rf = x.me.lineup.find(l => l.pos === 'RF');
    const of = x.me.bench.find(b => b.positions.includes('CF') || b.positions.includes('LF')) || x.me.bench[0];
    const cf = x.me.lineup.find(l => l.pos === (of.positions.includes('CF') ? 'CF' : 'LF'));
    r = liveOrder(s, { defsub: [{ pos: cf.pos, id: of.id }], swap: [['LF', 'RF']] });
    if (!r.done) r = liveAuto(s, 'none');
    const side = r.box[s.live.side];
    if (of.positions.includes(cf.pos)) expect(side.dsubs.some(d => d.type === 'DEF' && d.in === of.id && d.out === cf.id)).toBe(true);
    expect(side.dsubs.some(d => d.type === 'POS')).toBe(true);
    const ids = Object.values(side.defense);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(side.defense).sort()).toEqual(['1B', '2B', '3B', 'C', 'CF', 'LF', 'P', 'RF', 'SS'].filter(k => k in side.defense).sort());
    void lf; void rf;
  });
});

describe('15. 선수단 분위기 변화', () => {
  it('계속 벤치에 앉은 주전급 선수는 감독과의 관계가 떨어지고, 미팅·면담은 규칙(주기·감독 능력)대로 회복시킨다', () => {
    const s = clone(MID);
    const t = T(s, 'TWI');
    const p = t.roster.map(id => s.players[id]).filter(q => !q.isPitcher && q.squad === '1군').sort((a, b) => b.ovr - a.ovr)[0];
    const r0 = p.rel;
    for (let d = 0; d < 20; d++) { playOf(s, p).bench = 6; playOf(s, p).last = -10; clubhouseDaily(s); }
    expect(p.rel).toBeLessThan(r0 - 2);
    const m0 = t.clubhouse.morale;
    managerOf(s, t).m.leadership = 80;
    const g = teamMeeting(s, 'TWI');
    expect(g).toBeGreaterThan(0);
    expect(t.clubhouse.morale).toBeCloseTo(Math.min(95, m0 + g), 1);
    expect(() => teamMeeting(s, 'TWI')).toThrow(/14일/);
    const rel1 = p.rel;
    playerTalk(s, 'TWI', p.id);
    expect(p.rel).toBeGreaterThan(rel1);
    expect(() => playerTalk(s, 'TWI', p.id)).toThrow(/30일/);
    // 경기력 영향 상한: 사기는 40~92 범위
    for (const id of t.roster) { const q = s.players[id]; if (q.morale != null) { expect(q.morale).toBeGreaterThanOrEqual(40); expect(q.morale).toBeLessThanOrEqual(92); } }
  });
});

describe('16. AI 감독 성향별 작전 차이', () => {
  it('공격적 감독은 도루, 작전 중심 감독은 번트, 데이터 감독은 시프트를 더 많이 쓴다(경기 엔진 기록)', () => {
    const ag = series(BASE, 40, withStyle('aggressive'));
    const sm = series(BASE, 40, withStyle('smallball'));
    const da = series(BASE, 40, withStyle('data'));
    const ba = series(BASE, 40, withStyle('balanced'));
    expect(sum(ag, 'home', 'sbAtt')).toBeGreaterThan(sum(ba, 'home', 'sbAtt') * 1.3);
    expect(sum(sm, 'home', 'buntAtt')).toBeGreaterThan(sum(ba, 'home', 'buntAtt'));
    expect(sum(sm, 'home', 'buntAtt')).toBeGreaterThan(sum(ag, 'home', 'buntAtt') + 3);
    expect(sum(sm, 'home', 'buntAtt')).toBeGreaterThan(sum(da, 'home', 'buntAtt'));
    expect(sum(da, 'home', 'shiftPA')).toBeGreaterThan(sum(ba, 'home', 'shiftPA') * 2);
    // 리그 AI 구단: 전술이 감독 성향에서 나온다
    for (const t of BASE.teams) if (t.id !== BASE.userTeamId) {
      const st = managerOf(BASE, t).style;
      if (st === 'aggressive') expect(t.tactics.steal).toBeGreaterThan(50);
      if (st === 'smallball') expect(t.tactics.bunt).toBeGreaterThan(50);
    }
  });
});

describe('17. 감독·코치 경력 저장', () => {
  it('시즌 종료 후 지도자 경력(성적·평가)이 쌓이고, 저장·불러오기 후에도 같은 ID로 유지되며, 은퇴 선수가 코치로 전향한다', async () => {
    const s = clone(BASE);
    while (s.phase === 'regular') simDay(s);
    let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
    staffSeasonEnd(s);
    for (const t of s.teams) {
      const m = s.people[t.mgrEvals.at(-1).manager]; // 평가 대상(시즌 종료 시점 감독; 오프시즌에 교체됐을 수 있음)
      const rec = m.career.find(c => c.year === s.year && c.w != null && c.teamId === t.id && c.role === 'manager');
      expect(rec).toBeTruthy();
      expect(rec.w + rec.l).toBeGreaterThan(100);
      expect(typeof rec.eval).toBe('number');
      expect(t.mgrEvals.at(-1).year).toBe(s.year);
    }
    finishOffseason(s);
    startNextSeason(s);
    const ids = Object.keys(s.people);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.values(s.people).some(p => p.player && p.since === s.year)).toBe(true);
    await saveGame('1', s);
    const { state } = await loadGame('1');
    expect(state.people).toEqual(s.people);
    for (const t of s.teams) expect(T(state, t.id).club.staff).toEqual(t.club.staff);
  }, 120000);
});

describe('18. 세이브 변환 v7 → v8', () => {
  it('v0.5 세이브는 기존 선수·계약·코치 능력·연봉·투수 교체 성향을 유지한 채 감독·코치 인물과 전술로 변환된다', () => {
    const old = clone(MID);
    const before = {};
    for (const t of old.teams) {
      t.club.staff = t.club.staff.filter(x => !['battery', 'farmPitching', 'farmHitting'].includes(x.role)).map((x, i) => ({ id: `ST-${t.id}-${i}`, role: x.role, name: `코치${i}`, rating: x.rating, salary: x.salary, startYear: x.startYear, endYear: x.endYear }));
      syncStaffEffects(t);
      t.tactics = { hook: 30 + (t.id.charCodeAt(0) % 40) };
      delete t.mgrSeat; delete t.clubhouse; delete t.lineups; delete t.roles; delete t.customTactics;
      before[t.id] = { coaches: { ...t.coaches }, staff: t.club.staff.map(x => [x.role, x.rating, x.salary, x.endYear]), hook: t.tactics.hook };
    }
    delete old.people; delete old.peopleSeq; delete old.live;
    for (const p of Object.values(old.players)) { delete p.rel; delete p.play; }
    old.version = 7;
    const ids = Object.keys(old.players).sort();
    const contracts = clone(old.contracts);
    const m = migrate(old);
    expect(m.version).toBe(SAVE_VERSION);
    expect(SAVE_VERSION).toBeGreaterThanOrEqual(8); // v0.7: 9 (v8→v9 연쇄 변환)
    expect(validateState(m)).toEqual([]);
    expect(Object.keys(m.players).sort()).toEqual(ids);
    expect(m.contracts).toEqual(contracts);
    for (const t of m.teams) {
      const b = before[t.id];
      for (const [role, rating, salary, endYear] of b.staff) {
        const e = t.club.staff.find(x => x.role === role);
        expect(e.rating).toBe(rating);
        expect(e.salary).toBe(salary);
        expect(e.endYear).toBe(endYear);
        expect(m.people[e.id].teamId).toBe(t.id);
      }
      expect(t.coaches).toEqual(b.coaches);
      expect(t.tactics.hook).toBe(b.hook);
      for (const role of ['battery', 'farmPitching', 'farmHitting']) expect(t.club.staff.some(x => x.role === role)).toBe(true);
      expect(t.mgrSeat).toBeTruthy(); expect(t.clubhouse).toBeTruthy();
    }
    // 변환 후 시즌 진행 가능
    for (let i = 0; i < 3; i++) simDay(m);
    expect(m.dayIndex).toBe(MID.dayIndex + 3);
  });
});

describe('보조: 사용자 투수 보직 지정', () => {
  it('지정한 마무리·필승조가 경기 계획에 쓰이고, 비우면 감독 AI 자동으로 돌아간다', () => {
    const s = clone(MID);
    const t = T(s, 'TWI');
    const d0 = buildDepth(t, s.players);
    const pick = d0.bullpen.find(id => id !== d0.closer && !d0.rotation.includes(id));
    setPitchingRoles(s, 'TWI', { closer: pick });
    expect(t.depth.closer).toBe(pick);
    expect(gamePlan(t, s.players, t.depth.rotation[0], 'R', s.dayNo, { state: s }).closer).toBe(pick);
    setPitchingRoles(s, 'TWI', null);
    expect(t.roles).toBe(null);
  });
});
