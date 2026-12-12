import { describe, it, expect } from 'vitest';
import { createRng } from '../src/core/rng.js';
import { createNewGame } from '../src/core/game-state.js';
import { simulateGame, makeWeather } from '../src/engines/match.js';
import { gamePlan, pickStarter } from '../src/engines/ai.js';
import { getStadium } from '../src/data/stadiums.js';
import { paFromParts } from '../src/core/stats.js';

function oneGame(seed, opts = {}) {
  const state = createNewGame({ seed });
  const rng = createRng(seed + 1);
  const [h, a] = state.teams;
  const spH = pickStarter(h, state.players), spA = pickStarter(a, state.players);
  const box = simulateGame({
    home: gamePlan(h, state.players, spH, state.players[spA].throws),
    away: gamePlan(a, state.players, spA, state.players[spH].throws),
    players: state.players, rng, stadium: getStadium(h.stadium), weather: makeWeather(rng, getStadium(h.stadium), 6), ...opts
  });
  return { state, box };
}

describe('경기 엔진 — 박스스코어 정합성', () => {
  const games = Array.from({ length: 60 }, (_, i) => oneGame(100 + i).box);

  it('타석 = 타수 + 볼넷 + 사구 + 희생플라이 + 희생번트', () => {
    for (const b of games) for (const s of [b.home, b.away]) for (const l of s.batters) expect(l.pa).toBe(paFromParts(l));
  });

  it('타자 득점 합 = 팀 득점 = 이닝별 득점 합', () => {
    for (const b of games) for (const s of [b.home, b.away]) {
      expect(s.batters.reduce((a, l) => a + l.r, 0)).toBe(s.runs);
      expect(s.line.reduce((a, x) => a + x, 0)).toBe(s.runs);
    }
  });

  it('투수 실점 합 = 상대 득점, 자책 ≤ 실점, 피안타 합 = 상대 안타', () => {
    for (const b of games) for (const [s, o] of [[b.home, b.away], [b.away, b.home]]) {
      expect(s.pitchers.reduce((a, p) => a + p.r, 0)).toBe(o.runs);
      for (const p of s.pitchers) expect(p.er).toBeLessThanOrEqual(p.r);
      expect(s.pitchers.reduce((a, p) => a + p.h, 0)).toBe(o.hits);
      expect(o.batters.reduce((a, l) => a + l.h, 0)).toBe(o.hits);
    }
  });

  it('투수 상대 타자 수 = 상대 타석 수, 삼진·볼넷·홈런 일치', () => {
    for (const b of games) for (const [s, o] of [[b.home, b.away], [b.away, b.home]]) {
      const sum = k => s.pitchers.reduce((a, p) => a + p[k], 0);
      const bsum = k => o.batters.reduce((a, l) => a + l[k], 0);
      expect(sum('bf')).toBe(bsum('pa'));
      expect(sum('so')).toBe(bsum('so'));
      expect(sum('bb')).toBe(bsum('bb'));
      expect(sum('hr')).toBe(bsum('hr'));
      expect(sum('hbp')).toBe(bsum('hbp'));
    }
  });

  it('수비 아웃 수: 9이닝 완료 시 27아웃 이상, 원정 공격 이닝 × 3과 일치', () => {
    for (const b of games) {
      const homeOuts = b.home.pitchers.reduce((a, p) => a + p.outs, 0);
      expect(homeOuts).toBe(b.away.line.length * 3);
      const awayOuts = b.away.pitchers.reduce((a, p) => a + p.outs, 0);
      // 홈팀 마지막 이닝은 끝내기로 3아웃 미만일 수 있음
      expect(awayOuts).toBeLessThanOrEqual(b.home.line.length * 3);
      expect(awayOuts).toBeGreaterThanOrEqual((b.home.line.length - 1) * 3);
    }
  });

  it('승리·패전 투수는 승부가 난 경기마다 정확히 1명씩, 세이브는 최대 1명', () => {
    for (const b of games) {
      const all = [...b.home.pitchers, ...b.away.pitchers];
      const w = all.filter(p => p.w).length, l = all.filter(p => p.l).length, sv = all.filter(p => p.sv).length;
      if (b.tie) { expect(w).toBe(0); expect(l).toBe(0); }
      else {
        expect(w).toBe(1); expect(l).toBe(1);
        const ws = b.winner === 'home' ? b.home : b.away;
        expect(ws.pitchers.some(p => p.w)).toBe(true);
      }
      expect(sv).toBeLessThanOrEqual(1);
    }
  });

  it('정규시즌 연장은 11회까지, 동점이면 무승부', () => {
    for (const b of games) {
      expect(b.innings).toBeLessThanOrEqual(11);
      if (b.tie) expect(b.innings).toBe(11);
      if (b.innings < 9) throw new Error('9회 이전 종료');
    }
  });

  it('같은 시드 → 같은 결과 (재현성)', () => {
    const a = oneGame(7).box, b = oneGame(7).box;
    expect(a.home.runs).toBe(b.home.runs);
    expect(a.away.runs).toBe(b.away.runs);
    expect(a.home.pitchers.map(p => p.pitches)).toEqual(b.home.pitchers.map(p => p.pitches));
  });

  it('중계 로그가 생성된다', () => {
    const b = games[0];
    expect(b.log.length).toBeGreaterThan(40);
    expect(b.log[0]).toHaveProperty('text');
  });
});
