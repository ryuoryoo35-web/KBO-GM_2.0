// v0.4.1: 드래프트 대상 선수 유형 확장 — 2년제 대학 · 얼리드래프트 신청 · 아마추어 경력 필드 · 세이브 v6
import { describe, it, expect, beforeAll } from 'vitest';
import { createNewGame, SAVE_VERSION } from '../src/core/game-state.js';
import { simDay } from '../src/core/season.js';
import { createRng } from '../src/core/rng.js';
import { generateAmateur, eligibility, entryType, syncAmateurFields, careerTypeOf } from '../src/engines/amateur.js';
import { isDraftDue, startDraft, autoDraft, draftValue, signRookie, makePick, currentPick, TYPE_SHARE_CAP } from '../src/engines/draft.js';
import { faRequiredSeasons, contractOf } from '../src/engines/contracts.js';
import { migrate, validateState } from '../src/storage/migration.js';
import { DEFAULT_RULES, ruleValue } from '../src/data/league-rules.js';
import { estimate } from '../src/engines/scouting.js';

const clone = o => JSON.parse(JSON.stringify(o));
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const gen = (s, seed, level, grade) => generateAmateur(s, createRng(seed), { level, grade, year: s.year });

let PRE; // 첫 드래프트 직전
beforeAll(() => {
  const s = createNewGame({ seed: 41, userTeamId: 'TWI' });
  while (!isDraftDue(s)) simDay(s);
  PRE = s;
});

describe('1. 2년제 대학 선수 생성', () => {
  it('학년·나이·학교·경력 필드가 2년제 대학 기준으로 생성된다', () => {
    const s = createNewGame({ seed: 3 });
    const jc = Object.values(s.amateurs).filter(p => p.amateur.level === 'junior_college');
    const n = ruleValue(DEFAULT_RULES.amateur.jcPerGrade);
    expect(jc.filter(p => p.amateur.grade === 1).length).toBe(n);
    expect(jc.filter(p => p.amateur.grade === 2).length).toBe(n);
    for (const p of jc) {
      const a = p.amateur;
      expect(p.age).toBe(18 + a.grade);
      expect(a.amateurCareerType).toBe('junior_college');
      expect(a.schoolType).toBe('2년제 대학');
      expect(a.schoolName).toMatch(/전문대$/);
      expect(a.collegeEnrollmentYear).toBe(s.year - a.grade + 1);
      expect(a.collegeYearsCompleted).toBe(a.grade);
      expect(a.graduationStatus).toBe(a.grade >= 2 ? 'expected' : 'enrolled');
      expect(a.draftEntryType).toBe(a.grade >= 2 ? 'regular' : null);
      expect(a.draftEligibilityYear).toBe(s.year + Math.max(0, 2 - a.grade));
      expect(a.amateurGamesPlayed).toBeGreaterThan(0);
      expect(a.amateurCareerStats.byLevel.junior_college.g).toBe(a.amateurGamesPlayed);
    }
  });
});

describe('2. 얼리드래프트 선수 생성', () => {
  it('4년제 2·3학년 중 신청한 선수만 얼리드래프트 유형이 되고 신청 상태가 기록된다', () => {
    const s = createNewGame({ seed: 5 });
    const col = Object.values(s.amateurs).filter(p => p.amateur.level === 'college' && p.amateur.grade >= 2 && p.amateur.grade < 4);
    const applied = col.filter(p => p.amateur.applied), not = col.filter(p => !p.amateur.applied);
    expect(applied.length).toBeGreaterThan(0);
    expect(not.length).toBeGreaterThan(applied.length); // 자동 참가가 아니다
    for (const p of applied) {
      expect(p.amateur.amateurCareerType).toBe('early_draft_entry');
      expect(p.amateur.draftEntryType).toBe('early');
      expect(p.amateur.earlyApplication).toEqual({ year: s.year, status: 'applied' });
      expect(p.amateur.graduationStatus).toBe('enrolled');
      expect(p.amateur.history.some(h => h.event === '얼리 드래프트 신청')).toBe(true);
    }
    for (const p of not) {
      expect(p.amateur.amateurCareerType).toBe('four_year_college');
      expect(p.amateur.draftEntryType).toBe(null);
      expect(p.amateur.earlyApplication.status).toBe('not_applied');
    }
    // 1학년은 신청 대상이 아니다
    for (const p of Object.values(s.amateurs).filter(x => x.amateur.level === 'college' && x.amateur.grade === 1)) expect(p.amateur.earlyApplication).toBeUndefined();
  });
});

describe('3. 유형별로 서로 다른 생성 결과', () => {
  it('2년제는 고교보다 성숙(현재 능력·나이↑)하고, 4년제보다 어리며, 즉시 전력·기술형 성장 유형이 더 자주 나온다', () => {
    const s = createNewGame({ seed: 9 });
    const N = 300;
    const hs = [], jc = [], uni = [];
    for (let i = 0; i < N; i++) {
      hs.push(gen(s, 1000 + i, 'high_school', 3));
      jc.push(gen(s, 1000 + i, 'junior_college', 2));
      uni.push(gen(s, 1000 + i, 'college', 4));
    }
    expect(mean(jc.map(p => p.age))).toBeGreaterThan(mean(hs.map(p => p.age)));
    expect(mean(jc.map(p => p.age))).toBeLessThan(mean(uni.map(p => p.age)));
    expect(mean(jc.map(p => p.ovr))).toBeGreaterThan(mean(hs.map(p => p.ovr)));
    const share = (arr, keys) => arr.filter(p => keys.includes(p.devType)).length / arr.length;
    expect(share(jc, ['ready', 'technical'])).toBeGreaterThan(share(hs, ['ready', 'technical']));
    // 잠재력 폭이 다양(고정 보너스가 아님): 2년제 안에서도 성장 여유가 크게 갈린다
    const gaps = jc.map(p => p.potential - p.ovr);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeGreaterThan(8);
    expect(new Set(jc.map(p => p.devType)).size).toBeGreaterThanOrEqual(6);
  });
  it('얼리드래프트 선수는 같은 단계 스카우팅에서도 잠재력 평가 오차가 크다', () => {
    const s = clone(PRE), t = s.teams[0];
    const early = gen(s, 77, 'college', 2); early.amateur.applied = true; syncAmateurFields(s, early);
    const reg = gen(s, 77, 'college', 4);
    expect(estimate(s, t, early, 2).uncertainty).toBeGreaterThan(estimate(s, t, reg, 2).uncertainty);
  });
});

describe('4. 얼리드래프트 신청 여부가 자격에 반영', () => {
  it('신청하지 않으면 자격 없음, 신청하면 자격 있음, 학년 기준은 규칙 설정을 따른다', () => {
    const s = createNewGame({ seed: 11 });
    const p = gen(s, 5, 'college', 2);
    p.amateur.applied = false; syncAmateurFields(s, p);
    expect(eligibility(s, p)).toMatchObject({ ok: false, reason: '얼리 드래프트 미신청' });
    p.amateur.applied = true; syncAmateurFields(s, p);
    expect(eligibility(s, p)).toEqual({ ok: true, type: 'early_draft_entry' });
    expect(p.amateur.draftEntryType).toBe('early');
    expect(p.amateur.draftEligibilityYear).toBe(s.year);
    s.rules.draft.earlyEntry.collegeYears = 3; // 설정 변경: 3학년부터
    syncAmateurFields(s, p);
    expect(eligibility(s, p).ok).toBe(false);
    expect(p.amateur.draftEligibilityYear).toBe(s.year + 1);
  });
});

describe('5. 고교·4년제 자격 규칙은 그대로', () => {
  it('고교 3학년·4년제 4학년은 자동 대상, 그 아래는 대상 아님. 2년제는 2학년이면 신청 없이 대상', () => {
    const s = createNewGame({ seed: 13 });
    for (const p of Object.values(s.amateurs)) {
      const a = p.amateur, el = eligibility(s, p);
      if (a.level === 'high_school') expect(el.ok).toBe(a.grade >= 3 && !a.optOut);
      if (a.level === 'college' && a.grade < 2) expect(el.ok).toBe(false);
      if (a.level === 'college' && a.grade >= 2 && a.grade < 4) expect(el.ok).toBe(!!a.applied);
      if (a.level === 'college' && a.grade >= 4) { expect(el.ok).toBe(true); expect(el.type).toBe('four_year_college'); }
      if (a.level === 'junior_college') { expect(el.ok).toBe(a.grade >= 2); if (a.grade >= 2) expect(el.type).toBe('junior_college'); }
    }
    const hs = gen(s, 1, 'high_school', 3);
    expect(entryType(s, hs)).toBe('high_school');
    expect(hs.amateur.draftEntryType).toBe('regular');
    expect(hs.amateur.graduationStatus).toBe('expected');
  });
});

describe('6. AI가 새 유형을 지명한다', () => {
  it('2년제·얼리드래프트 선수가 실제로 지명되고, 한 구단이 한 유형만 몰아 뽑지 않는다', () => {
    const s = clone(PRE);
    // 얼리 신청자를 확실히 두기 위해 2·3학년 상위 6명을 신청 처리(신청 자체는 선수 결정이므로 테스트 준비 단계)
    const col = Object.values(s.amateurs).filter(p => p.amateur.level === 'college' && p.amateur.grade >= 2 && p.amateur.grade < 4).sort((a, b) => b.potential - a.potential);
    for (const p of col.slice(0, 6)) { p.amateur.applied = true; syncAmateurFields(s, p); }
    startDraft(s);
    autoDraft(s);
    const picks = s.draft.picks.filter(x => x.aid);
    expect(picks.filter(x => x.type === 'junior_college').length).toBeGreaterThan(0);
    expect(picks.filter(x => x.type === 'early_draft_entry').length).toBeGreaterThan(0);
    for (const t of s.teams) {
      const mine = picks.filter(x => x.teamId === t.id);
      const byType = {};
      for (const x of mine) byType[x.type] = (byType[x.type] || 0) + 1;
      expect(Math.max(...Object.values(byType)) / mine.length).toBeLessThan(0.9);
    }
    expect(TYPE_SHARE_CAP.junior_college).toBeGreaterThan(0);
  });
  it('윈나우 구단은 대학 졸업 선수를, 리빌딩 구단은 고교·얼리 선수를 상대적으로 더 높게 본다', () => {
    const s = clone(PRE);
    startDraft(s);
    const con = s.teams.find(t => t.strategy === 'contend'), reb = clone(con);
    reb.strategy = 'rebuild';
    const pool = Object.values(s.amateurs).filter(p => eligibility(s, p).ok);
    const college = pool.filter(p => ['four_year_college', 'junior_college'].includes(entryType(s, p)));
    const young = pool.filter(p => ['high_school', 'early_draft_entry'].includes(entryType(s, p)));
    const ratio = t => mean(college.map(p => draftValue(s, t, p))) / mean(young.map(p => draftValue(s, t, p)));
    expect(ratio(con)).toBeGreaterThan(ratio(reb));
  });
});

describe('7. 입단 후 경력·기록 보존', () => {
  it('2년제 선수 입단: 경력 필드·유형별 통산 기록이 남고 졸업 처리, FA 연한은 설정값을 따른다', () => {
    const s = clone(PRE);
    startDraft(s);
    const pk = currentPick(s);
    const jc = Object.values(s.amateurs).filter(p => eligibility(s, p).ok && entryType(s, p) === 'junior_college')[0];
    const before = clone(jc.amateur.amateurCareerStats);
    const games = jc.amateur.amateurGamesPlayed;
    makePick(s, pk.teamId, jc.id);
    signRookie(s, pk.teamId, jc.id, { bonus: 5000 });
    const p = s.players[jc.id];
    expect(s.amateurs[jc.id]).toBeUndefined();
    expect(p.amateur.amateurCareerType).toBe('junior_college');
    expect(p.amateur.graduationStatus).toBe('graduated');
    expect(p.amateur.amateurCareerStats).toEqual(before);
    expect(p.amateur.amateurGamesPlayed).toBe(games);
    expect(p.draft.type).toBe('junior_college');
    expect(p.education).toBe('전문대졸');
    expect(careerTypeOf(p)).toBe('junior_college');
    expect(faRequiredSeasons(s, p)).toBe(DEFAULT_RULES.fa.seasonsHighSchool); // 기본값: 고졸 연한
    s.rules.draft.juniorCollegeFaAs.value = '대졸';
    expect(faRequiredSeasons(s, p)).toBe(DEFAULT_RULES.fa.seasonsCollege);
    expect(contractOf(s, p).type).toBe('rookie');
    // 저장/불러오기 후에도 동일
    const loaded = migrate(clone(s));
    expect(loaded.players[jc.id].amateur).toEqual(p.amateur);
  });
  it('얼리드래프트 선수 입단: 중퇴(조기 진출)로 기록되고 신청 상태가 입단으로 바뀐다', () => {
    const s = clone(PRE);
    const e = Object.values(s.amateurs).find(p => p.amateur.level === 'college' && p.amateur.grade === 2);
    e.amateur.applied = true; syncAmateurFields(s, e);
    startDraft(s);
    const pk = currentPick(s);
    makePick(s, pk.teamId, e.id);
    expect(s.amateurs[e.id].amateur.earlyApplication.status).toBe('drafted');
    signRookie(s, pk.teamId, e.id, { bonus: 3000 });
    const p = s.players[e.id];
    expect(p.amateur.amateurCareerType).toBe('early_draft_entry');
    expect(p.amateur.graduationStatus).toBe('left_early');
    expect(p.amateur.earlyApplication.status).toBe('signed');
    expect(p.amateur.collegeYearsCompleted).toBe(2);
    expect(p.education).toBe('고졸');
  });
});

describe('8. 구버전(v5) 세이브 불러오기', () => {
  it('v5 세이브: 2년제 코호트·경력 필드·규칙이 추가되고 기존 선수·계약은 그대로, 시즌이 계속 진행된다', () => {
    const s = clone(PRE);
    // v5 형태로 되돌리기: 2년제 선수·새 필드·새 규칙 제거
    const NEW = ['amateurCareerType', 'schoolType', 'collegeEnrollmentYear', 'collegeYearsCompleted', 'graduationStatus', 'draftEntryType', 'draftEligibilityYear', 'amateurGamesPlayed', 'amateurCareerStats', 'earlyApplication'];
    for (const [id, p] of Object.entries(s.amateurs)) {
      if (p.amateur.level === 'junior_college') { delete s.amateurs[id]; continue; }
      for (const k of NEW) delete p.amateur[k];
    }
    for (const p of Object.values(s.players)) if (p.amateur) for (const k of NEW) delete p.amateur[k];
    delete s.rules.draft.juniorCollege; delete s.rules.draft.juniorCollegeFaAs;
    for (const k of ['jcPerGrade', 'jcRate', 'jcTransferRate']) delete s.rules.amateur[k];
    s.version = 5;
    const playerIds = Object.keys(s.players).sort();
    const contracts = clone(s.contracts);
    const out = migrate(s);
    expect(out.version).toBe(SAVE_VERSION);
    expect(SAVE_VERSION).toBe(6);
    expect(validateState(out)).toEqual([]);
    expect(Object.keys(out.players).sort()).toEqual(playerIds);
    expect(out.contracts).toEqual(contracts);
    expect(out.rules.draft.juniorCollege.years).toBe(2);
    const jc = Object.values(out.amateurs).filter(p => p.amateur.level === 'junior_college');
    expect(jc.filter(p => p.amateur.grade === 2).length).toBeGreaterThan(0);
    for (const p of Object.values(out.amateurs)) {
      expect(p.amateur.amateurCareerType).toBeTruthy();
      expect(p.amateur.amateurCareerStats.seasons).toBeGreaterThan(0);
      expect(p.amateur.amateurGamesPlayed).toBe(p.amateur.amateurCareerStats.total.g);
    }
    // 초기 생성 프로 선수(아마추어 기록 없음): 학력 기반 기본값
    const legacy = Object.values(out.players).find(p => !p.amateur && !p.foreign);
    expect(['high_school', 'four_year_college']).toContain(careerTypeOf(legacy));
    // 진행 가능
    startDraft(out); autoDraft(out);
    expect(out.draft.status).toBe('done');
    for (let i = 0; i < 3; i++) simDay(out);
  });
});

describe('얼리드래프트 신청 이력 (기록 전용)', () => {
  it('신청 시점의 학교·학년·대학 경력과 지명·입단 결과가 기록되고, 입단 후에도 남는다', () => {
    const s = clone(PRE);
    const e = Object.values(s.amateurs).find(p => p.amateur.level === 'college' && p.amateur.grade === 2);
    const games = e.amateur.amateurCareerStats.byLevel.college?.g || 0;
    e.amateur.applied = true; syncAmateurFields(s, e);
    const app = e.amateur.earlyDraft.applications.at(-1);
    expect(app).toMatchObject({ year: s.year, school: e.amateur.schoolName, grade: 2, collegeGames: games, outcome: 'applied' });
    startDraft(s);
    const pk = currentPick(s);
    makePick(s, pk.teamId, e.id);
    expect(s.amateurs[e.id].amateur.earlyDraft.applications.at(-1)).toMatchObject({ outcome: 'drafted', round: pk.round, pickNo: pk.no, teamId: pk.teamId });
    signRookie(s, pk.teamId, e.id, { bonus: 3000 });
    expect(s.players[e.id].amateur.earlyDraft.applications).toHaveLength(1);
    expect(s.players[e.id].amateur.earlyDraft.applications[0]).toMatchObject({ outcome: 'signed', bonus: 3000 });
  });
  it('기록만 할 뿐 지명 가치에는 영향이 없다(이력 유무와 관계없이 같은 값)', () => {
    const s = clone(PRE);
    startDraft(s);
    const e = Object.values(s.amateurs).find(p => p.amateur.level === 'college' && p.amateur.grade === 2);
    e.amateur.applied = true; syncAmateurFields(s, e);
    const t = s.teams[0];
    const v1 = draftValue(s, t, e);
    delete e.amateur.earlyDraft;
    expect(draftValue(s, t, e)).toBe(v1);
  });
});
