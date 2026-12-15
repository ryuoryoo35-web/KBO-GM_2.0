// 2차 개발: 시즌 누적·기록 공식·부상·성장·투수 운용·세이브 변환 테스트
import { describe, it, expect } from 'vitest';
import { createRng } from '../src/core/rng.js';
import { createNewGame, SAVE_VERSION } from '../src/core/game-state.js';
import { simDay, teamStats } from '../src/core/season.js';
import { avg, obp, slg, ops, era, whip, k9, bb9, ipString } from '../src/core/stats.js';
import { generatePlayer, calcOvr, PLAYER_DATA_VERSION, upgradePlayerToV2 } from '../src/engines/player.js';
import { developPlayer, MAX_DELTA } from '../src/engines/development.js';
import { INJURY_TYPES, injuryRisk, rollInjury, applyInjury, healDay, daysLeft, REINJURY_DAYS } from '../src/engines/injury.js';
import { relieverAvailable, recentUsage, pickStarter } from '../src/engines/ai.js';
import { migrate, validateState } from '../src/storage/migration.js';
import { seasonState } from './helpers.js';

describe('기록 공식 (1/3이닝 단위, 0 나누기)', () => {
  it('아웃 수로 이닝을 저장해 1/3이닝 정밀도 유지', () => {
    expect(era({ outs: 1, er: 1 })).toBeCloseTo(27, 10);       // 0.1이닝 1자책 = ERA 27.00
    expect(era({ outs: 20, er: 3 })).toBeCloseTo(3 * 27 / 20, 10); // 6.2이닝
    expect(ipString(20)).toBe('6.2');
    expect(whip({ outs: 2, h: 1, bb: 0 })).toBeCloseTo(1.5, 10);
    expect(k9({ outs: 27, so: 9 })).toBe(9);
    expect(bb9({ outs: 54, bb: 3 })).toBe(1.5);
  });
  it('분모가 0이면 NaN/Infinity 대신 안전한 값', () => {
    const z = { ab: 0, h: 0, bb: 0, hbp: 0, sf: 0, d2: 0, d3: 0, hr: 0 };
    for (const f of [avg, obp, slg, ops]) expect(Number.isFinite(f(z))).toBe(true);
    expect(whip({ outs: 0, h: 0, bb: 0 })).toBe(0);
    expect(k9({ outs: 0, so: 0 })).toBe(0);
    expect(era({ outs: 0, er: 2 })).toBe(Infinity); // 아웃 없이 자책 = 무한대(표시는 '-')
  });
});

describe('시즌 누적과 팀 기록', () => {
  const s = seasonState();
  const ts = teamStats(s);
  it('팀 타격 합계 = 소속 선수 합계, 팀 득점 = 경기 결과 합', () => {
    for (const t of s.teams) {
      const o = ts[t.id];
      const runs = Object.values(s.seasonStats).filter(x => x.teamId === t.id).reduce((a, x) => a + x.bat.r, 0);
      expect(o.bat.r).toBe(runs);
      expect(o.runs).toBe(t.record.rs);
      expect(o.bat.r).toBe(t.record.rs);
    }
  });
  it('팀 비율 기록(타율·출루율·장타율·OPS·ERA)이 유한하고 상식 범위', () => {
    for (const o of Object.values(ts)) {
      expect(o.avg).toBeGreaterThan(0.2); expect(o.avg).toBeLessThan(0.33);
      expect(o.obp).toBeGreaterThan(o.avg);
      expect(o.ops).toBeCloseTo(o.obp + o.slg, 10);
      expect(o.era).toBeGreaterThan(2); expect(o.era).toBeLessThan(7);
      expect(o.lob / o.g).toBeGreaterThan(4); expect(o.lob / o.g).toBeLessThan(10);
    }
  });
  it('리그 전체: 타자 볼넷 = 투수 볼넷, 타자 삼진 = 투수 탈삼진, 홈런 = 피홈런', () => {
    let b = { bb: 0, so: 0, hr: 0, h: 0 }, p = { bb: 0, so: 0, hr: 0, h: 0 };
    for (const x of Object.values(s.seasonStats)) for (const k of Object.keys(b)) { b[k] += x.bat[k]; p[k] += x.pit[k]; }
    expect(p).toEqual(b);
  });
  it('세이브·홀드·블론세이브가 시즌 기록에 쌓인다', () => {
    const sum = k => Object.values(s.seasonStats).reduce((a, x) => a + x.pit[k], 0);
    expect(sum('sv')).toBeGreaterThan(150);
    expect(sum('hld')).toBeGreaterThan(200);
    expect(sum('bs')).toBeGreaterThan(30);
  });
});

describe('투수 운용 (연투·휴식)', () => {
  const rp = { isPitcher: true, fatigue: 0, usage: [] };
  it('3연투 불가, 전날 30구 초과 불가, 3일 60구 초과 불가', () => {
    expect(relieverAvailable({ ...rp, usage: [{ d: 9, n: 15 }, { d: 8, n: 15 }] }, 10)).toBe(true);
    expect(relieverAvailable({ ...rp, usage: [{ d: 9, n: 15 }, { d: 8, n: 15 }, { d: 7, n: 10 }] }, 10)).toBe(false);
    expect(relieverAvailable({ ...rp, usage: [{ d: 9, n: 35 }] }, 10)).toBe(false);
    expect(relieverAvailable({ ...rp, usage: [{ d: 9, n: 25 }, { d: 7, n: 40 }] }, 10)).toBe(false);
    expect(relieverAvailable({ ...rp, fatigue: 60 }, 10)).toBe(false);
    expect(recentUsage({ usage: [{ d: 9, n: 20 }, { d: 8, n: 10 }] }, 10).consecutive).toBe(2);
  });
  it('선발은 직전 선발 후 5일 이상 쉬어야 다시 선발', () => {
    const s = createNewGame({ seed: 11 });
    const t = s.teams[0];
    const first = pickStarter(t, s.players, 20);
    s.players[first].usage = [{ d: 20, n: 98, gs: true }];
    for (let d = 21; d < 25; d++) expect(pickStarter(t, s.players, d)).not.toBe(first);
  });
  it('한 시즌 동안 투수 등판 기록이 연투 규칙을 지킨다(무리한 4연투 없음)', () => {
    const s = seasonState();
    for (const p of Object.values(s.players)) {
      if (!p.isPitcher || !p.usage) continue;
      const days = p.usage.map(u => u.d).sort((a, b) => a - b);
      for (let i = 3; i < days.length; i++) expect(days[i] - days[i - 3]).toBeGreaterThan(3);
    }
  });
});

describe('부상과 회복', () => {
  it('8개 부위 정의, 단계별 결장 범위가 오름차순', () => {
    expect(INJURY_TYPES.map(t => t.part).sort()).toEqual(['근육', '무릎', '발목', '손목', '어깨', '팔꿈치', '햄스트링', '허리'].sort());
    for (const t of INJURY_TYPES) { expect(t.ranges[0][1]).toBeLessThan(t.ranges[2][0]); }
  });
  it('위험 요인: 나이·피로·투구수·최근 출전·부상 이력·재발 기간이 위험을 높인다', () => {
    const base = { isPitcher: true, age: 27, fatigue: 0, injuryProne: 50, durability: 55, recovery: 55, injuryHistory: [] };
    const r0 = injuryRisk(base, { dayNo: 100 });
    expect(injuryRisk({ ...base, age: 36 }, { dayNo: 100 })).toBeGreaterThan(r0);
    expect(injuryRisk({ ...base, fatigue: 60 }, { dayNo: 100 })).toBeGreaterThan(r0);
    expect(injuryRisk(base, { dayNo: 100, pitches: 120 })).toBeGreaterThan(r0);
    expect(injuryRisk(base, { dayNo: 100, gamesLast7: 7 })).toBeGreaterThan(r0);
    expect(injuryRisk({ ...base, injuryHistory: [{ dayNo: 50 }] }, { dayNo: 100 })).toBeGreaterThan(r0);
    expect(injuryRisk({ ...base, reinjury: { part: '어깨', until: 110 } }, { dayNo: 100 })).toBeGreaterThan(r0);
    expect(injuryRisk({ ...base, durability: 80 }, { dayNo: 100 })).toBeLessThan(r0);
  });
  it('투수는 어깨·팔꿈치, 야수는 햄스트링·손목 부상이 상대적으로 많다', () => {
    const rng = createRng(9);
    const cnt = (isPitcher) => {
      const c = {};
      const p = { isPitcher, age: 28, fatigue: 100, injuryProne: 99, durability: 1, recovery: 1, injuryHistory: [] };
      for (let i = 0; i < 300000; i++) { const inj = rollInjury(rng, p, { workload: 6 }); if (inj) c[inj.part] = (c[inj.part] || 0) + 1; }
      return c;
    };
    const pc = cnt(true), bc = cnt(false);
    expect(pc['어깨'] + pc['팔꿈치']).toBeGreaterThan(pc['햄스트링'] + pc['손목']);
    expect(bc['햄스트링'] + bc['손목']).toBeGreaterThan(bc['어깨'] + bc['팔꿈치']);
  });
  it('치료 → 재활 → 복귀, 복귀 후 재발 위험 기간과 컨디션 제한, 이력 기록', () => {
    const p = { isPitcher: false, age: 28, recovery: 55, condition: 100, injuryHistory: [] };
    applyInjury(p, { part: '발목', name: '발목 염좌(보통)', severity: '보통', days: 20, total: 20, phase: '치료' }, { year: 2027, dayNo: 10 });
    expect(p.injuryHistory[0]).toMatchObject({ part: '발목', days: 20, dayNo: 10 });
    let day = 10, sawRehab = false;
    while (p.injury) { day += 1; expect(daysLeft(p.injury)).toBeGreaterThanOrEqual(1); healDay(p, day); if (p.injury?.phase === '재활') sawRehab = true; }
    expect(sawRehab).toBe(true);
    expect(day - 10).toBe(20);
    expect(p.reinjury).toEqual({ part: '발목', until: day + REINJURY_DAYS });
    expect(p.condition).toBeLessThanOrEqual(92);
  });
  it('회복 능력이 좋으면 빨리, 노장은 느리게 회복', () => {
    const daysToHeal = q => { const p = { ...q, injury: { days: 30, total: 30, phase: '치료' } }; let n = 0; while (p.injury) { healDay(p, n); n++; } return n; };
    expect(daysToHeal({ age: 27, recovery: 85 })).toBeLessThan(daysToHeal({ age: 27, recovery: 55 }));
    expect(daysToHeal({ age: 37, recovery: 55 })).toBeGreaterThan(daysToHeal({ age: 27, recovery: 55 }));
  });
});

describe('성장과 노화', () => {
  const avgDelta = (age, ctx = {}, n = 300, extra = {}) => {
    const rng = createRng(age * 100 + 7);
    let t = 0;
    for (let i = 0; i < n; i++) { const p = generatePlayer(rng, { pos: 'SS', age, ...extra }); t += developPlayer(rng, p, { playing: 0.8, ...ctx }).delta; }
    return t / n;
  };
  it('젊은 선수는 성장, 30대 중반 이후는 하락', () => {
    expect(avgDelta(21)).toBeGreaterThan(0.8);
    expect(avgDelta(35)).toBeLessThan(-0.8);
  });
  it('출전 시간·코치·훈련이 성장에 영향', () => {
    expect(avgDelta(21, { playing: 1 })).toBeGreaterThan(avgDelta(21, { playing: 0 }));
    const good = { hitting: 80, pitching: 80, fielding: 80, development: 80 }, bad = { hitting: 20, pitching: 20, fielding: 20, development: 20 };
    expect(avgDelta(21, { coach: good })).toBeGreaterThan(avgDelta(21, { coach: bad }));
  });
  it('장기 부상은 성장을 깎는다', () => {
    expect(avgDelta(22, { injuredDays: 90 })).toBeLessThan(avgDelta(22, { injuredDays: 0 }));
  });
  it('한 시즌 능력치 변화는 상한(MAX_DELTA) 이내 — 급격한 변화 없음', () => {
    const rng = createRng(77);
    for (let i = 0; i < 400; i++) {
      const p = generatePlayer(rng, { pos: i % 2 ? 'SP' : 'CF', age: 19 + (i % 20) });
      const before = JSON.parse(JSON.stringify(p));
      developPlayer(rng, p, { playing: 1, coach: { hitting: 80, pitching: 80, fielding: 80, development: 80 } });
      for (const grp of ['bat', 'field', 'pitch']) {
        if (!p[grp]) continue;
        for (const [k, v] of Object.entries(p[grp])) if (typeof v === 'number' && k !== 'velocity') expect(Math.abs(v - before[grp][k])).toBeLessThanOrEqual(MAX_DELTA + 0.001);
      }
      if (p.pitch) expect(Math.abs(p.pitch.velocity - before.pitch.velocity)).toBeLessThanOrEqual(4);
      expect(p.ovr).toBe(calcOvr(p));
    }
  });
  it('능력치는 0~100 범위 유지', () => {
    const rng = createRng(78);
    for (let i = 0; i < 200; i++) {
      const p = generatePlayer(rng, { pos: i % 2 ? 'RP' : '1B', age: 20, quality: 15 });
      for (let y = 0; y < 18; y++) { developPlayer(rng, p, { playing: 1 }); p.age += 1; }
      for (const grp of ['bat', 'field', 'pitch']) if (p[grp]) for (const [k, v] of Object.entries(p[grp])) if (typeof v === 'number' && k !== 'velocity' && k !== 'gbTend') { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(100); }
    }
  });
});

describe('세이브 버전 변환 1 → 2', () => {
  // v1 선수 데이터 형태로 되돌린 세이브를 만든다
  function toV1(state) {
    const s = JSON.parse(JSON.stringify(state));
    s.version = 1; delete s.dayNo;
    for (const t of s.teams) delete t.coaches;
    for (const p of Object.values(s.players)) {
      delete p.v; delete p.growth; delete p.durability; delete p.recovery; delete p.injuryHistory; delete p.heightCm; delete p.weightKg;
      p.bat.split = 5; delete p.bat.vsL; delete p.bat.vsR; delete p.bat.style; delete p.bat.direction;
      delete p.field.dpTurn; delete p.field.subPositions;
      if (p.pitch) {
        const t = p.pitch;
        t.split = 4; delete t.vsL; delete t.vsR; t.starter = t.aptSP; t.reliever = t.aptRP;
        delete t.aptSP; delete t.aptRP; delete t.aptCL; delete t.pickoff; delete t.hold;
        const KO = { FB: '직구', SL: '슬라이더', CB: '커브', CH: '체인지업', FO: '포크', OT: '싱커' };
        t.pitches = t.pitches.map(x => ({ type: KO[x.type], rating: x.power }));
      }
    }
    return s;
  }
  it('v1 세이브를 변환하면 새 필드가 채워지고 검증·경기 진행이 가능', () => {
    const v1 = toV1(createNewGame({ seed: 21 }));
    const m = migrate(v1);
    expect(m.version).toBe(SAVE_VERSION);
    expect(validateState(m)).toEqual([]);
    expect(m.dayNo).toBe(0);
    for (const t of m.teams) expect(t.coaches).toBeTruthy();
    for (const p of Object.values(m.players)) {
      expect(p.v).toBe(PLAYER_DATA_VERSION);
      expect(p.bat.vsL).toBeGreaterThan(0); expect(p.bat.split).toBeUndefined();
      if (p.pitch) {
        expect(p.pitch.pitches[0].type).toBe('FB');
        const usage = p.pitch.pitches.reduce((a, x) => a + x.usage, 0);
        expect(usage).toBeGreaterThan(99); expect(usage).toBeLessThan(101);
        for (const x of p.pitch.pitches) { expect(x.velo).toBeGreaterThan(90); expect(x.control).toBeGreaterThan(0); }
        expect(p.pitch.aptSP).toBeGreaterThan(0);
      }
      expect(Number.isFinite(p.ovr)).toBe(true);
    }
    for (let i = 0; i < 3; i++) simDay(m); // 변환된 세이브로 경기 진행
    expect(Object.keys(m.boxes).length).toBeGreaterThan(0);
  });
  it('변환은 결정적(같은 입력 → 같은 결과), v2 선수는 그대로', () => {
    const v1 = toV1(createNewGame({ seed: 22 }));
    const a = migrate(JSON.parse(JSON.stringify(v1))), b = migrate(JSON.parse(JSON.stringify(v1)));
    expect(JSON.stringify(a.players)).toBe(JSON.stringify(b.players));
    const p = generatePlayer(createRng(1), { pos: 'SP', age: 25 });
    const copy = JSON.stringify(p);
    expect(JSON.stringify(upgradePlayerToV2(p))).toBe(copy);
  });
});
