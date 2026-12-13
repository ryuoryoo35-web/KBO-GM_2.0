// v0.4: 신인 생성 · 스카우팅 · 드래프트 · 신인 계약 · 육성 · 2군 · 세이브 호환
import { describe, it, expect, beforeAll } from 'vitest';
import { createNewGame, SAVE_VERSION } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../src/core/season.js';
import { createRng } from '../src/core/rng.js';
import { generateAmateur, eligibility, entryType, initAmateurs, draftPool } from '../src/engines/amateur.js';
import { estimate, scoutingReport, scoutAmateur, scoutRegion, levelOf, skillFactor, resetScoutingYear } from '../src/engines/scouting.js';
import {
  isDraftDue, startDraft, currentPick, makePick, passPick, autoDraft, aiChoose, draftOrder, rookieAsk, respondRookieOffer, signRookie,
  draftValue, rookieFund, signDevPlayer, devCandidates, DRAFT_STYLE
} from '../src/engines/draft.js';
import { contractOf, financeYear } from '../src/engines/contracts.js';
import { developPlayer } from '../src/engines/development.js';
import { injuryRisk } from '../src/engines/injury.js';
import { setTraining, startConversion, conversionDay, devContext, CONVERSIONS } from '../src/engines/training.js';
import { farmShare, ensureFarm } from '../src/engines/farm.js';
import { setSquad, promoteDevPlayer, releaseDevPlayer, afterDraft, youthOffseason, userRookieOffer } from '../src/core/youth.js';
import { finishOffseason } from '../src/core/front-office.js';
import { migrate, validateState } from '../src/storage/migration.js';
import { DEFAULT_RULES, ruleValue } from '../src/data/league-rules.js';

const clone = o => JSON.parse(JSON.stringify(o));
const team = (s, id) => s.teams.find(t => t.id === id);
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;

let PRE;   // 드래프트 일자 직전(드래프트 미진행) 상태
let POST;  // 첫 시즌 종료 → 오프시즌 개장 상태
beforeAll(() => {
  const s = createNewGame({ seed: 21, userTeamId: 'TWI' });
  while (!isDraftDue(s)) simDay(s);
  PRE = clone(s);
  while (s.phase === 'regular') simDay(s);
  let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
  POST = s;
});

// ---------------------------------------------------------------- 신인 생성
describe('신인 자동 생성 · 아마추어 DB', () => {
  const s = createNewGame({ seed: 7 });
  const am = Object.values(s.amateurs);
  it('ID 고유 · 결정적 (같은 시드 → 같은 선수)', () => {
    expect(new Set(am.map(p => p.id)).size).toBe(am.length);
    for (const p of am) expect(s.players[p.id]).toBeUndefined();
    const s2 = createNewGame({ seed: 7 });
    expect(Object.values(s2.amateurs).map(p => `${p.id}:${p.name}:${p.ovr}:${p.potential}`)).toEqual(am.map(p => `${p.id}:${p.name}:${p.ovr}:${p.potential}`));
  });
  it('능력치 범위 · 잠재력(종합·능력치별)이 현재 능력 이상', () => {
    for (const p of am) {
      expect(p.ovr).toBeGreaterThanOrEqual(1); expect(p.ovr).toBeLessThanOrEqual(99);
      expect(p.potential).toBeGreaterThan(p.ovr);
      for (const [k, v] of Object.entries(p.potRatings)) expect(v).toBeGreaterThanOrEqual((p.isPitcher ? p.pitch[k] : (p.bat[k] ?? p.field[k])));
      for (const v of Object.values(p.isPitcher ? { s: p.pitch.stuff, c: p.pitch.control } : { c: p.bat.contact, p: p.bat.power })) { expect(v).toBeGreaterThanOrEqual(1); expect(v).toBeLessThanOrEqual(99); }
    }
    // 잠재력 분포가 다양 (모두 같거나 모두 높지 않음)
    const pots = am.map(p => p.potential);
    expect(Math.max(...pots) - Math.min(...pots)).toBeGreaterThan(25);
  });
  it('포지션 분포 · 투타 · 나이', () => {
    const pitchers = am.filter(p => p.isPitcher).length / am.length;
    expect(pitchers).toBeGreaterThan(0.35); expect(pitchers).toBeLessThan(0.6);
    for (const pos of ['SP', 'RP', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF']) expect(am.some(p => p.pos === pos)).toBe(true);
    expect(am.some(p => p.throws === 'L')).toBe(true); expect(am.some(p => p.bats === 'L')).toBe(true); expect(am.some(p => p.bats === 'S')).toBe(true);
    for (const p of am.filter(x => x.amateur.level === 'high_school')) expect(p.age).toBe(15 + p.amateur.grade);
    for (const p of am.filter(x => x.amateur.level === 'college')) expect(p.age).toBe(18 + p.amateur.grade);
  });
  it('성장 유형이 다양하고(9종), 필수 데이터(학교·지역·신체·성격·부상 이력·진출 의사·희망 조건)를 갖는다', () => {
    expect(new Set(am.map(p => p.devType)).size).toBe(9);
    for (const p of am.slice(0, 50)) {
      for (const k of ['schoolName', 'region', 'proIntent', 'wantBonus', 'level']) expect(p.amateur[k]).toBeDefined();
      expect(p.heightCm).toBeGreaterThan(160); expect(p.personality).toBeTruthy(); expect(Array.isArray(p.injuryHistory)).toBe(true);
    }
    expect(am.some(p => p.injuryHistory.length > 0)).toBe(true);
  });
  it('드래프트 자격: 고교 3학년·대학 4학년·독립리그·해외는 참가, 저학년·얼리 미신청은 불가', () => {
    for (const p of am) {
      const el = eligibility(s, p);
      const a = p.amateur;
      if (a.level === 'high_school') expect(el.ok).toBe(a.grade >= 3 && !a.optOut);
      if (a.level === 'college' && a.grade < 2) expect(el.ok).toBe(false);
      if (a.level === 'college' && a.grade >= 2 && a.grade < 4) expect(el.ok).toBe(!!a.applied);
      if (a.level === 'college' && a.grade >= 4) expect(el.ok).toBe(true);
    }
    expect(am.some(p => entryType(s, p) === 'early_draft_entry')).toBe(true);
    expect(draftPool(s).length).toBeGreaterThan(150);
  });
  it('시즌이 지나면 학년이 오르고 새 고교 1학년이 유입되며, 미지명 졸업생은 진학·독립리그·은퇴로 진로가 갈린다', () => {
    const hs1 = Object.values(PRE.amateurs).filter(p => p.amateur.level === 'high_school' && p.amateur.grade === 1).map(p => p.id);
    const sNext = POST; // 오프시즌 개장 시 아마추어 학년 진행 완료
    let checked = 0;
    for (const id of hs1) if (sNext.amateurs[id]) { expect(sNext.amateurs[id].amateur.grade).toBe(2); checked++; }
    expect(checked).toBeGreaterThan(100);
    const newHs1 = Object.values(sNext.amateurs).filter(p => p.amateur.level === 'high_school' && p.amateur.grade === 1);
    expect(newHs1.length).toBe(ruleValue(DEFAULT_RULES.amateur.hsPerGrade));
    expect(Object.values(sNext.amateurs).some(p => p.amateur.history.some(h => /진학/.test(h.event)))).toBe(true);
  });
});

// ---------------------------------------------------------------- 스카우팅
describe('스카우팅 · 평가', () => {
  it('보고서에는 오차가 있고, 조사 단계가 오를수록 참값에 가까워진다', () => {
    const s = clone(PRE);
    const t = team(s, 'TWI');
    const pool = draftPool(s).slice(0, 80);
    const err = lv => mean(pool.map(p => Math.abs(estimate(s, t, p, lv).potential - p.potential)));
    expect(err(1)).toBeGreaterThan(2);
    expect(err(1)).toBeGreaterThan(err(2));
    expect(err(2)).toBeGreaterThan(err(4));
    // 같은 단계를 다시 봐도 결과가 흔들리지 않는다 (결정적 오차)
    expect(estimate(s, t, pool[0], 2)).toEqual(estimate(s, t, pool[0], 2));
  });
  it('스카우트 능력이 좋을수록 오차가 작다', () => {
    const s = clone(PRE);
    const good = team(s, 'TWI'), bad = team(s, 'BEA');
    for (const sc of good.scouts) Object.assign(sc, { hitting: 80, pitching: 80, fielding: 80, potential: 80, physical: 80, injury: 80, accuracy: 80 });
    for (const sc of bad.scouts) Object.assign(sc, { hitting: 20, pitching: 20, fielding: 20, potential: 20, physical: 20, injury: 20, accuracy: 20 });
    expect(skillFactor(80)).toBeLessThan(skillFactor(20));
    const pool = draftPool(s);
    const err = t => mean(pool.map(p => Math.abs(estimate(s, t, p, 2).potential - p.potential)));
    expect(err(good)).toBeLessThan(err(bad));
  });
  it('공개 범위: 미발견 선수는 공개 정보만, 단계별로 보이는 항목이 늘어난다', () => {
    const s = clone(PRE);
    const t = team(s, 'TWI');
    const p = draftPool(s).find(x => !levelOf(t, x.id));
    const r0 = scoutingReport(s, t, p);
    expect(r0.level).toBe(0); expect(r0.est).toBeUndefined(); expect(r0.public.name).toBe(p.name);
    scoutAmateur(s, 'TWI', p.id, 'observe');
    const r1 = scoutingReport(s, t, p);
    expect(r1.level).toBe(1);
    expect(r1.est.injuryRisk).toBeNull(); // 1단계: 부상 위험 정보 없음
    expect(r1.posApt).toBeNull();
    while (levelOf(t, p.id) < 3) scoutAmateur(s, 'TWI', p.id, 'focus');
    const r3 = scoutingReport(s, t, p);
    expect(r3.posApt).toBeTruthy(); expect(r3.adaptability).not.toBeNull();
  });
  it('비용: 예산에서 차감되고 재정(스카우팅)에 반영되며, 예산을 넘으면 실패. 돈은 선수 재능을 바꾸지 않는다', () => {
    const s = clone(PRE);
    const t = team(s, 'TWI');
    resetScoutingYear(s, t);
    const p = draftPool(s).find(x => !levelOf(t, x.id));
    const truth = JSON.stringify([p.ovr, p.potential, p.potRatings]);
    const spent0 = t.scouting.spent, fin0 = financeYear(s, t, s.year).scouting || 0;
    scoutRegion(s, 'TWI', '서울');
    expect(t.scouting.spent).toBe(spent0 + 1500);
    expect((financeYear(s, t, s.year).scouting || 0) - fin0).toBe(1500);
    t.scouting.spent = t.scouting.budget - 100;
    expect(() => scoutAmateur(s, 'TWI', p.id, 'observe')).toThrow(/예산/);
    expect(JSON.stringify([p.ovr, p.potential, p.potRatings])).toBe(truth);
  });
});

// ---------------------------------------------------------------- 드래프트
describe('신인 드래프트', () => {
  it('순서: 직전 시즌 순위 역순(첫 시즌은 전력 역순), 11라운드 × 10구단', () => {
    const s = clone(PRE);
    startDraft(s);
    expect(s.draft.picks.length).toBe(110);
    expect(s.draft.picks.slice(0, 10).map(x => x.origTeamId)).toEqual(draftOrder(s));
    expect(s.draft.picks.slice(10, 20).map(x => x.origTeamId)).toEqual(draftOrder(s)); // 매 라운드 같은 순서(설정)
    const fake = clone(PRE);
    fake.history.seasons.push({ year: fake.year - 1, standings: fake.teams.map((t, i) => ({ teamId: t.id, w: 80 - i, l: 60 + i })) });
    expect(draftOrder(fake)[0]).toBe(fake.teams[9].id);
  });
  it('순번 검증 · 중복 지명 방지 · 지명 포기', () => {
    const s = clone(PRE);
    startDraft(s);
    const pk = currentPick(s);
    const other = s.teams.find(t => t.id !== pk.teamId).id;
    const pool = draftPool(s);
    expect(() => makePick(s, other, pool[0].id)).toThrow(/순번/);
    makePick(s, pk.teamId, pool[0].id);
    const pk2 = currentPick(s);
    expect(() => makePick(s, pk2.teamId, pool[0].id)).toThrow();
    const ineligible = Object.values(s.amateurs).find(p => p.amateur.level === 'high_school' && p.amateur.grade === 1);
    expect(() => makePick(s, pk2.teamId, ineligible.id)).toThrow(/지명할 수 없습니다/);
    passPick(s, pk2.teamId);
    expect(s.draft.picks[1].passed).toBe(true);
    expect(s.draft.cursor).toBe(2);
  });
  it('AI 지명 · 완료 · 결과 저장: 구단별 결과 조회 가능, 같은 선수 중복 없음', () => {
    const s = clone(PRE);
    autoDraft(s);
    expect(s.draft.status).toBe('done');
    const ids = s.draft.picks.filter(x => x.aid).map(x => x.aid);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(80);
    for (const t of s.teams) expect(s.draftHistory[s.year].picks.filter(x => x.teamId === t.id).length).toBe(11);
    expect(isDraftDue(s)).toBe(false);
  });
  it('AI는 종합 능력이 가장 높은 선수만 고르지 않는다 (전략·필요도·잠재력 반영)', () => {
    const s = clone(PRE);
    startDraft(s);
    let notTopOvr = 0;
    for (let i = 0; i < 20; i++) {
      const pk = currentPick(s);
      const choice = aiChoose(s, pk.teamId);
      const t = team(s, pk.teamId);
      const known = draftPool(s).filter(p => levelOf(t, p.id));
      const topOvr = known.slice().sort((a, b) => estimate(s, t, b).ovr - estimate(s, t, a).ovr)[0];
      if (choice.id !== topOvr.id) notTopOvr++;
      makePick(s, pk.teamId, choice.id);
    }
    expect(notTopOvr).toBeGreaterThan(5);
  });
  it('리빌딩 구단과 우승 도전 구단의 평가가 다르다', () => {
    const s = clone(PRE);
    startDraft(s);
    const reb = s.teams.find(t => t.strategy === 'rebuild'), con = s.teams.find(t => t.strategy === 'contend');
    expect(DRAFT_STYLE.rebuild.fut).toBeGreaterThan(DRAFT_STYLE.contend.fut);
    const pool = draftPool(s);
    const young = pool.filter(p => p.age <= 18), old = pool.filter(p => p.age >= 22);
    const ratio = t => mean(young.map(p => draftValue(s, t, p))) / mean(old.map(p => draftValue(s, t, p)));
    expect(ratio(reb)).toBeGreaterThan(ratio(con));
  });
});

// ---------------------------------------------------------------- 신인 계약
describe('신인 계약 · 입단', () => {
  it('계약 체결: 계약 ID · 계약금 · 소속 · 재정 반영 · 오프시즌 로스터 등록', () => {
    const s = clone(PRE);
    startDraft(s);
    const pk = currentPick(s);
    const p = aiChoose(s, pk.teamId);
    makePick(s, pk.teamId, p.id);
    const sg = s.draft.signings[p.id];
    const t = team(s, pk.teamId);
    const bonus0 = financeYear(s, t, s.year).bonus || 0;
    const c = signRookie(s, pk.teamId, p.id, { bonus: sg.ask });
    expect(c.id).toMatch(/^C\d+/);
    expect(c.type).toBe('rookie'); expect(c.signingBonus).toBe(sg.ask); expect(c.startYear).toBe(s.year + 1);
    const pl = s.players[p.id];
    expect(pl.teamId).toBe(t.id); expect(s.amateurs[p.id]).toBeUndefined();
    expect(contractOf(s, pl).id).toBe(c.id);
    expect(financeYear(s, t, s.year).bonus - bonus0).toBe(sg.ask);
    expect(t.incoming).toContain(p.id);
    expect(t.roster).not.toContain(p.id); // 입단은 오프시즌 개장 때
    expect(pl.draft.round).toBe(1); expect(Array.isArray(pl.career)).toBe(true);
  });
  it('지명과 계약은 별도: 희망 계약금은 순번이 빠를수록 높고, 금액만으로 계약이 보장되지 않는다', () => {
    const s = clone(PRE);
    const p = draftPool(s)[0];
    expect(rookieAsk(s, p, { no: 1, round: 1, inRound: 1 })).toBeGreaterThan(rookieAsk(s, p, { no: 45, round: 5, inRound: 5 }));
    // 진학 희망 선수: 수락 확률 상한(55%)이 있어 금액을 올려도 3번 모두 거절할 수 있다 → 여러 선수로 통계 확인
    let refused = 0;
    for (let k = 0; k < 30; k++) {
      const t = clone(PRE); startDraft(t); const q = draftPool(t)[k + 5]; q.amateur.proIntent = 10; makePick(t, currentPick(t).teamId, q.id);
      const r2 = createRng(100 + k); const sg2 = t.draft.signings[q.id];
      for (let i = 0; i < 3 && sg2.status === 'pending'; i++) respondRookieOffer(t, r2, q.id, sg2.ask * 1.3);
      if (sg2.status === 'refused') refused++;
    }
    expect(refused).toBeGreaterThan(0);
    expect(refused).toBeLessThan(30);
  });
  it('예산 초과 제시는 무효, 사용자 협상 API', () => {
    const s = clone(PRE);
    startDraft(s);
    while (currentPick(s).teamId !== 'TWI') makePick(s, currentPick(s).teamId, aiChoose(s, currentPick(s).teamId).id);
    const p = aiChoose(s, 'TWI');
    makePick(s, 'TWI', p.id);
    const res = userRookieOffer(s, p.id, 99999999);
    expect(res.result).toBe('invalid');
  });
  it('시즌 종료 후 계약 선수는 로스터 등록, 미계약은 무산 처리, 육성 선수는 육성 명단', () => {
    const s = POST;
    const year = s.year;
    const sg = Object.values(s.draft.signings);
    expect(sg.every(x => x.status !== 'pending')).toBe(true);
    for (const x of sg.filter(y => y.status === 'signed')) {
      const p = s.players[x.aid];
      expect(team(s, x.teamId).roster).toContain(x.aid);
      expect(p.squad).not.toBe('입단예정');
      expect(contractOf(s, p).startYear).toBe(year + 1);
    }
    const devs = s.teams.flatMap(t => t.devRoster.map(id => s.players[id]));
    expect(devs.length).toBeGreaterThan(0);
    for (const p of devs) { expect(p.devPlayer).toBe(true); expect(contractOf(s, p).type).toBe('develop'); }
    for (const t of s.teams) expect(t.incoming.length).toBe(0);
  });
});

// ---------------------------------------------------------------- 육성
describe('성장 · 훈련 · 포지션 전환', () => {
  const young = seed => {
    const s = createNewGame({ seed: 3 });
    const rng = createRng(seed);
    return { s, p: generateAmateur(s, rng, { level: 'high_school', grade: 3, year: 2027 }) };
  };
  it('어린 선수는 평균적으로 성장하고, 능력치별 잠재력을 크게 넘지 않는다', () => {
    let grew = 0, over = 0;
    for (let k = 0; k < 40; k++) {
      const { p } = young(k);
      const o0 = p.ovr;
      const rng = createRng(1000 + k);
      for (let y = 0; y < 8; y++) developPlayer(rng, p, { playing: 0.8, coach: { development: 60 } });
      if (p.ovr > o0) grew++;
      for (const [key, cap] of Object.entries(p.potRatings)) if ((p.isPitcher ? p.pitch[key] : (p.bat[key] ?? p.field[key])) > cap + 6) over++;
    }
    expect(grew).toBeGreaterThan(30);
    expect(over).toBeLessThan(15);
  });
  it('훈련 효과: 같은 조건에서 집중 훈련한 능력이 더 오른다 / 강도가 높으면 성장↑·부상 위험↑', () => {
    let diff = 0;
    for (let k = 0; k < 30; k++) {
      const a = young(k).p; if (a.isPitcher) continue;
      const b = clone(a);
      const r1 = createRng(50 + k), r2 = createRng(50 + k);
      developPlayer(r1, a, { playing: 0.7, training: 'power' });
      developPlayer(r2, b, { playing: 0.7, training: 'balanced' });
      diff += a.bat.power - b.bat.power;
    }
    expect(diff).toBeGreaterThan(0);
    const { s, p } = young(1);
    const t = s.teams[0];
    s.players[p.id] = p; p.teamId = t.id; t.roster.push(p.id);
    const base = injuryRisk(p, {});
    setTraining(s, t.id, p.id, null, 'intense');
    expect(injuryRisk(p, {})).toBeGreaterThan(base);
    expect(devContext(s, t, p, 0.5).trainMult).toBeGreaterThan(1);
    expect(() => setTraining(s, t.id, p.id, p.isPitcher ? 'power' : 'velocity', null)).toThrow();
  });
  it('강도 높은 훈련은 2군 선수 피로를 쌓는다', () => {
    const s = clone(PRE);
    const t = team(s, 'TWI');
    const p = t.roster.map(id => s.players[id]).find(x => x.squad === '2군' && !x.injury);
    p.intensity = 'intense'; p.fatigue = 0;
    simDay(s); // 드래프트 자동 진행 후 하루 진행
    expect(p.fatigue).toBeGreaterThan(0);
  });
  it('포지션 전환: 허용 경로만, 기간을 채우면 성공/실패 판정, 성공 시 수비 적성은 낮게 시작', () => {
    const s = clone(PRE);
    const t = team(s, 'TWI');
    const ss = t.roster.map(id => s.players[id]).find(p => p.pos === 'SS');
    expect(() => startConversion(s, 'TWI', ss.id, 'C')).toThrow();
    const c = startConversion(s, 'TWI', ss.id, '2B');
    expect(c.required).toBeGreaterThan(30);
    const rng = createRng(9);
    let res = null;
    for (let i = 0; i < 400 && !res; i++) res = conversionDay(s, ss, rng);
    expect(res.done).toBe(true);
    if (res.success) { expect(ss.pos).toBe('2B'); expect(ss.field.positions['2B']).toBeLessThan(1); }
    expect(CONVERSIONS.SP).toContain('RP');
  });
});

// ---------------------------------------------------------------- 1군·2군
describe('1군·2군 운영', () => {
  it('1군 말소 → 재등록 제한일 → 다시 등록, 부상 선수는 1군 불가', () => {
    const s = clone(PRE);
    const t = team(s, 'TWI');
    const p = t.roster.map(id => s.players[id]).find(x => x.squad === '1군' && !x.isPitcher);
    setSquad(s, 'TWI', p.id, '2군');
    expect(p.squad).toBe('2군');
    expect(t.roster.filter(id => s.players[id].squad === '1군').length).toBeLessThanOrEqual(28);
    expect(() => setSquad(s, 'TWI', p.id, '1군')).toThrow(/일이 지나야/);
    s.dayNo += 11;
    setSquad(s, 'TWI', p.id, '1군');
    expect(p.squad).toBe('1군');
    const inj = t.roster.map(id => s.players[id]).find(x => x.squad === '2군');
    inj.injury = { name: '테스트', days: 10, total: 10, phase: '치료' };
    expect(() => setSquad(s, 'TWI', inj.id, '1군')).toThrow(/부상/);
  });
  it('2군 경기 기록은 1군 기록과 분리되어 쌓이고, 시즌 후 2군 통산 기록으로 저장된다', () => {
    const s = POST;
    expect(s.farm.games).toBeGreaterThan(300);
    const farmIds = Object.keys(s.farm.stats);
    expect(farmIds.length).toBeGreaterThan(200);
    const pureFarm = farmIds.map(id => s.players[id]).filter(p => p && !p.career.some(c => c.year === s.year));
    expect(pureFarm.length).toBeGreaterThan(50); // 1군 기록 없이 2군 기록만 있는 선수
    const withFc = Object.values(s.players).filter(p => p.farmCareer?.some(x => x.year === s.year));
    expect(withFc.length).toBeGreaterThan(100);
    const st = Object.values(s.farm.standings);
    expect(st.reduce((a, x) => a + x.w, 0)).toBe(st.reduce((a, x) => a + x.l, 0));
  });
  it('2군 출장은 성장 계산의 출장 기회에 반영된다', () => {
    const s = POST;
    const p = Object.keys(s.farm.stats).map(id => s.players[id]).find(x => x && x.farmCareer?.length && x.devHistory?.length && !x.career.some(c => c.year === s.year));
    expect(farmShare({ ...s, farm: { ...s.farm, stats: { [p.id]: s.farm.stats[p.id] } } }, p)).toBeGreaterThan(0);
    expect(p.devHistory[p.devHistory.length - 1].playing).toBeGreaterThan(0);
  });
  it('육성 선수: 계약 후보 · 정식 등록 시기 제한 · 방출 비용', () => {
    const s = clone(PRE);
    autoDraft(s); afterDraft(s);
    const cand = devCandidates(s).find(p => p.amateur.proIntent >= 40);
    expect(signDevPlayer(s, 'TWI', cand.id).result).toBe('signed');
    expect(contractOf(s, s.players[cand.id]).type).toBe('develop');
    const t = team(s, 'TWI');
    // 오프시즌 처리 후 육성 명단 등록 → 정식 등록 · 방출
    while (s.phase === 'regular') simDay(s);
    let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
    expect(t.devRoster).toContain(cand.id);
    const other = t.devRoster.find(id => id !== cand.id) || cand.id;
    const cost = releaseDevPlayer(s, 'TWI', other);
    expect(cost).toBeGreaterThan(0);
    if (other !== cand.id) { promoteDevPlayer(s, 'TWI', cand.id); expect(t.roster).toContain(cand.id); }
  });
});

// ---------------------------------------------------------------- 저장·호환
describe('세이브 호환 · 장기 진행', () => {
  it('v4 세이브(드래프트 이전) → v5 마이그레이션: 선수 ID·계약·통산 기록 보존, 정상 진행', () => {
    const s = createNewGame({ seed: 77 });
    for (let i = 0; i < 4; i++) simDay(s);
    const old = clone(s);
    old.version = 4;
    for (const k of ['amateurs', 'draft', 'draftHistory', 'draftPicks', 'farm', 'farmHistory', 'amRngState', 'youthRngState', 'farmRngState']) delete old[k];
    for (const k of ['draft', 'development', 'amateur']) delete old.rules[k];
    old.rules.minSalary = { value: 3000, verified: false }; old.rules.rosterMax = { value: 58, verified: false };
    for (const t of old.teams) for (const k of ['devRoster', 'incoming', 'squadLocks', 'facilities', 'scouts', 'scouting']) delete t[k];
    const ids = Object.keys(old.players).sort();
    const contracts = JSON.stringify(old.contracts);
    const m = migrate(old);
    expect(m.version).toBe(SAVE_VERSION);
    expect(validateState(m)).toEqual([]);
    expect(Object.keys(m.players).sort()).toEqual(ids);
    expect(JSON.stringify(m.contracts)).toBe(contracts);
    expect(Object.keys(m.amateurs).length).toBeGreaterThan(500);
    expect(m.rules.minSalary.byYear).toBeTruthy(); expect(m.rules.rosterMax.value).toBe(68);
    for (const t of m.teams) { expect(t.scouts.length).toBe(3); expect(Array.isArray(t.devRoster)).toBe(true); }
    while (m.phase === 'regular') simDay(m);
    expect(m.draft.status).toBe('done');
  });
  it('직렬화 왕복 후에도 드래프트·스카우팅·육성 기록 유지', () => {
    const s = clone(POST);
    const back = JSON.parse(JSON.stringify(s));
    expect(back.draftHistory[s.year].picks.length).toBe(110);
    expect(Object.keys(team(back, 'TWI').scouting.reports).length).toBeGreaterThan(10);
    expect(Object.values(back.players).some(p => p.devHistory?.length)).toBe(true);
  });
  it('3시즌 진행: 매년 드래프트·입단, 보유 한도·포지션 수급 유지, 같은 시드 재현', () => {
    const run = () => {
      const s = createNewGame({ seed: 404 });
      const log = [];
      for (let y = 0; y < 3; y++) {
        while (s.phase === 'regular') simDay(s);
        let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
        log.push(s.draftHistory[s.year].picks.map(x => x.aid || '-').join(','));
        finishOffseason(s);
        startNextSeason(s);
        for (const t of s.teams) {
          const ps = t.roster.map(id => s.players[id]);
          expect(t.roster.length).toBeLessThanOrEqual(ruleValue(s.rules.rosterMax));
          expect(ps.filter(p => p.isPitcher).length).toBeGreaterThanOrEqual(16);
          expect(ps.filter(p => !p.isPitcher && (p.pos === 'C' || p.field.positions.C)).length).toBeGreaterThanOrEqual(2);
        }
      }
      return { s, log };
    };
    const a = run(), b = run();
    expect(a.log).toEqual(b.log);
    const rookies = Object.values(a.s.players).filter(p => p.draft && !p.retired);
    expect(rookies.length).toBeGreaterThan(200);
  }, 120000);
});

// ---------------------------------------------------------------- 지명권 트레이드
describe('지명권 트레이드', () => {
  it('지명권을 포함한 트레이드: 보유 검증 · 가치 평가 · 소유권 이동, 행사한 지명권은 거래 불가', async () => {
    const { validateTrade, executeTrade, evaluateTrade } = await import('../src/engines/trade.js');
    const s = createNewGame({ seed: 21, userTeamId: 'TWI' }); // 트레이드 마감 전(시즌 초)
    const a = 'TWI', b = s.teams.find(t => t.id !== a).id;
    const ka = `${s.year + 1}:1:${a}`, kb = `${s.year + 1}:2:${b}`;
    expect(validateTrade(s, { a, b, aGives: [], bGives: [], aPicks: [kb], bPicks: [] }).join()).toMatch(/보유하지 않은/);
    const deal = { a, b, aGives: [], bGives: [], aPicks: [ka], bPicks: [kb] };
    expect(validateTrade(s, deal)).toEqual([]);
    const ev = evaluateTrade(s, b, [], [], { inPicks: [ka], outPicks: [kb] });
    expect(ev.gain).toBeGreaterThan(ev.loss); // 1라운드 > 2라운드
    executeTrade(s, deal);
    expect(s.draftPicks[ka]).toBe(b); expect(s.draftPicks[kb]).toBe(a);
    s.draft.status = 'done'; // 올해 드래프트를 마친 상황
    const cur = `${s.year}:1:${a}`;
    expect(validateTrade(s, { a, b, aGives: [], bGives: [], aPicks: [cur], bPicks: [kb] }).join()).toMatch(/행사된/);
  });
});
