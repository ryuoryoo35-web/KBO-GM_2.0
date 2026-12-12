// 2차 개발: 투구 단위 경기 엔진 규칙·불변식 테스트
import { describe, it, expect } from 'vitest';
import { createRng } from '../src/core/rng.js';
import { createNewGame } from '../src/core/game-state.js';
import { simulateGame, makeWeather, fatiguePenalty, carryDistance } from '../src/engines/match.js';
import { gamePlan, pickStarter } from '../src/engines/ai.js';
import { getStadium, fenceDistance } from '../src/data/stadiums.js';
import { nextCount, forceAdvance, advanceAll, homeRun, isForced, isSaveSituation, validBases } from '../src/engines/rules.js';

const R = id => ({ id });
const ids = bases => bases.map(r => (r ? r.id : null));

describe('볼카운트 규칙', () => {
  it('볼 4개 = 볼넷, 3스트라이크 = 삼진(루킹/헛스윙 구분)', () => {
    let c = { balls: 0, strikes: 0 };
    for (let i = 0; i < 3; i++) { c = nextCount(c, 'ball'); expect(c.result).toBe(null); }
    expect(nextCount(c, 'ball').result).toBe('bb');
    let k = { balls: 0, strikes: 2 };
    expect(nextCount(k, 'called').result).toBe('k_looking');
    expect(nextCount(k, 'swinging').result).toBe('k_swinging');
  });
  it('2스트라이크 이후 파울은 카운트 유지, 번트 파울은 삼진', () => {
    const c = nextCount({ balls: 1, strikes: 2 }, 'foul');
    expect(c).toEqual({ balls: 1, strikes: 2, result: null });
    expect(nextCount({ balls: 0, strikes: 1 }, 'foul').strikes).toBe(2);
    expect(nextCount({ balls: 0, strikes: 2 }, 'foulbunt').result).toBe('k_swinging');
  });
  it('사구·인플레이는 즉시 타석 종료, 알 수 없는 결과는 오류', () => {
    expect(nextCount({ balls: 0, strikes: 0 }, 'hbp').result).toBe('hbp');
    expect(nextCount({ balls: 3, strikes: 2 }, 'inplay').result).toBe('inplay');
    expect(() => nextCount({ balls: 0, strikes: 0 }, 'xxx')).toThrow();
  });
});

describe('주자 진루 규칙', () => {
  it('볼넷: 밀려나는 주자만 진루', () => {
    expect(ids(forceAdvance([null, null, null], R('b')).bases)).toEqual(['b', null, null]);
    expect(ids(forceAdvance([null, R('x'), null], R('b')).bases)).toEqual(['b', 'x', null]); // 2루 주자는 포스 아님
    expect(ids(forceAdvance([R('x'), null, R('z')], R('b')).bases)).toEqual(['b', 'x', 'z']);
    const loaded = forceAdvance([R('x'), R('y'), R('z')], R('b'));
    expect(ids(loaded.bases)).toEqual(['b', 'x', 'y']);
    expect(loaded.scored.map(r => r.id)).toEqual(['z']); // 밀어내기 1점
  });
  it('폭투/포일: 모든 주자 한 베이스', () => {
    const r = advanceAll([R('x'), null, R('z')], 1);
    expect(ids(r.bases)).toEqual([null, 'x', null]);
    expect(r.scored.map(x => x.id)).toEqual(['z']);
  });
  it('홈런: 주자 수 + 1 득점, 누상 비움', () => {
    const r = homeRun([R('x'), R('y'), R('z')], R('b'));
    expect(r.scored.length).toBe(4);
    expect(r.bases).toEqual([null, null, null]);
    expect(homeRun([null, null, null], R('b')).scored.length).toBe(1);
  });
  it('포스 판정과 루 유효성', () => {
    expect(isForced([R('a'), null, null], 1)).toBe(true);
    expect(isForced([null, R('a'), null], 2)).toBe(false);
    expect(validBases([R('a'), R('a'), null])).toBe(false);
    expect(validBases([R('a'), null, R('c')])).toBe(true);
  });
  it('세이브 상황: 1~3점 리드, 또는 동점 주자가 누상/타석/대기타석', () => {
    expect(isSaveSituation(1, 0)).toBe(true);
    expect(isSaveSituation(3, 0)).toBe(true);
    expect(isSaveSituation(4, 0)).toBe(false);
    expect(isSaveSituation(4, 2)).toBe(true);
    expect(isSaveSituation(0, 3)).toBe(false);
  });
});

describe('물리 보조 함수', () => {
  it('타구 속도가 빠를수록, 발사각 25~30°에서 멀리 간다', () => {
    expect(carryDistance(170, 28)).toBeGreaterThan(carryDistance(140, 28));
    expect(carryDistance(165, 28)).toBeGreaterThan(carryDistance(165, 5));
    expect(carryDistance(165, 28)).toBeGreaterThan(carryDistance(165, 45));
    expect(carryDistance(165, 45)).toBeGreaterThan(carryDistance(165, 60));
  });
  it('펜스 거리: 중앙이 좌우보다 길다', () => {
    const st = getStadium('JAM');
    expect(fenceDistance(st, 0)).toBeGreaterThan(fenceDistance(st, -44));
    expect(fenceDistance(st, 0)).toBeGreaterThan(fenceDistance(st, 44));
  });
  it('투구수가 한계에 가까울수록 능력 감소 폭이 커진다(점진적)', () => {
    const a = fatiguePenalty(40, 100, 0), b = fatiguePenalty(80, 100, 0), c = fatiguePenalty(110, 100, 0);
    expect(a).toBeLessThanOrEqual(b);
    expect(b).toBeLessThan(c);
    expect(c - b).toBeLessThan(20); // 급격한 단절 없음
  });
});

// ---------- 실제 경기 추적(trace) 기반 불변식 ----------
function tracedGame(seed) {
  const state = createNewGame({ seed });
  const rng = createRng(seed * 7 + 3);
  const [h, a] = state.teams;
  const spH = pickStarter(h, state.players, 0), spA = pickStarter(a, state.players, 0);
  const st = getStadium(h.stadium);
  const box = simulateGame({
    home: gamePlan(h, state.players, spH, state.players[spA].throws, 0),
    away: gamePlan(a, state.players, spA, state.players[spH].throws, 0),
    players: state.players, rng, stadium: st, weather: makeWeather(rng, st, 6), trace: true, log: false
  });
  return { state, box };
}

const GAMES = Array.from({ length: 80 }, (_, i) => tracedGame(500 + i));
const OUTS_BY_RES = { kl: 1, ks: 1, go: 1, fo: 1, lo: 1, po: 1, sf: 1, sh: 1, fc: 1, gidp: 2 };
const midOuts = pa => (pa.mid || []).filter(m => m.type === 'CS' || m.type === 'PK' || m.type === 'OOB').length;
const midRuns = pa => (pa.mid || []).reduce((a, m) => a + (m.scored ? m.scored.length : 0), 0);
const runsOf = (pa, s) => s[pa.top ? 0 : 1];
const onBase = b => b.filter(Boolean).length;
const isWalkoff = (pa, box) => !pa.top && pa.inn >= 9 && pa.after.score[1] > pa.after.score[0] && pa === box.pas[box.pas.length - 1];

describe('타석 결과 불변식 (80경기, 투구 단위 추적)', () => {
  it('모든 타석 전후로 루 상태가 유효하고 아웃은 0~3', () => {
    for (const { box } of GAMES) for (const pa of box.pas) {
      for (const b of [pa.bases, pa.after.bases]) {
        const on = b.filter(Boolean);
        expect(new Set(on).size).toBe(on.length);
      }
      expect(pa.outs).toBeGreaterThanOrEqual(0);
      expect(pa.outs).toBeLessThan(3);
      expect(pa.after.outs).toBeLessThanOrEqual(3);
      expect(pa.after.bases.includes(pa.bat) && pa.bases.includes(pa.bat)).toBe(false); // 타자가 이미 누상에 있을 수 없음
    }
  });

  it('삼진: 아웃 +1(주루 아웃 제외), 타자는 출루하지 않음', () => {
    let n = 0;
    for (const { box } of GAMES) for (const pa of box.pas) if (pa.res === 'kl' || pa.res === 'ks') {
      n++;
      expect(pa.after.outs - pa.outs).toBe(1 + midOuts(pa));
      expect(pa.after.bases.includes(pa.bat)).toBe(false);
    }
    expect(n).toBeGreaterThan(500);
  });

  it('볼넷/사구: 타자 1루, 만루면 정확히 1점', () => {
    let loaded = 0;
    for (const { box } of GAMES) for (const pa of box.pas) if (['bb', 'ibb', 'hbp'].includes(pa.res)) {
      if (pa.after.outs >= 3) continue; // 직전 도루사·견제사로 이닝 종료된 경우는 interrupted 로 따로 처리됨
      expect(pa.after.bases[0]).toBe(pa.bat);
      expect(pa.after.outs).toBe(pa.outs + midOuts(pa));
      if (pa.bases.every(Boolean) && !(pa.mid || []).length) {
        loaded++;
        expect(runsOf(pa, pa.after.score) - runsOf(pa, pa.score)).toBe(1);
      }
    }
    expect(loaded).toBeGreaterThan(0);
  });

  it('홈런: 득점 = 타석 전(도루·폭투 반영) 주자 + 1, 누상 비움', () => {
    let n = 0;
    for (const { box } of GAMES) for (const pa of box.pas) if (pa.res === 'hr') {
      n++;
      if ((pa.mid || []).length) continue; // 타석 도중 주자 변동이 있는 경우는 제외
      expect(runsOf(pa, pa.after.score) - runsOf(pa, pa.score)).toBe(onBase(pa.bases) + 1);
      expect(pa.after.bases).toEqual([null, null, null]);
      expect(pa.bb.dist).toBeGreaterThan(90);
    }
    expect(n).toBeGreaterThan(50);
  });

  it('병살: 아웃 +2, 1루 주자가 있던 상황에서만 발생', () => {
    let n = 0;
    for (const { box } of GAMES) for (const pa of box.pas) if (pa.res === 'gidp') {
      n++;
      expect(pa.outs).toBeLessThan(2);
      expect(pa.after.outs - pa.outs).toBe(2 + midOuts(pa));
      expect(pa.after.bases.includes(pa.bat)).toBe(false);
    }
    expect(n).toBeGreaterThan(30);
  });

  it('범타 아웃 결과는 정해진 아웃 수만큼 증가', () => {
    for (const { box } of GAMES) for (const pa of box.pas) if (OUTS_BY_RES[pa.res] && pa.res !== 'gidp') {
      expect(pa.after.outs - pa.outs).toBe(OUTS_BY_RES[pa.res] + midOuts(pa));
    }
  });

  it('안타: 타자가 해당 루 이상에 도달(또는 추가 진루 중 아웃), 득점은 누상 주자 수 이하', () => {
    const minBase = { '1b': 0, '2b': 1, '3b': 2 };
    for (const { box } of GAMES) for (const pa of box.pas) if (pa.res in minBase) {
      const where = pa.after.bases.indexOf(pa.bat);
      const out = (pa.mid || []).some(m => m.type === 'OOB' && m.runner === pa.bat);
      const scored = !out && where < 0;
      if (!out && !scored) expect(where).toBeGreaterThanOrEqual(minBase[pa.res]);
      if (!isWalkoff(pa, box)) expect(runsOf(pa, pa.after.score) - runsOf(pa, pa.score)).toBeLessThanOrEqual(onBase(pa.bases) + 1 + midRuns(pa));
    }
  });

  it('하프이닝마다: 완료 타석 수 = 득점 + 잔루 + 아웃', () => {
    for (const { box } of GAMES) {
      const halves = new Map();
      for (const pa of box.pas) {
        const k = `${pa.inn}${pa.top ? 'T' : 'B'}`;
        if (!halves.has(k)) halves.set(k, []);
        halves.get(k).push(pa);
      }
      let lobAway = 0, lobHome = 0;
      for (const [k, list] of halves) {
        const first = list[0], last = list[list.length - 1];
        const completed = list.filter(p => p.res !== 'interrupted').length;
        const runs = runsOf(last, last.after.score) - runsOf(first, first.score);
        const lob = onBase(last.after.bases);
        const outs = last.after.outs;
        if (last.after.outs >= 3 || isWalkoff(last, box)) {
          // 3아웃 시점의 누상 주자 = 잔루. 이닝 종료 아웃이 주자일 때 그 주자는 누상에서 제거되어 있음
          expect(completed).toBe(runs + lob + outs);
        }
        if (k.endsWith('T')) lobAway += lob; else lobHome += lob;
      }
      expect(box.away.lob).toBe(lobAway);
      expect(box.home.lob).toBe(lobHome);
    }
  });

  it('득점 경로: 이닝별 득점 합 = 추적 기록의 최종 점수', () => {
    for (const { box } of GAMES) {
      const last = box.pas[box.pas.length - 1];
      expect(last.after.score).toEqual([box.away.runs, box.home.runs]);
    }
  });
});

describe('투수 기록 분리·교체', () => {
  it('투수별 상대 타자 수(BF) = 그 투수를 상대한 완료 타석 수', () => {
    for (const { box } of GAMES) {
      const bf = {};
      for (const pa of box.pas) if (pa.res !== 'interrupted') bf[pa.pit] = (bf[pa.pit] || 0) + 1;
      for (const s of [box.home, box.away]) for (const p of s.pitchers) expect(p.bf).toBe(bf[p.id] || 0);
    }
  });
  it('투수별 아웃 합 = 상대 팀 공격 아웃 합, 선발은 1명', () => {
    for (const { box } of GAMES) for (const [s, o] of [[box.home, box.away], [box.away, box.home]]) {
      expect(s.pitchers.filter(p => p.gs).length).toBe(1);
      const outsAgainst = box.pas.filter(pa => pa.top === (s === box.home)).reduce((a, pa) => a + (pa.after.outs - pa.outs), 0);
      expect(s.pitchers.reduce((a, p) => a + p.outs, 0)).toBe(outsAgainst);
      expect(o.runs).toBe(s.pitchers.reduce((a, p) => a + p.r, 0));
    }
  });
  it('교체가 일어난 경기에서 각 투수의 기록은 독립적으로 집계(한 선수 한 줄)', () => {
    let changes = 0;
    for (const { box } of GAMES) for (const s of [box.home, box.away]) {
      const idsList = s.pitchers.map(p => p.id);
      expect(new Set(idsList).size).toBe(idsList.length);
      changes += s.pitchers.length - 1;
      for (const p of s.pitchers) {
        expect(p.kl).toBeLessThanOrEqual(p.so);
        expect(p.er).toBeLessThanOrEqual(p.r);
      }
    }
    expect(changes / (GAMES.length * 2)).toBeGreaterThan(2); // 경기당 평균 2회 이상 교체
  });
  it('승·패는 경기당 정확히 1명씩, 세이브·블론세이브는 0~1명', () => {
    for (const { box } of GAMES) {
      if (box.tie) continue;
      const all = [...box.home.pitchers, ...box.away.pitchers];
      expect(all.filter(p => p.w).length).toBe(1);
      expect(all.filter(p => p.l).length).toBe(1);
      expect(all.filter(p => p.sv).length).toBeLessThanOrEqual(1);
      for (const p of all) expect(p.sv && p.bs).toBeFalsy(); // 같은 투수가 세이브와 블론세이브를 동시에 받지 않음
    }
  });
});

describe('타자 기록', () => {
  it('타자별 타석 수 = 추적된 완료 타석 수, 삼진 ≥ 루킹 삼진', () => {
    for (const { box } of GAMES) {
      const pa = {};
      for (const x of box.pas) if (x.res !== 'interrupted') pa[x.bat] = (pa[x.bat] || 0) + 1;
      for (const s of [box.home, box.away]) for (const b of s.batters) {
        expect(b.pa).toBe(pa[b.id] || 0);
        expect(b.kl).toBeLessThanOrEqual(b.so);
        expect(b.h).toBeGreaterThanOrEqual(b.d2 + b.d3 + b.hr);
      }
    }
  });
  it('타자 결과 코드 집계 = 박스 기록', () => {
    for (const { box } of GAMES) {
      const cnt = {};
      for (const x of box.pas) { cnt[x.bat] ||= {}; cnt[x.bat][x.res] = (cnt[x.bat][x.res] || 0) + 1; }
      for (const s of [box.home, box.away]) for (const b of s.batters) {
        const c = cnt[b.id] || {};
        expect(b.hr).toBe(c.hr || 0);
        expect(b.so).toBe((c.kl || 0) + (c.ks || 0));
        expect(b.kl).toBe(c.kl || 0);
        expect(b.bb).toBe((c.bb || 0) + (c.ibb || 0));
        expect(b.gidp).toBe(c.gidp || 0);
      }
    }
  });
});
