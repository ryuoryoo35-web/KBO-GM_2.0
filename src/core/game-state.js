// 게임 상태 생성. 상태는 순수 데이터(JSON 직렬화 가능)로만 구성 → IndexedDB 저장·백업·마이그레이션이 쉬움
import { ensureHistory } from './league-history.js';
import { createRng } from './rng.js';
import { TEAM_PRESETS } from '../data/teams.js';
import { generatePlayer } from '../engines/player.js';
import { developPlayer } from '../engines/development.js';
import { autoAssignSquads } from '../engines/ai.js';
import { buildSchedule } from './season.js';
import { initFrontOffice } from './front-office.js';
import { initYouthSystem } from './youth.js';
import { initClubs } from './club.js';
import { initPeople } from './coaching.js';

export const SAVE_VERSION = 9;

export function makeCoaches(rng) {
  const r = () => Math.round(Math.max(20, Math.min(80, rng.normal(50, 9))));
  return { hitting: r(), pitching: r(), fielding: r(), development: r() };
}
export const START_YEAR = 2027;

// 구단당 50명: 투수 24 (선발 9, 구원 15), 야수 26
const ROSTER_TEMPLATE = [
  ...Array(9).fill('SP'), ...Array(15).fill('RP'),
  'C', 'C', 'C', 'C', '1B', '1B', '1B', '2B', '2B', '2B', '3B', '3B', '3B', 'SS', 'SS', 'SS',
  'LF', 'LF', 'LF', 'CF', 'CF', 'CF', 'RF', 'RF', 'RF', 'DH'
];

export function createTeam(preset, rng) {
  return {
    ...preset,
    roster: [],
    depth: null,
    // hook: 감독 투수 운용 성향 0~100 (낮을수록 선발·구원을 길게 믿음, 높을수록 빠른 교체·불펜 총력)
    tactics: { style: 'balanced', steal: 50, bunt: 50, hook: Math.round(Math.max(10, Math.min(90, rng.normal(50, 18)))) },
    // 코치 능력(20~80): 선수 성장에 반영. 6단계에서 개별 코치 인물·영입 시스템으로 확장
    coaches: makeCoaches(rng),
    record: { w: 0, l: 0, t: 0, rs: 0, ra: 0, streak: 0, last10: [] },
    strength: Math.round(rng.normal(0, 1.0) * 10) / 10
  };
}

/**
 * 초기 선수 생성: 21세로 만든 뒤 성장·노화 모델(developPlayer)로 목표 나이까지 진행한다.
 * v0.2까지는 나이와 무관하게 전성기 수준으로 생성해 32세 이상 선수(특히 투수)가 성장 모델의 정상 상태보다 강했고,
 * 이들이 몇 시즌에 걸쳐 노화·은퇴하면서 리그 투수력이 타격보다 빨리 떨어져 득점이 시즌마다 늘어났다.
 */
export const INITIAL_BASE_AGE = 21;
export function generateAgedPlayer(rng, opt) {
  const age = opt.age ?? rng.int(20, 35);
  if (age <= INITIAL_BASE_AGE) return generatePlayer(rng, { ...opt, age });
  const p = generatePlayer(rng, { ...opt, age: INITIAL_BASE_AGE });
  while (p.age < age) developPlayer(rng, p, { playing: 0.7 });
  p.serviceYears = Math.max(0, age - 21 - rng.int(0, 3));
  return p;
}

/** 구단 로스터 생성 */
export function populateRoster(team, state, rng, used) {
  ROSTER_TEMPLATE.forEach((pos, i) => {
    // 앞쪽(주전급)일수록 능력 보정 ↑
    const tier = i < 24 ? (pos === 'SP' ? (i < 5 ? 3 : -3) : (i < 14 ? 2 : -4)) : 0;
    const q = team.strength + tier + (i >= 24 ? (((i - 24) % 3 === 0) ? 2.5 : -2.5) : 0);
    const p = generateAgedPlayer(rng, { pos, quality: q, used });
    p.teamId = team.id;
    state.players[p.id] = p;
    team.roster.push(p.id);
  });
  // 외국인 선수 3명 (투수 2 + 타자 1): 상위권 능력
  for (const pos of ['SP', 'SP', rng.pick(['1B', 'LF', 'RF', '3B'])]) {
    const p = generateAgedPlayer(rng, { pos, quality: team.strength + 6, foreign: true, used, age: rng.int(26, 33) });
    p.teamId = team.id;
    p.salary = rng.int(80, 150) * 1000;
    state.players[p.id] = p;
    team.roster.push(p.id);
  }
}

export function createNewGame({ seed = Date.now() % 2147483647, userTeamId, year = START_YEAR } = {}) {
  const rng = createRng(seed);
  const state = {
    version: SAVE_VERSION,
    createdAt: new Date().toISOString(),
    seed,
    rngState: 0,
    year,
    userTeamId: userTeamId || TEAM_PRESETS[0].id,
    phase: 'regular', // regular → postseason → offseason
    dayIndex: 0,
    dayNo: 0, // 누적 날짜(정규시즌·포스트시즌·비시즌 포함) — 등판 간격·부상 재발 기간 계산용
    teams: [],
    players: {},
    schedule: [],
    results: {},   // gameId → 요약
    boxes: {},     // gameId → 박스스코어 (중계 로그는 내 팀 경기만)
    seasonStats: {}, // playerId → { bat, pit, teamId }
    postseason: null,
    news: [],
    history: { seasons: [], retired: [] },
    settings: { autosave: true }
  };
  const used = new Set();
  for (const preset of TEAM_PRESETS) {
    const t = createTeam(preset, rng);
    populateRoster(t, state, rng, used);
    state.teams.push(t);
  }
  for (const p of Object.values(state.players)) if (p.serviceYears === 0) p.rookieYear = year;
  for (const t of state.teams) autoAssignSquads(t, state.players);
  state.schedule = buildSchedule(state.teams.map(t => t.id), year, rng);
  state.rngState = rng.state;
  state.news.unshift({ date: state.schedule[0].date, text: `${year} 시즌 개막을 앞두고 있습니다.` });
  // v0.3: 계약·재정·시장 데이터 (별도 난수 스트림 → 기존 선수·일정 생성 결과는 그대로)
  initFrontOffice(state);
  // v0.4: 아마추어 DB·스카우트·2군·드래프트 (별도 난수 스트림)
  initYouthSystem(state);
  // v0.5: 구단 재정·시설·코칭스태프·구단주·팬 (난수 미사용)
  initClubs(state);
  initPeople(state); // v0.6: 감독·코칭스태프 인물, FA 지도자 시장, 감독 성향 전술
  ensureHistory(state); // v0.7: 이적·계약 역사, 명예의 전당
  return state;
}

export const getTeam = (state, id) => state.teams.find(t => t.id === id);
export const userTeam = state => getTeam(state, state.userTeamId);
