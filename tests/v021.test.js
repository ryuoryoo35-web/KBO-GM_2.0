// v0.2.1: 장기 득점 추세 · 피로 회복 · 세이브/블론세이브 규칙 · 대타 · 대주자 · 히트앤런
import { describe, it, expect, vi } from 'vitest';
// 6시즌 장기 시뮬레이션은 기온을 22℃로 고정해 측정한다(월별 기온에 따른 비거리 변화를 빼고 피로 누적만 확인).
// 난수 소비는 그대로라 다른 경기 흐름은 바뀌지 않는다. 다른 테스트는 실제 월별 기온 그대로.
const weatherCtl = vi.hoisted(() => ({ neutralTemp: false }));
vi.mock('../src/engines/match.js', async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, makeWeather: (rng, stadium, month) => actual.makeWeather(rng, stadium, weatherCtl.neutralTemp ? 0 : month) };
});
import { createRng } from '../src/core/rng.js';
import { createNewGame } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason, dailyRecovery } from '../src/core/season.js';
import { leagueTotals } from '../src/core/league-report.js';
import { simulateGame, makeWeather } from '../src/engines/match.js';
import { gamePlan, pickStarter } from '../src/engines/ai.js';
import { getStadium } from '../src/data/stadiums.js';
import { isSaveSituation } from '../src/engines/rules.js';
import { paFromParts } from '../src/core/stats.js';

// ---------- 공통: 경기 추적 ----------
function tracedGames(n, seed0) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const seed = seed0 + i;
    const state = createNewGame({ seed });
    const rng = createRng(seed * 13 + 1);
    const [h, a] = [state.teams[i % 10], state.teams[(i + 3) % 10]];
    const spH = pickStarter(h, state.players, 0), spA = pickStarter(a, state.players, 0);
    const st = getStadium(h.stadium);
    const box = simulateGame({
      home: gamePlan(h, state.players, spH, state.players[spA].throws, 0),
      away: gamePlan(a, state.players, spA, state.players[spH].throws, 0),
      players: state.players, rng, stadium: st, weather: makeWeather(rng, st, 6), trace: true, log: false
    });
    out.push({ state, box });
  }
  return out;
}
const GAMES = tracedGames(150, 9000);
const sideOf = (box, top) => (top ? box.away : box.home); // 공격 팀

describe('장기 시뮬레이션 안정성 (6시즌)', () => {
  weatherCtl.neutralTemp = true; // 기온 고정(월 정보 없음 → 기준 기온 22℃)
  const s = createNewGame({ seed: 314, userTeamId: 'TWI' });
  const seasons = [];
  for (let y = 0; y < 6; y++) {
    const thirds = [[0, 0], [0, 0], [0, 0]];
    const n = s.schedule.length;
    while (s.phase === 'regular') {
      const k = Math.min(2, Math.floor((s.dayIndex / n) * 3));
      const before = new Set(Object.keys(s.boxes));
      simDay(s);
      for (const [id, b] of Object.entries(s.boxes)) if (!before.has(id)) { thirds[k][0] += b.home.runs + b.away.runs; thirds[k][1] += 2; }
    }
    const first = Object.values(s.players).filter(p => !p.retired && p.squad === '1군');
    const m = (arr, f) => arr.reduce((a, p) => a + f(p), 0) / arr.length;
    seasons.push({
      runs: leagueTotals(s).runsPerTeamGame, thirds: thirds.map(([r, g]) => r / g),
      hitOvr: m(first.filter(p => !p.isPitcher), p => p.ovr), pitOvr: m(first.filter(p => p.isPitcher), p => p.ovr),
      stuff: m(first.filter(p => p.isPitcher), p => p.pitch.stuff), contact: m(first.filter(p => !p.isPitcher), p => p.bat.contact)
    });
    let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
    if (y < 5) startNextSeason(s);
  }
  weatherCtl.neutralTemp = false;
  it('시즌 내 초반·중반·후반 득점 차이가 작다 (피로 누적으로 후반에 득점이 오르지 않음)', () => {
    // 한 시즌 구간(약 480 팀·경기)의 표본 오차를 감안해 개별 시즌은 0.75점, 6시즌 평균 차이는 0.3점 이내
    for (const x of seasons) {
      expect(Math.abs(x.thirds[2] - x.thirds[0])).toBeLessThan(0.75);
      expect(Math.abs(x.thirds[1] - x.thirds[0])).toBeLessThan(0.75);
    }
    const avgDiff = seasons.reduce((a, x) => a + (x.thirds[2] - x.thirds[0]), 0) / seasons.length;
    expect(Math.abs(avgDiff)).toBeLessThan(0.3);
  });
  it('시즌이 지나도 리그 득점이 한 방향으로 계속 오르지 않는다', () => {
    const early = (seasons[0].runs + seasons[1].runs + seasons[2].runs) / 3;
    const late = (seasons[3].runs + seasons[4].runs + seasons[5].runs) / 3;
    expect(Math.abs(late - early)).toBeLessThan(0.35);
  });
  it('1군 평균 능력치가 누적 상승·하락하지 않고, 타자와 투수가 같이 움직인다', () => {
    const d = k => seasons[5][k] - seasons[0][k];
    expect(Math.abs(d('hitOvr'))).toBeLessThan(2.5);
    expect(Math.abs(d('pitOvr'))).toBeLessThan(2.5);
    expect(Math.abs(d('stuff') - d('contact'))).toBeLessThan(3); // 투수력만 따로 무너지지 않음
  });
});

describe('피로 회복', () => {
  it('선발 100구 후 다음 등판(5일 휴식) 전까지 피로가 대부분 회복', () => {
    const s = createNewGame({ seed: 5 });
    const sp = Object.values(s.players).find(p => p.pos === 'SP');
    sp.pitch.stamina = 55; sp.recovery = 55; // 평균 체력·회복력 선발
    sp.fatigue = 60; // 100구 × 0.6
    for (let d = 0; d < 5; d++) dailyRecovery(s, null);
    expect(sp.fatigue).toBeLessThanOrEqual(15);
  });
  it('구원투수 피로는 매일 회복되고 0 아래로 내려가지 않음', () => {
    const s = createNewGame({ seed: 6 });
    const rp = Object.values(s.players).find(p => p.pos === 'RP');
    rp.fatigue = 30;
    dailyRecovery(s, null); expect(rp.fatigue).toBeLessThan(30);
    for (let d = 0; d < 10; d++) dailyRecovery(s, null);
    expect(rp.fatigue).toBe(0);
  });
  it('한 시즌 동안 1군 투수 평균 피로가 계속 쌓이지 않는다', () => {
    const s = createNewGame({ seed: 8 });
    const avgFat = () => { const ps = Object.values(s.players).filter(p => p.isPitcher && p.squad === '1군'); return ps.reduce((a, p) => a + (p.fatigue || 0), 0) / ps.length; };
    const samples = [];
    while (s.phase === 'regular') { simDay(s); if (s.dayIndex % 20 === 0) samples.push(avgFat()); }
    expect(Math.max(...samples)).toBeLessThan(35);
    expect(samples[samples.length - 1] - samples[1]).toBeLessThan(8);
  });
});

describe('세이브 상황과 블론세이브 기록 조건 (공식 규칙)', () => {
  it('세이브 상황: 3점 이내 리드, 또는 동점 주자가 누상·타석·대기 타석', () => {
    expect(isSaveSituation(3, 0)).toBe(true);
    expect(isSaveSituation(4, 1)).toBe(false);
    expect(isSaveSituation(4, 2)).toBe(true);  // 주자 2명 + 타자 + 대기 타자
    expect(isSaveSituation(5, 3)).toBe(true);
    expect(isSaveSituation(6, 3)).toBe(false);
    expect(isSaveSituation(0, 3)).toBe(false); // 동점은 세이브 상황 아님
  });
  it('블론세이브는 세이브 상황에서 등판한 구원투수가 재임 중 동점·역전을 허용한 경우에만', () => {
    let bs = 0, missing = 0;
    for (const { box } of GAMES) for (const side of [box.home, box.away]) {
      const defendingTop = side === box.home; // 홈 팀은 초 공격 때 수비
      for (const p of side.pitchers) {
        const ent = p.ent;
        const tenure = box.pas.filter(pa => pa.pit === p.id && pa.top === defendingTop);
        const lostLead = tenure.some(pa => { const [aw, hm] = pa.after.score; return (side === box.home ? hm - aw : aw - hm) <= 0; });
        const saveSit = !p.gs && ent && isSaveSituation(ent[1], ent[2]);
        if (p.bs) {
          bs++;
          expect(p.gs).toBe(0);
          expect(saveSit).toBe(true);
          expect(lostLead).toBe(true);
          expect(p.sv).toBe(0);
        } else if (saveSit && lostLead) missing++;
      }
    }
    expect(bs).toBeGreaterThan(10);
    expect(missing).toBe(0); // 조건을 만족하면 빠짐없이 기록
  });
  it('세이브는 승리 팀의 마지막 투수(승리투수 아님)만, 경기당 최대 1개', () => {
    for (const { box } of GAMES) {
      if (box.tie) continue;
      const ws = box.home.runs > box.away.runs ? box.home : box.away;
      const all = [...box.home.pitchers, ...box.away.pitchers];
      const sv = all.filter(p => p.sv);
      expect(sv.length).toBeLessThanOrEqual(1);
      if (sv.length) { expect(ws.pitchers[ws.pitchers.length - 1]).toBe(sv[0]); expect(sv[0].w).toBe(0); expect(sv[0].gs).toBe(0); }
    }
  });
});

describe('대타·대주자', () => {
  const subs = GAMES.flatMap(({ box }) => [box.home, box.away].flatMap(side => side.subs.map(x => ({ ...x, box, side }))));
  const ph = subs.filter(x => x.type === 'PH'), pr = subs.filter(x => x.type === 'PR');
  it('대타·대주자가 실제 경기에서 발생한다', () => {
    expect(ph.length).toBeGreaterThan(15);
    expect(pr.length).toBeGreaterThan(10);
  });
  it('교체 선수 기록: 새 타자 줄(대타/대주자 표시)이 같은 타순에 추가되고, 기록이 각자 분리', () => {
    for (const x of subs) {
      const inLine = x.side.batters.find(l => l.id === x.in);
      const outLine = x.side.batters.find(l => l.id === x.out);
      expect(inLine).toBeTruthy(); expect(outLine).toBeTruthy();
      expect(inLine.order).toBe(x.order);
      expect(inLine[x.type === 'PH' ? 'ph' : 'pr']).toBe(1);
      expect(x.side.batters.indexOf(inLine)).toBeGreaterThan(x.side.batters.indexOf(outLine));
    }
    // 대타는 대부분 바로 타석에 선다(그 직전 견제사·도루사로 이닝이 끝난 경우만 예외)
    expect(ph.filter(x => x.side.batters.find(l => l.id === x.in).pa >= 1).length / ph.length).toBeGreaterThan(0.9);
  });
  it('교체되어 나간 선수는 다시 출전하지 않는다 (타석·주자·재투입 없음)', () => {
    for (const { box } of GAMES) for (const side of [box.home, box.away]) {
      const ins = side.subs.map(x => x.in);
      expect(new Set(ins).size).toBe(ins.length);
      const outSoFar = new Set();
      for (const x of side.subs) {
        expect(outSoFar.has(x.in)).toBe(false); // 이미 교체되어 나간 선수의 재투입 없음 (대타를 다시 대주자로 바꾸는 것은 허용)
        outSoFar.add(x.out);
        const top = side === box.away;
        const idx = box.pas.findIndex(pa => pa.top === top && pa.inn === x.inn && (pa.bat === x.in || pa.bases.includes(x.in)));
        if (idx < 0) continue;
        for (const pa of box.pas.slice(idx)) {
          if (pa.top !== top) continue;
          expect(pa.bat).not.toBe(x.out);
          expect(pa.after.bases.includes(x.out)).toBe(false);
        }
      }
    }
  });
  it('대주자는 원래 주자의 자리(루)를 이어받고 득점은 대주자에게 기록', () => {
    for (const x of pr) {
      const pa = x.box.pas.find(p => (p.mid || []).some(m => m.type === 'PR' && m.in === x.in));
      expect(pa).toBeTruthy();
      const m = pa.mid.find(m => m.type === 'PR');
      expect(pa.bases[m.base - 1]).toBe(x.in);
      expect(pa.bases.includes(x.out)).toBe(false);
    }
    const team = (box, side) => side.batters.reduce((a, l) => a + l.r, 0);
    for (const { box } of GAMES) for (const side of [box.home, box.away]) {
      expect(team(box, side)).toBe(side.runs);
      for (const l of side.batters) expect(l.pa).toBe(paFromParts(l));
    }
  });
  it('교체 후 수비 위치: 9개 자리(지명타자 포함)에 한 명씩, 교체 선수가 그 자리를 맡음', () => {
    for (const { box } of GAMES) for (const side of [box.home, box.away]) {
      const ids = side.lineup.map(l => l.id);
      expect(new Set(ids).size).toBe(9);
      expect(new Set(side.lineup.map(l => l.pos)).size).toBe(9);
      for (const l of side.lineup) if (l.pos !== 'DH') expect(side.defense[l.pos]).toBe(l.id);
      // v0.6: 대수비(dsubs 의 DEF)도 같은 타순 자리를 이어받으므로 함께 확인
      const all = [...side.subs, ...(side.dsubs || []).filter(d => d.type === 'DEF')].sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
      for (const x of all) {
        const later = all.filter(y => y.order === x.order).pop();
        if (later === x) expect(side.lineup[x.order - 1].id).toBe(x.in);
      }
      expect(side.defense.C).toBeTruthy();
    }
  });
});

describe('히트앤런', () => {
  const tagged = GAMES.flatMap(({ box }) => box.pas.filter(pa => pa.hnr));
  const totals = GAMES.reduce((t, { box }) => { for (const s of [box.home, box.away]) for (const [k, v] of Object.entries(s.hnr)) t[k] = (t[k] || 0) + v; return t; }, {});
  it('시도 수 = 결과 합, 결과가 모두 구분되어 기록', () => {
    expect(totals.att).toBeGreaterThan(20);
    const sum = ['advance', 'hit', 'doubled', 'ksCs', 'cs', 'sb', 'foul', 'other'].reduce((a, k) => a + totals[k], 0);
    expect(sum).toBe(totals.att);
    for (const k of ['advance', 'hit', 'cs', 'sb', 'foul']) expect(totals[k]).toBeGreaterThan(0);
  });
  it('작전 시작 조건: 1루 주자 있고 2루 비어 있으며 2아웃 전', () => {
    for (const pa of tagged) { expect(pa.bases[0] || (pa.mid || []).some(m => m.hnr)).toBeTruthy(); expect(pa.outs).toBeLessThan(2); }
  });
  it('성공 진루: 땅볼 아웃이어도 병살 없이 주자 2루', () => {
    for (const pa of tagged.filter(p => p.hnr === 'advance' && p.res === 'go')) {
      expect(pa.after.outs - pa.outs).toBe(1);
      if (pa.after.outs < 3) expect(pa.after.bases[1]).toBe(pa.bases[0]);
    }
    expect(tagged.some(p => p.res === 'gidp' && ['advance', 'hit', 'doubled'].includes(p.hnr))).toBe(false);
  });
  it('안타: 안타 결과 / 귀루 실패: 타구가 잡히고 주자까지 아웃(2아웃 추가)', () => {
    for (const pa of tagged.filter(p => p.hnr === 'hit')) expect(['1b', '2b', '3b', 'hr']).toContain(pa.res);
    for (const pa of tagged.filter(p => p.hnr === 'doubled')) {
      expect(['fo', 'lo', 'po']).toContain(pa.res);
      expect(pa.after.outs - pa.outs).toBeGreaterThanOrEqual(2);
      expect(pa.mid.some(m => m.type === 'OOB' && m.hnr)).toBe(true);
    }
  });
  it('헛스윙·볼: 주자 도루 판정(성공 SB / 실패 CS), 삼진+도루사는 아웃 2개', () => {
    for (const pa of tagged.filter(p => p.hnr === 'cs' || p.hnr === 'ksCs')) expect(pa.mid.some(m => m.type === 'CS' && m.hnr)).toBe(true);
    for (const pa of tagged.filter(p => p.hnr === 'sb')) expect(pa.mid.some(m => m.type === 'SB' && m.hnr)).toBe(true);
    for (const pa of tagged.filter(p => p.hnr === 'ksCs')) { expect(['kl', 'ks']).toContain(pa.res); expect(pa.after.outs - pa.outs).toBe(2); }
  });
  it('일반 타석과 구분: 작전이 없던 타석에는 히트앤런 표시가 없다', () => {
    const plain = GAMES.flatMap(({ box }) => box.pas.filter(pa => !pa.hnr));
    for (const pa of plain) expect((pa.mid || []).some(m => m.hnr)).toBe(false);
  });
});

describe('감독 투수 운용 성향', () => {
  function run(hook, n = 160) {
    let spOuts = 0, pitchers = 0, games = 0;
    for (let i = 0; i < n; i++) {
      const state = createNewGame({ seed: 700 + i });
      for (const t of state.teams) t.tactics.hook = hook;
      const rng = createRng(i * 31 + 5);
      const [h, a] = [state.teams[i % 10], state.teams[(i + 4) % 10]];
      const spH = pickStarter(h, state.players, 0), spA = pickStarter(a, state.players, 0);
      const st = getStadium(h.stadium);
      const box = simulateGame({ home: gamePlan(h, state.players, spH, state.players[spA].throws, 0), away: gamePlan(a, state.players, spA, state.players[spH].throws, 0), players: state.players, rng, stadium: st, weather: makeWeather(rng, st, 6), log: false });
      for (const side of [box.home, box.away]) { spOuts += side.pitchers[0].outs; pitchers += side.pitchers.length; games++; }
    }
    return { spIP: spOuts / games / 3, pitchers: pitchers / games };
  }
  const trust = run(20), quick = run(80);
  it('선발 신뢰형은 선발이 더 길게 던지고, 빠른 교체형은 더 많은 투수를 쓴다', () => {
    expect(trust.spIP).toBeGreaterThan(quick.spIP + 0.3);
    expect(quick.pitchers).toBeGreaterThan(trust.pitchers + 0.7);
  });
  it('구단마다 성향이 다르게 생성되고, 라벨이 붙는다', async () => {
    const { pitchingStyle } = await import('../src/engines/ai.js');
    const s = createNewGame({ seed: 77 });
    const hooks = s.teams.map(t => t.tactics.hook);
    expect(new Set(hooks).size).toBeGreaterThan(4);
    for (const h of hooks) { expect(h).toBeGreaterThanOrEqual(10); expect(h).toBeLessThanOrEqual(90); }
    expect(pitchingStyle(20).label).toBe('선발 신뢰형');
    expect(pitchingStyle(80).label).toBe('빠른 교체형');
    expect(pitchingStyle(50).label).toBe('균형형');
  });
  it('기존(v2) 세이브: 모든 구단 50이던 성향을 구단별 값으로 변환', async () => {
    const { migrate } = await import('../src/storage/migration.js');
    const s = JSON.parse(JSON.stringify(createNewGame({ seed: 78 })));
    s.version = 2; for (const t of s.teams) t.tactics.hook = 50;
    const m = migrate(s);
    expect(m.version).toBeGreaterThanOrEqual(3); // v0.3부터는 이어서 v4까지 변환
    expect(new Set(m.teams.map(t => t.tactics.hook)).size).toBeGreaterThan(3);
  });
});
