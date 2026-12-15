// v0.7: 리그 역사·기록 영구 보관 — 이적·계약 역사, 연도별 기록실, 명예의 전당, 은퇴 데이터 압축, 세이브 변환(v8 → v9)
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import { createNewGame, SAVE_VERSION } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../src/core/season.js';
import { finishOffseason } from '../src/core/front-office.js';
import { saveGame, loadGame, serialize, exportState, importState } from '../src/storage/save.js';
import { packState, unpackState } from '../src/storage/pack.js';
import { migrate, validateState } from '../src/storage/migration.js';
import {
  ensureHistory, recordMove, yearlyRecords, teamTitleCounts, playerAwardHistory, managerHistory,
  hofScore, hofVote, compactArchive, careerTotals, HOF_RULES
} from '../src/core/league-history.js';
import { render as renderHistory } from '../src/ui/history.js';

const clone = o => JSON.parse(JSON.stringify(o));

function playSeason(s) {
  while (s.phase === 'regular') simDay(s);
  let g = 0;
  while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
}

const YEARS = 6;
let S;          // 6시즌 진행 후(오프시즌 → 다음 시즌 시작)
let SNAP = [];  // 각 시즌 직후 history 스냅샷(시즌 수·이적 기록 수)
let FIRST_MOVES; // 첫 오프시즌 이적 기록
beforeAll(() => {
  S = createNewGame({ seed: 707, userTeamId: 'TWI' });
  for (let y = 0; y < YEARS; y++) {
    playSeason(S);
    finishOffseason(S);
    if (y === 0) FIRST_MOVES = clone(S.history.moves);
    startNextSeason(S);
    SNAP.push({ year: S.year, seasons: S.history.seasons.length, moves: S.history.moves.length });
  }
}, 600000);

describe('1. 이적·계약 역사(영구)', () => {
  it('FA·외국인·트레이드가 기록되고, 이후 시즌에도 그대로 남는다(활동 로그 3,000건 제한과 무관)', () => {
    const kinds = new Set(S.history.moves.map(m => m.kind));
    expect(kinds.has('fa')).toBe(true);
    expect(kinds.has('foreign')).toBe(true);
    expect(FIRST_MOVES.length).toBeGreaterThan(0);
    // 첫 오프시즌 기록이 6시즌 뒤에도 똑같이 남아 있다
    expect(S.history.moves.slice(0, FIRST_MOVES.length)).toEqual(FIRST_MOVES);
    for (let i = 1; i < SNAP.length; i++) expect(SNAP[i].moves).toBeGreaterThanOrEqual(SNAP[i - 1].moves);
    // 활동 로그는 잘려도 이적 기록의 가장 오래된 연도는 게임 첫 해
    expect(S.history.moves[0].year).toBe(S.history.seasons[0].year);
    for (const m of S.history.moves) {
      expect(m.id).toMatch(/^M\d+$/);
      if (m.kind !== 'trade') { expect(m.player.name).toBeTruthy(); expect(m.total).toBeGreaterThanOrEqual(0); }
    }
  });
  it('자유계약·다년 재계약은 대형 계약일 때만, 트레이드는 모두 기록하고 대형 여부를 판정한다', () => {
    const s = clone(S);
    const pid = s.teams[0].roster[0];
    const n = s.history.moves.length;
    expect(recordMove(s, 'extension', { pid, teamId: s.teams[0].id, years: 2, total: 50000 })).toBeNull();
    expect(recordMove(s, 'free', { pid, teamId: s.teams[0].id, years: 1, total: 3000 })).toBeNull();
    const big = recordMove(s, 'extension', { pid, teamId: s.teams[0].id, years: 4, total: 120000, aav: 30000 });
    expect(big.big).toBe(true);
    expect(big.player.name).toBe(s.players[pid].name);
    const [a, b] = s.teams;
    const small = recordMove(s, 'trade', { teamId: a.id, otherTeamId: b.id, aGives: [], bGives: [] });
    expect(small.big).toBe(false);
    const star = Object.values(s.players).find(p => !p.retired && p.ovr >= 65);
    const bigT = recordMove(s, 'trade', { teamId: a.id, otherTeamId: b.id, aGives: [star.id], bGives: [] });
    expect(bigT.big).toBe(true);
    expect(bigT.aGives[0]).toMatchObject({ id: star.id, name: star.name, ovr: star.ovr });
    expect(s.history.moves.length).toBe(n + 3);
  });
});

describe('2. 연도별 기록실', () => {
  it('매 시즌 정규시즌 1위·한국시리즈 우승·준우승·우승 감독·MVP·신인왕이 남는다', () => {
    const rows = yearlyRecords(S);
    expect(rows.length).toBe(YEARS);
    for (const [i, r] of rows.entries()) {
      const h = S.history.seasons[i];
      expect(r.regularChampion).toBe(h.standings[0].teamId);
      expect(r.regularRecord.w).toBe(h.standings[0].w);
      expect(r.champion).toBeTruthy();
      expect(r.runnerUp).toBeTruthy();
      expect(r.runnerUp).not.toBe(r.champion);
      expect(r.champManager?.name).toBeTruthy();
      expect(r.regManager?.name).toBeTruthy();
      expect(r.mvp.name).toBeTruthy();
    }
    const c = teamTitleCounts(S);
    expect(Object.values(c).reduce((a, x) => a + x.ks, 0)).toBe(YEARS);
    expect(Object.values(c).reduce((a, x) => a + x.regular, 0)).toBe(YEARS);
  });
  it('선수 수상 경력과 감독 우승 경력이 모인다', () => {
    const ph = playerAwardHistory(S);
    expect(ph.reduce((a, e) => a + e.mvp, 0)).toBe(YEARS);
    const mh = managerHistory(S);
    expect(mh.reduce((a, m) => a + m.ks.length, 0)).toBe(YEARS);
    for (const r of yearlyRecords(S)) expect(mh.find(m => m.id === r.champManager.id)?.ks).toContain(r.year);
  });
});

describe('3. 명예의 전당', () => {
  /** 통산 기록이 뛰어난 은퇴 선수를 만든다(기록은 기존 시즌 기록을 늘린 것) */
  function legend(s, mult, retiredAgo = HOF_RULES.waitYears) {
    const p = Object.values(s.players).find(x => !x.retired && !x.isPitcher && x.career.length && !x._used);
    p._used = true;
    const base = clone(p.career[0]);
    p.career = Array.from({ length: 14 }, (_, i) => {
      const c = clone(base);
      c.year = s.year - retiredAgo - 14 + i;
      for (const k of Object.keys(c.bat)) if (typeof c.bat[k] === 'number') c.bat[k] = Math.round(Math.max(c.bat[k], 1) * mult);
      c.bat.g = 140; c.bat.pa = 600; c.bat.ab = 530; c.bat.h = Math.round(170 * mult / 4); c.bat.hr = Math.round(35 * mult / 4); c.bat.rbi = Math.round(110 * mult / 4); c.bat.r = Math.round(100 * mult / 4); c.bat.bb = 60; c.bat.hbp = 5;
      return c;
    });
    p.retired = true; p.retiredYear = s.year - retiredAgo;
    s.history.retired.push({ id: p.id, name: p.name, year: p.retiredYear, teamId: p.teamId, age: 38 });
    return p;
  }
  it('기준을 넘긴 선수는 헌액, 대기 기간 전 선수는 후보 제외, 결과는 같은 세이브면 같다', () => {
    const s = clone(S);
    ensureHistory(s);
    const great = legend(s, 4);       // 14시즌 2,380안타·490홈런급
    const tooSoon = legend(s, 4, 1);  // 은퇴 1년 → 아직 후보 아님
    expect(hofScore(s, great).score).toBeGreaterThan(HOF_RULES.center);
    const s2 = clone(s);
    const r1 = hofVote(s);
    const r2 = hofVote(s2);
    expect(r1).toEqual(r2);
    const g = r1.find(x => x.id === great.id);
    expect(g.pct).toBeGreaterThanOrEqual(HOF_RULES.induct);
    expect(g.inducted).toBe(true);
    expect(s.history.hof.members.some(m => m.id === great.id && m.year === s.year)).toBe(true);
    expect(s.players[great.id].hof.year).toBe(s.year);
    expect(r1.some(x => x.id === tooSoon.id)).toBe(false);
    // 같은 해 두 번 투표하지 않는다
    expect(hofVote(s)).toBe(r1);
  });
  it('득표율이 낮으면 후보에서 빠지고, 후보는 최대 10회까지만 남는다', () => {
    const s = clone(S);
    ensureHistory(s);
    const mid = legend(s, 2.3);
    let dropped = false, ballots = 0;
    for (let i = 0; i < 12 && !dropped; i++) {
      const r = hofVote(s).find(x => x.id === mid.id);
      if (!r) break;
      ballots++;
      if (r.inducted) break;
      if (r.dropped) dropped = true;
      s.year++;
    }
    expect(ballots).toBeLessThanOrEqual(HOF_RULES.ballotYears);
    expect(s.history.hof.ballot[mid.id]).toBeUndefined();
  });
  it('감독 부문: 은퇴한 감독은 우승 경력이 많으면 헌액된다', () => {
    const s = clone(S);
    ensureHistory(s);
    const m = Object.values(s.people).find(p => p.career.some(c => c.role === 'manager' && c.w != null));
    const rec = m.career.find(c => c.role === 'manager' && c.w != null);
    m.career = Array.from({ length: 12 }, (_, i) => ({ ...rec, year: s.year - 13 + i, w: 85, l: 57, champ: i % 2 === 0, rank: i % 3 === 0 ? 1 : 2, ps: true }));
    m.status = 'retired'; m.retiredYear = s.year - 1;
    const r = hofVote(s).find(x => x.id === m.id);
    expect(r.kind).toBe('manager');
    expect(r.inducted).toBe(true);
    expect(s.history.hof.members.find(x => x.id === m.id).kind).toBe('manager');
  });
  it('실제 6시즌 진행에서 매 시즌 투표가 기록된다', () => {
    const years = Object.keys(S.history.hof.votes).map(Number);
    expect(years.length).toBe(YEARS);
  });
});

describe('4. 은퇴 데이터 압축과 세이브', () => {
  it('은퇴 다음 시즌 압축: 통산 기록·수상·소속 이력은 그대로, 성장·컨디션 데이터만 정리된다', () => {
    const arch = Object.values(S.players).filter(p => p.archived);
    expect(arch.length).toBeGreaterThan(0);
    for (const p of arch) {
      expect(p.retired).toBe(true);
      expect(p.retiredYear).toBeLessThan(S.year);
      expect(p.devHistory).toBeUndefined();
      expect(p.training).toBeUndefined();
      expect(Array.isArray(p.career)).toBe(true);
      expect(p.ratings || p.bat).toBeTruthy();
    }
    // 압축 전후 통산 기록 동일
    const s = clone(S);
    const p = Object.values(s.players).find(x => x.retired && !x.archived && x.career.length) || Object.values(s.players).find(x => x.retired && x.career.length);
    const before = careerTotals(p);
    s.year += 1;
    compactArchive(s);
    expect(careerTotals(s.players[p.id])).toEqual(before);
    const c = Object.values(S.contracts).find(x => x.archived);
    expect(c).toBeTruthy();
    expect(c.totalValue).toBeGreaterThan(0);
    expect(typeof c.paidTotal).toBe('number');
    expect(c.status).not.toBe('active');
  });
  it('세이브 압축(packing)은 손실이 없고 저장·불러오기·내보내기 후에도 기록이 같다', async () => {
    const plain = clone(S);
    expect(unpackState(JSON.parse(JSON.stringify(packState(plain))))).toEqual(plain);
    expect(serialize(S).json.length).toBeLessThan(JSON.stringify(S).length);
    await saveGame('2', S);
    const { state } = await loadGame('2');
    expect(state.history).toEqual(clone(S.history));
    expect(state.players).toEqual(clone(S.players));
    expect(importState(exportState(S)).history).toEqual(clone(S.history));
    expect(validateState(state)).toEqual([]);
  });
  it('역대 기록 화면 8개 탭이 압축된 은퇴 선수 데이터로도 그려진다', () => {
    for (const tab of ['seasons', 'yearly', 'teams', 'awards', 'moves', 'hof', 'career', 'retired']) {
      const html = renderHistory(S, 'main', [tab]);
      expect(html).not.toMatch(/undefined|NaN/);
    }
    expect(renderHistory(S, 'main', ['moves', 'fa', 'big'])).toContain('FA 계약');
    expect(renderHistory(S, 'main', ['yearly'])).toContain(String(S.history.seasons[0].year));
  });
});

describe('5. 세이브 변환 v8 → v9', () => {
  it('v0.6 세이브는 시즌 기록 보충, 트레이드·FA 이력 복원, 은퇴 데이터 압축을 거쳐 변환된다', () => {
    const old = clone(S);
    // v0.6 형태로 되돌림
    delete old.history.moves; delete old.history.hof;
    for (const h of old.history.seasons) for (const k of ['regularChampion', 'regularRecord', 'regManager', 'champManager', 'runnerUp', 'names', 'awardTeams']) delete h[k];
    for (const p of Object.values(old.players)) { delete p.hof; }
    for (const r of old.history.retired) delete r.hofChecked;
    old.version = 8;
    const ids = Object.keys(old.players).sort();
    const careers = Object.fromEntries(Object.values(old.players).map(p => [p.id, careerTotals(p)]));
    const m = migrate(old);
    expect(m.version).toBe(SAVE_VERSION);
    expect(SAVE_VERSION).toBe(9);
    expect(validateState(m)).toEqual([]);
    expect(Object.keys(m.players).sort()).toEqual(ids);
    for (const p of Object.values(m.players)) expect(careerTotals(p)).toEqual(careers[p.id]);
    for (const [i, h] of m.history.seasons.entries()) {
      expect(h.regularChampion).toBe(h.standings[0].teamId);
      expect(h.names[h.awards.mvp]).toBe(S.history.seasons[i].names[h.awards.mvp]);
      expect(h.runnerUp).toBe(S.history.seasons[i].runnerUp);
    }
    // 트레이드는 tradeHistory 전체, FA·외국인은 활동 로그에 남아 있던 만큼 복원
    expect(m.history.moves.filter(x => x.kind === 'trade').length).toBe((S.tradeHistory || []).length);
    expect(m.history.moves.some(x => x.migrated)).toBe(true);
    expect(m.history.hof).toEqual({ members: [], ballot: {}, votes: {} });
  });
  it('이미 변환된 세이브를 다시 불러와도 기록이 바뀌지 않는다', () => {
    const once = migrate(clone(S));
    expect(once.history).toEqual(clone(S.history));
  });
});
