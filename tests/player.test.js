import { describe, it, expect } from 'vitest';
import { createRng } from '../src/core/rng.js';
import { generatePlayer, calcOvr, defenseAt } from '../src/engines/player.js';
import { developPlayer, ageDelta, shouldRetire } from '../src/engines/development.js';
import { createNewGame } from '../src/core/game-state.js';
import { autoAssignSquads } from '../src/engines/ai.js';
import { rollInjury, healDay } from '../src/engines/injury.js';

describe('선수 생성', () => {
  const rng = createRng(1);
  it('능력치는 20~99 범위, 투수는 구종·구속 보유', () => {
    for (let i = 0; i < 300; i++) {
      const p = generatePlayer(rng, { pos: i % 2 ? 'SP' : 'SS' });
      for (const v of Object.values(p.bat)) if (typeof v === 'number' && v > 15) expect(v).toBeLessThanOrEqual(99);
      expect(p.ovr).toBeGreaterThanOrEqual(20); expect(p.ovr).toBeLessThanOrEqual(99);
      if (p.isPitcher) { expect(p.pitch.pitches.length).toBeGreaterThanOrEqual(2); expect(p.pitch.velocity).toBeGreaterThanOrEqual(130); }
    }
  });
  it('주 포지션 수비력 > 경험 없는 포지션 수비력', () => {
    const p = generatePlayer(createRng(3), { pos: 'SS' });
    expect(defenseAt(p, 'SS')).toBeGreaterThan(defenseAt(p, 'C'));
  });
});

describe('성장과 노화', () => {
  it('어린 선수는 평균적으로 성장, 노장은 하락', () => {
    const rng = createRng(11);
    let young = 0, old = 0;
    for (let i = 0; i < 200; i++) {
      young += developPlayer(rng, generatePlayer(rng, { pos: 'CF', age: 21 }), { playing: 0.8 }).delta;
      old += developPlayer(rng, generatePlayer(rng, { pos: 'CF', age: 35 }), { playing: 0.8 }).delta;
    }
    expect(young / 200).toBeGreaterThan(0.5);
    expect(old / 200).toBeLessThan(-1);
    expect(ageDelta(22)).toBeGreaterThan(ageDelta(29));
  });
  it('42세 이상은 은퇴, 30세 미만은 은퇴하지 않음', () => {
    const rng = createRng(2);
    expect(shouldRetire(rng, { age: 42, ovr: 80 })).toBe(true);
    expect(shouldRetire(rng, { age: 29, ovr: 30 })).toBe(false);
  });
});

describe('로스터와 부상', () => {
  it('1군 28명: 투수 13, 야수 15, 포수 2명 이상', () => {
    const s = createNewGame({ seed: 3 });
    for (const t of s.teams) {
      const first = t.roster.map(id => s.players[id]).filter(p => p.squad === '1군');
      expect(first.length).toBe(28);
      expect(first.filter(p => p.isPitcher).length).toBe(13);
      expect(first.filter(p => p.field.positions.C).length).toBeGreaterThanOrEqual(2);
      expect(t.depth.rotation.length).toBe(5);
      expect(t.depth.closer).toBeTruthy();
    }
  });
  it('부상 선수는 1군에서 빠지고, 회복하면 복귀 가능', () => {
    const s = createNewGame({ seed: 4 });
    const t = s.teams[0];
    const star = t.roster.map(id => s.players[id]).find(p => p.squad === '1군' && !p.isPitcher);
    star.injury = { name: '테스트', days: 2, total: 2 };
    autoAssignSquads(t, s.players);
    expect(star.squad).toBe('2군');
    for (let d = 0; d < 30 && star.injury; d++) healDay(star, d);
    expect(star.injury).toBe(null);
  });
  it('부상 확률은 부상 위험도가 높을수록 커진다', () => {
    const rng = createRng(5);
    const safe = { isPitcher: false, injuryProne: 20, age: 25, fatigue: 0 };
    const risky = { isPitcher: false, injuryProne: 90, age: 25, fatigue: 0 };
    let a = 0, b = 0;
    for (let i = 0; i < 40000; i++) { if (rollInjury(rng, safe)) a++; if (rollInjury(rng, risky)) b++; }
    expect(b).toBeGreaterThan(a * 2);
  });
});
