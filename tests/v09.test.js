// v0.9: 통합 안정성 — 은퇴 확률, AI 정보 비대칭(스카우팅 추정 잠재력), 재현성, 무결성 검사,
// 모기업 정산, 운영 방향 전환, 변환 전 원본 세이브 보존, 자동 운영(autoGM) 다시즌 진행
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import { createNewGame, SAVE_VERSION } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../src/core/season.js';
import { createRng } from '../src/core/rng.js';
import { retireChance, shouldRetire } from '../src/engines/development.js';
import { stableKey } from '../src/engines/player.js';
import { perceivedPotential } from '../src/engines/scouting.js';
import { humanGM } from '../src/core/control.js';
import { checkIntegrity, checkCareerMatchesSeason } from '../src/core/integrity.js';
import { closeClubSeason } from '../src/core/club.js';
import { reviewStrategy } from '../src/core/youth.js';
import { saveGame, loadGame, listBackups, deleteSlot, openDb, serialize, ORIGINAL_TAG } from '../src/storage/save.js';

const team = (s, id) => s.teams.find(t => t.id === id);
const base = (o = {}) => ({ id: 'pX', name: '테스트', heightCm: 180, bats: 'R', throws: 'R', pos: 'SS', age: 30, ovr: 55, potential: 60, ...o });

/** 한 시즌(정규시즌 + 포스트시즌) 진행 후 오프시즌 상태로 */
function playSeason(s) {
  let g = 0;
  while (s.phase === 'regular' && g++ < 400) simDay(s);
  g = 0;
  while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
}
/** 선수 id(생성 시각 포함)를 생성 순서 번호로 바꾼 상태 문자열 — 재현성 비교용 */
function canonical(s) {
  const map = new Map();
  for (const id of [...Object.keys(s.players), ...Object.keys(s.amateurs || {})]) if (!map.has(id)) map.set(id, `#${map.size}`);
  return serialize(s).json.replace(/\bp[0-9a-z]{5,}\b/g, m => map.get(m) ?? m).replace(/"(createdAt|savedAt)":"[^"]*"/g, '');
}

describe('v0.9 은퇴: 나이 하나로 자르지 않는 종합 확률', () => {
  it('42세 이상은 은퇴, 계약 중인 30세 미만은 은퇴하지 않음', () => {
    expect(retireChance(base({ age: 42, ovr: 70 }))).toBe(1);
    expect(retireChance(base({ age: 27, ovr: 35 }), { yearsLeft: 2 })).toBe(0);
  });
  it('같은 나이라도 능력·출장·계약·무소속 기간에 따라 확률이 달라진다', () => {
    const star = retireChance(base({ age: 35, ovr: 68 }), { playing: 0.9, yearsLeft: 2 });
    const bench = retireChance(base({ age: 35, ovr: 45 }), { playing: 0.1 });
    const free1 = retireChance(base({ age: 35, ovr: 45 }), { free: true, unsignedYears: 0, playing: 0 });
    const free3 = retireChance(base({ age: 35, ovr: 45 }), { free: true, unsignedYears: 2, playing: 0 });
    expect(star).toBeLessThan(bench);
    expect(bench).toBeLessThan(free1);
    expect(free1).toBeLessThan(free3);
    expect(retireChance(base({ age: 31, ovr: 60 }), { playing: 0.8 })).toBeLessThan(retireChance(base({ age: 37, ovr: 60 }), { playing: 0.8 }));
  });
  it('장기 부상은 은퇴 확률을 높이고, 결과는 같은 시드에서 같다', () => {
    const p = base({ age: 34, ovr: 55 });
    expect(retireChance({ ...p, injury: { days: 200 } })).toBeGreaterThan(retireChance(p));
    const a = [], b = [];
    const r1 = createRng(9), r2 = createRng(9);
    for (let i = 0; i < 30; i++) { a.push(shouldRetire(r1, p)); b.push(shouldRetire(r2, p)); }
    expect(a).toEqual(b);
  });
  it('성향 해시는 선수 id(생성 시각 포함)가 아니라 결정적 키를 쓴다', () => {
    expect(retireChance(base({ id: 'p1' }))).toBe(retireChance(base({ id: 'p999' })));
    expect(stableKey({ scoutSeed: 42 })).toBe(42);
  });
});

describe('v0.9 AI 정보 비대칭: 숨은 잠재력 대신 스카우팅 추정치', () => {
  let s;
  beforeAll(() => { s = createNewGame({ seed: 33, userTeamId: 'TWI' }); });
  it('추정 잠재력은 결정적이고 현재 능력 이상이며, 구단마다 다를 수 있다', () => {
    const ps = Object.values(s.players).filter(p => p.potential > p.ovr + 5).slice(0, 40);
    let differs = 0, offTruth = 0;
    for (const p of ps) {
      const a = perceivedPotential(s, 'BEA', p), b = perceivedPotential(s, 'BEA', p), c = perceivedPotential(s, 'DIN', p);
      expect(a).toBe(b);
      expect(a).toBeGreaterThanOrEqual(p.ovr);
      if (a !== c) differs++;
      if (a !== p.potential) offTruth++;
    }
    expect(differs).toBeGreaterThan(0);
    expect(offTruth).toBeGreaterThan(0);
  });
  it('autoGM 설정이면 사용자 구단도 AI 규칙으로 운영된다', () => {
    expect(humanGM(s, 'TWI')).toBe(true);
    expect(humanGM(s, 'BEA')).toBe(false);
    s.settings.autoGM = true;
    expect(humanGM(s, 'TWI')).toBe(false);
    s.settings.autoGM = false;
  });
});

describe('v0.9 무결성 검사', () => {
  it('새 게임은 문제 없음, 이중 등록·계약 불일치는 잡아낸다', () => {
    const s = createNewGame({ seed: 34, userTeamId: 'TWI' });
    expect(checkIntegrity(s)).toEqual([]);
    const id = team(s, 'BEA').roster[0];
    team(s, 'DIN').roster.push(id);
    const codes = checkIntegrity(s).map(x => x.code);
    expect(codes).toContain('multi-team');
  });
  it('은퇴 선수가 로스터에 있으면 잡아낸다', () => {
    const s = createNewGame({ seed: 35, userTeamId: 'TWI' });
    const p = s.players[team(s, 'LIO').roster[3]];
    p.retired = true; p.retiredYear = s.year;
    expect(checkIntegrity(s).map(x => x.code)).toContain('retired-on-roster');
  });
});

describe('v0.9 재정: 모기업 정산과 운영 방향 전환', () => {
  it('잉여 현금이 매출 대비 크면 초과분 일부를 회수하고, 현금이 적은 구단은 회수하지 않는다', () => {
    const s = createNewGame({ seed: 36, userTeamId: 'TWI' });
    const rich = team(s, 'BEA'), poor = team(s, 'DIN');
    rich.club.cash = 50000000; poor.club.cash = -200000;
    closeClubSeason(s);
    const hr = rich.club.history.at(-1), hp = poor.club.history.at(-1);
    expect(hr.ownerReturn).toBeGreaterThan(0);
    expect(rich.club.cash).toBeLessThan(50000000);
    expect(rich.club.cash).toBeGreaterThan(0);
    expect(hp.ownerReturn).toBe(0);
    // 손익(수입·지출)에는 들어가지 않는 자금 흐름
    expect(rich.club.books[s.year].flow.ownerReturn).toBe(hr.ownerReturn);
    expect(rich.club.books[s.year].out.ownerReturn).toBeUndefined();
  });
  it('긴축·육성 구단도 재정·성적에 따라 방향을 바꾸고, 재정 위기면 긴축으로 간다', () => {
    const s = createNewGame({ seed: 37, userTeamId: 'TWI' });
    s.history.seasons = [];
    const gia = team(s, 'GIA');
    gia.strategy = 'frugal'; gia.strategySince = s.year - 4;
    gia.club.history.push({ year: s.year - 1, income: 4000000 });
    gia.club.cash = 2000000; gia.club.loans = [];
    expect(reviewStrategy(s, gia)).toBe('balanced');
    const lan = team(s, 'LAN');
    lan.strategy = 'contend'; lan.strategySince = s.year - 4;
    lan.club.history.push({ year: s.year - 1, income: 4000000 });
    lan.club.cash = -1000000;
    expect(reviewStrategy(s, lan)).toBe('frugal');
    const din = team(s, 'DIN');
    din.strategy = 'develop'; din.strategySince = s.year - 6;
    din.club.history.push({ year: s.year - 1, income: 3000000 });
    din.club.cash = 500000;
    expect(reviewStrategy(s, din)).toBe('balanced');
    // 사용자 구단은 바꾸지 않음
    const twi = team(s, 'TWI'); twi.strategySince = s.year - 9;
    expect(reviewStrategy(s, twi)).toBe(null);
  });
});

describe('v0.9 세이브: 이전 버전 원본 보존', () => {
  it('이전 버전 세이브를 덮어써도 변환 전 원본은 자동 정리되지 않는다', async () => {
    for (const sl of ['auto', '1', '2', '3']) await deleteSlot(sl);
    const s = createNewGame({ seed: 38, userTeamId: 'TWI' });
    await saveGame('2', s);
    // 슬롯 기록의 버전을 낮춰 '이전 버전 세이브'를 흉내(내용은 현재 형식)
    const db = await openDb();
    await new Promise((res, rej) => {
      const tx = db.transaction('slots', 'readwrite');
      const st = tx.objectStore('slots');
      const g = st.get('2');
      g.onsuccess = () => { st.put({ ...g.result, version: SAVE_VERSION - 1 }); };
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
    for (let i = 0; i < 5; i++) { simDay(s); await saveGame('2', s); }
    const bs = await listBackups('2');
    const orig = bs.filter(b => b.original);
    expect(orig.length).toBe(1);
    expect(orig[0].key).toBe(`2:${ORIGINAL_TAG}${SAVE_VERSION - 1}`);
    expect(orig[0].version).toBe(SAVE_VERSION - 1);
    expect(bs.filter(b => !b.original).length).toBeLessThanOrEqual(3);
    const { state } = await loadGame('2');
    expect(state.day).toBe(s.day);
    await deleteSlot('2');
    expect(await listBackups('2')).toEqual([]);
  });
});

describe('v0.9 통합: 자동 운영 2시즌 — 무결성·기록 일치·재현성', () => {
  const run = (seed) => {
    const s = createNewGame({ seed, userTeamId: 'TWI' });
    s.settings.autoGM = true;
    const issues = [];
    const hashes = [];
    for (let y = 0; y < 2; y++) {
      playSeason(s);
      expect(s.phase).toBe('offseason');
      issues.push(...checkIntegrity(s), ...checkCareerMatchesSeason(s));
      startNextSeason(s);
      issues.push(...checkIntegrity(s));
      hashes.push(canonical(s).length + ':' + canonical(s).slice(-2000));
    }
    return { s, issues, hashes };
  };
  let A, B, C;
  beforeAll(() => { A = run(909); B = run(909); C = run(910); }, 240000);
  it('무결성 문제 없음(이중 등록·계약·순위·기록 중복 집계 등)', () => {
    expect(A.issues).toEqual([]);
    expect(C.issues).toEqual([]);
  });
  it('같은 시드는 시즌마다 같은 상태, 다른 시드는 다른 결과', () => {
    expect(A.hashes).toEqual(B.hashes);
    expect(A.s.history.seasons.map(x => x.champion)).toEqual(B.s.history.seasons.map(x => x.champion));
    expect(canonical(A.s) === canonical(C.s)).toBe(false);
  });
  it('은퇴 선수의 통산 기록은 보존되고 선수 데이터는 지워지지 않는다', () => {
    const ret = Object.values(A.s.players).filter(p => p.retired);
    expect(ret.length).toBeGreaterThan(0);
    for (const p of ret.slice(0, 50)) {
      expect(A.s.players[p.id]).toBeTruthy();
      expect(p.teamId == null || !team(A.s, p.teamId).roster.includes(p.id)).toBe(true);
    }
  });
});
