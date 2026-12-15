// 유망주·드래프트·2군 운영을 시즌 일정에 연결 (v0.4)
// 흐름: 시즌 시작(드래프트 준비·얼리 신청·스카우팅 예산) → 정규시즌(2군 경기·전환 훈련·AI 스카우팅) → 드래프트 일자(지명)
//       → 신인 계약 협상·육성 선수 계약 → 시즌 종료(2군 기록 저장) → 오프시즌(신인 로스터 등록·아마추어 학년 진행·AI 육성 계획)
// 난수: 드래프트·계약·육성 판단은 별도 스트림(state.youthRngState) — 1군 경기 난수와 분리.
import { humanGM } from './control.js';
import { createRng, clamp } from './rng.js';
import { ruleValue, DEFAULT_RULES } from '../data/league-rules.js';
import { initAmateurs, prepareApplications, progressAmateurs, amRng, saveAmRng, eligibility } from '../engines/amateur.js';
import { initTeamScouting, autoDiscover, resetScoutingYear, aiScoutingWeek, estimate, levelOf, perceivedPotential } from '../engines/scouting.js';
import {
  prepareDraft, isDraftDue, autoDraft, aiNegotiateRookies, aiSignDevPlayers, respondRookieOffer, refuseRookie, rookieFund, draftRules,
  startDraft, runUntilUser, ensurePicks, positionDepth, positionKey, POSITION_FLOOR
} from '../engines/draft.js';
import { ensureFarm, farmDay, closeFarmSeason } from '../engines/farm.js';
import { initFacilities, aiDevelopmentPlan, defaultTraining, conversionDay, conversionExperience, INTENSITY } from '../engines/training.js';
import { developPlayer } from '../engines/development.js';
import { autoAssignSquads, FIRST_SQUAD_LIMIT } from '../engines/ai.js';
import { createContract, closeContract, contractOf, minSalary, remainingGuaranteed, charge, rulesOf } from '../engines/contracts.js';
import { initPlayerFront, logTx, waivePlayer, releasePlayerNow } from './front-office.js';
import { playerTradeValue } from '../engines/trade.js';

export function youthRng(state) {
  const r = createRng(1);
  r.state = state.youthRngState ?? ((state.seed ^ 0x1b873593) >>> 0);
  return r;
}
const saveYouthRng = (state, r) => { state.youthRngState = r.state; };
const devRules = state => state.rules?.development || DEFAULT_RULES.development;
const teamOf = (state, id) => state.teams.find(t => t.id === id);
const dateOf = state => state.schedule?.[state.dayIndex]?.date || `${state.year}`;
function news(state, text, teamId = null) {
  state.news.unshift({ date: state.phase === 'regular' ? dateOf(state) : `${state.year} 오프시즌`, text, teamId });
  if (state.news.length > 200) state.news.length = 200;
}

/** 새 게임·마이그레이션: 드래프트·육성 데이터 초기화 (결정적) */
export function initYouthSystem(state) {
  state.rules ||= JSON.parse(JSON.stringify(DEFAULT_RULES));
  for (const k of ['draft', 'development', 'amateur']) if (!state.rules[k]) state.rules[k] = JSON.parse(JSON.stringify(DEFAULT_RULES[k]));
  state.seq ||= {};
  if (!state.amateurs || !Object.keys(state.amateurs).length) initAmateurs(state);
  const rng = youthRng(state);
  for (const t of state.teams) {
    t.devRoster ||= []; t.incoming ||= []; t.squadLocks ||= {};
    initFacilities(t);
    initTeamScouting(state, t, rng);
    autoDiscover(state, t);
  }
  ensureFarm(state);
  if (!state.draft || state.draft.year !== state.year) prepareDraft(state);
  state.draftHistory ||= {};
  for (const t of state.teams) {
    if (humanGM(state, t.id)) for (const id of t.roster) defaultTraining(state.players[id]);
    else aiDevelopmentPlan(state, t);
  }
  state.settings ||= {};
  state.settings.autoRookieSign ??= true;
  saveYouthRng(state, rng);
  return state;
}

/** 정규시즌 하루 시작 전: 드래프트 일자면(사용자 진행이 아닌 경우) 자동 진행 */
export function youthBeforeDay(state) {
  if (isDraftDue(state)) { autoDraft(state); afterDraft(state); }
}

/** 드래프트 종료 직후: AI 구단 신인 계약 협상(최대 3회 제시) → 육성 선수 계약 */
export function afterDraft(state) {
  const d = state.draft;
  if (!d || d.status !== 'done' || d.aiProcessed) return;
  const rng = youthRng(state);
  for (let round = 0; round < 3; round++) for (const t of state.teams) if (!humanGM(state, t.id)) aiNegotiateRookies(state, rng, t.id);
  const order = state.teams.filter(t => !humanGM(state, t.id)).sort(() => rng.next() - 0.5);
  for (const t of order) aiSignDevPlayers(state, t.id);
  d.aiProcessed = true;
  const mine = Object.values(d.signings).filter(s => s.teamId === state.userTeamId && s.status === 'pending').length;
  news(state, `${d.year} 신인 드래프트 종료 — ${d.picks.filter(x => x.aid).length}명 지명${mine ? ` · 우리 구단 계약 대기 ${mine}명` : ''}`);
  saveYouthRng(state, rng);
}

/** 사용자 신인 계약 제안 */
export function userRookieOffer(state, aid, bonus) {
  const sg = state.draft?.signings?.[aid];
  if (!sg || sg.teamId !== state.userTeamId) throw new Error('우리 구단이 지명한 선수가 아닙니다.');
  const rng = youthRng(state);
  const res = respondRookieOffer(state, rng, aid, bonus);
  saveYouthRng(state, rng);
  return res;
}
export function userGiveUpRookie(state, aid) {
  const sg = state.draft?.signings?.[aid];
  if (!sg || sg.teamId !== state.userTeamId || sg.status !== 'pending') throw new Error('계약 협상 중인 선수가 아닙니다.');
  refuseRookie(state, aid, '구단 계약 포기');
}
/** 사용자 드래프트: 시작 · 사용자 순번까지 진행 */
export function userStartDraft(state) {
  if (!isDraftDue(state)) throw new Error('드래프트 일자가 아닙니다.');
  if (state.draft.status === 'upcoming') startDraft(state);
  return runUntilUser(state);
}
export function userFinishDraftAuto(state) {
  if (state.draft.status === 'upcoming') startDraft(state);
  autoDraft(state);
  afterDraft(state);
}

/** 정규시즌 하루 종료 처리 (simDay 에서 호출) */
export function youthDaily(state) {
  if (!state.amateurs) return;
  const date = dateOf(state);
  farmDay(state, date);
  const rng = youthRng(state);
  for (const t of state.teams) {
    for (const id of [...t.roster, ...(t.devRoster || [])]) {
      const p = state.players[id];
      if (!p) continue;
      const c = conversionDay(state, p, rng);
      if (c) news(state, `[${t.short}] ${p.name} 포지션 전환 ${c.success ? '성공' : '실패'} (${c.from}→${c.to})`, t.id);
      const fat = INTENSITY[p.intensity]?.fatigue;
      if (fat && p.squad !== '1군') p.fatigue = Math.min(100, (p.fatigue || 0) + fat);
    }
  }
  // AI 스카우팅: 6일마다
  if (state.draft?.status === 'upcoming' && state.dayIndex % 6 === 2) {
    for (const t of state.teams) if (!humanGM(state, t.id)) aiScoutingWeek(state, t, rng, p => { const e = estimate(state, t, p, levelOf(t, p.id) || 1); return e.ovr * 0.4 + e.potential * 0.6; });
  }
  // 육성 선수 정식 등록(AI): 등록 가능일 이후, 성장한 육성 선수
  const from = ruleValue(devRules(state).devPromoteFrom);
  if (date.slice(5) >= from && state.dayIndex % 10 === 5) for (const t of state.teams) if (!humanGM(state, t.id)) aiPromoteDev(state, t);
  saveYouthRng(state, rng);
}

// ---------------- 1군·2군 관리 ----------------

export function canPromoteDev(state) {
  if (state.phase === 'offseason') return true;
  if (state.phase !== 'regular') return false;
  return dateOf(state).slice(5) >= ruleValue(devRules(state).devPromoteFrom);
}
/** 육성 선수 → 정식 선수 등록 (보유 한도 확인, 육성 계약 → 신인/일반 계약) */
export function promoteDevPlayer(state, teamId, pid) {
  const t = teamOf(state, teamId);
  const p = state.players[pid];
  if (!p || !t.devRoster.includes(pid)) throw new Error('육성 선수 명단에 없는 선수입니다.');
  if (!canPromoteDev(state)) throw new Error(`육성 선수 정식 등록은 ${ruleValue(devRules(state).devPromoteFrom).replace('-', '월 ')}일부터 가능합니다.`);
  const max = ruleValue(rulesOf(state).rosterMax);
  if (t.roster.length >= max) throw new Error(`보유 한도(${max}명)가 찼습니다.`);
  t.devRoster = t.devRoster.filter(x => x !== pid);
  t.roster.push(pid);
  p.devPlayer = false; p.squad = '2군';
  const year = state.phase === 'offseason' ? state.year + 1 : state.year;
  const old = contractOf(state, p);
  if (old && old.status === 'active') closeContract(state, old, 'terminated', '정식 선수 전환');
  createContract(state, { playerId: pid, teamId, type: 'rookie', startYear: year, years: 1, aav: minSalary(state, year), origin: 'promote', note: '육성 → 정식 선수 등록' });
  (p.teamHistory ||= []).push({ year: state.year, from: teamId, to: teamId, how: '정식 선수 등록' });
  logTx(state, 'dev-promote', { teamId, pids: [pid], note: '육성 선수 → 정식 선수' });
  autoAssignSquads(t, state.players);
  return p;
}
/** 육성 선수 방출: 남은 보장 연봉은 구단 부담 (무조건 비용 없이 사라지지 않음) */
export function releaseDevPlayer(state, teamId, pid) {
  const t = teamOf(state, teamId);
  const p = state.players[pid];
  if (!p || !t.devRoster.includes(pid)) throw new Error('육성 선수 명단에 없는 선수입니다.');
  const c = contractOf(state, p);
  const cost = remainingGuaranteed(state, c);
  if (cost) charge(state, teamId, 'release', cost, `${p.name} 육성 선수 방출 잔여 연봉`);
  if (c) closeContract(state, c, 'released', '육성 선수 방출');
  t.devRoster = t.devRoster.filter(x => x !== pid);
  p.teamId = null; p.lastTeamId = teamId; p.devPlayer = false; p.squad = '2군';
  (p.teamHistory ||= []).push({ year: state.year, from: teamId, to: null, how: '육성 선수 방출' });
  if (state.market && !state.market.freeAgents.includes(pid)) state.market.freeAgents.push(pid);
  logTx(state, 'release', { teamId, pids: [pid], note: `육성 선수 방출 (잔여 보장액 ${cost.toLocaleString()}만원)`, amount: cost });
  return cost;
}
function aiPromoteDev(state, t) {
  const max = ruleValue(rulesOf(state).rosterMax);
  const cands = (t.devRoster || []).map(id => state.players[id]).filter(p => p && (p.ovr >= 50 || (perceivedPotential(state, t.id, p) >= 66 && p.age <= 22))).sort((a, b) => perceivedPotential(state, t.id, b) - perceivedPotential(state, t.id, a));
  for (const p of cands) { if (t.roster.length >= max - 1) break; try { promoteDevPlayer(state, t.id, p.id); } catch { break; } }
}

/**
 * 1군 등록·말소 (사용자). 1군 정원 28명, 말소 후 재등록 제한일(설정값), 부상 선수 1군 등록 불가.
 * 직접 바꾼 선수는 잠금 처리되어 자동 구성이 덮어쓰지 않는다(시즌 종료 시 해제).
 */
export function setSquad(state, teamId, pid, squad) {
  const t = teamOf(state, teamId);
  const p = state.players[pid];
  if (!p || !t.roster.includes(pid)) throw new Error('우리 구단 등록 선수가 아닙니다.');
  if (squad !== '1군' && squad !== '2군') throw new Error('1군 또는 2군만 지정할 수 있습니다.');
  if (p.squad === squad) throw new Error(`이미 ${squad} 선수입니다.`);
  const dayNo = state.dayNo || 0;
  if (squad === '1군') {
    if (p.injury) throw new Error(`${p.name}: 부상 중에는 1군에 등록할 수 없습니다.`);
    // 1군이 꽉 차 있으면 자동 구성된(직접 지정하지 않은) 선수가 대신 내려간다. 모두 직접 지정이면 등록 불가
    const lockedUp = t.roster.filter(id => t.squadLocks?.[id] === '1군' && state.players[id].squad === '1군').length;
    if (lockedUp >= FIRST_SQUAD_LIMIT) throw new Error(`1군 엔트리(${FIRST_SQUAD_LIMIT}명)가 모두 직접 지정 선수입니다. 먼저 다른 선수를 말소하세요.`);
    const rd = ruleValue(devRules(state).recallDays);
    if (state.phase === 'regular' && p.demotedDay != null && dayNo - p.demotedDay < rd) throw new Error(`${p.name}: 말소 후 ${rd}일이 지나야 다시 등록할 수 있습니다 (${rd - (dayNo - p.demotedDay)}일 남음).`);
  } else p.demotedDay = dayNo;
  t.squadLocks ||= {};
  t.squadLocks[pid] = squad;
  autoAssignSquads(t, state.players);
  const firstP = t.roster.map(id => state.players[id]).filter(x => x.squad === '1군');
  if (firstP.filter(x => x.isPitcher).length < 9 || firstP.filter(x => !x.isPitcher).length < 10) {
    delete t.squadLocks[pid];
    autoAssignSquads(t, state.players);
    throw new Error('1군 구성이 너무 부족해집니다 (투수 9명·야수 10명 이상 필요).');
  }
  logTx(state, squad === '1군' ? 'callup' : 'option', { teamId, pids: [pid], note: squad === '1군' ? '1군 등록(콜업)' : '1군 말소(2군 강등)' });
  return p;
}
export function clearSquadLocks(state, teamId) {
  const t = teamOf(state, teamId);
  t.squadLocks = {};
  autoAssignSquads(t, state.players);
}

// ---------------- 오프시즌 ----------------

/**
 * 오프시즌 처리 (성장·노화 직후, 이적 시장 개장 전):
 * 미진행 드래프트 자동 처리 → 신인 계약 마감 → 2군 시즌 기록 저장 → 육성 선수 계약 갱신/방출
 * → 신인·육성 선수 로스터 등록 → 아마추어 학년 진행 → AI 육성 계획 → 1군 잠금 해제
 */
export function youthOffseason(state) {
  if (!state.amateurs || state.youthOffseasonYear === state.year) return;
  const rng = youthRng(state);
  const d = state.draft;
  if (d && d.year === state.year && d.status !== 'done') { if (d.status === 'upcoming') startDraft(state); autoDraft(state); }
  afterDraft(state);
  // 신인 계약 마감
  if (d && d.year === state.year) {
    for (const sg of Object.values(d.signings)) {
      if (sg.status !== 'pending') continue;
      if (sg.teamId === state.userTeamId && state.settings?.autoRookieSign !== false) {
        for (let i = 0; i < 3 && sg.status === 'pending'; i++) aiNegotiateRookies(state, rng, sg.teamId);
      }
      if (sg.status === 'pending') refuseRookie(state, sg.aid, '계약 마감(미계약)');
    }
  }
  closeFarmSeason(state);
  // 육성 선수 계약 만료 → 갱신 또는 방출
  for (const t of state.teams) {
    for (const id of (t.devRoster || []).slice()) {
      const p = state.players[id];
      if (!p || p.retired) { t.devRoster = t.devRoster.filter(x => x !== id); continue; }
      const c = contractOf(state, p);
      if (c && c.status === 'active' && c.endYear > state.year) continue;
      const yrs = state.year - (p.rookieYear || state.year) + 1;
      const release = !humanGM(state, t.id) && ((p.age >= 25 && perceivedPotential(state, t.id, p) < 58) || yrs >= 5 || (perceivedPotential(state, t.id, p) < 52 && yrs >= 2));
      if (release) {
        if (c) closeContract(state, c, 'expired', '육성 계약 만료');
        t.devRoster = t.devRoster.filter(x => x !== id);
        p.teamId = null; p.lastTeamId = t.id; p.devPlayer = false;
        (p.teamHistory ||= []).push({ year: state.year, from: t.id, to: null, how: '육성 계약 만료' });
        if (state.market && !state.market.freeAgents.includes(id)) state.market.freeAgents.push(id);
        logTx(state, 'release', { teamId: t.id, pids: [id], note: '육성 선수 계약 만료(재계약 안 함)' });
      } else createContract(state, { playerId: id, teamId: t.id, type: 'develop', startYear: state.year + 1, years: 1, aav: minSalary(state, state.year + 1), origin: 'develop', note: '육성 선수 재계약' });
    }
  }
  // AI 구단 선수단 정리: 신인이 들어올 자리를 만든다 (실제 KBO처럼 시즌 후 방출·재계약 포기)
  for (const t of state.teams) if (!humanGM(state, t.id)) aiOffseasonCuts(state, t);
  // 입단 예정 선수 등록 (아마추어 마지막 1년 성장 반영)
  for (const t of state.teams) {
    for (const id of t.incoming || []) {
      const p = state.players[id];
      if (!p || p.teamId !== t.id) continue;
      developPlayer(rng, p, { playing: 0.7, coach: { hitting: 45, pitching: 45, fielding: 45, development: 45 } });
      p.squad = p.devPlayer ? '육성' : '2군';
      defaultTraining(p);
      initPlayerFront(state, p, rng);
      if (p.devPlayer) { if (!t.devRoster.includes(id)) t.devRoster.push(id); }
      else if (!t.roster.includes(id)) t.roster.push(id);
    }
    t.incoming = [];
  }
  progressAmateurs(state);
  for (const t of state.teams) {
    for (const id of [...t.roster, ...(t.devRoster || [])]) conversionExperience(state.players[id]);
    if (!humanGM(state, t.id)) { reviewStrategy(state, t); aiDevelopmentPlan(state, t); }
    t.squadLocks = {};
    autoAssignSquads(t, state.players);
  }
  state.youthOffseasonYear = state.year;
  saveYouthRng(state, rng);
}

/**
 * AI 구단 운영 방향 재검토(오프시즌). 드래프트·육성으로 전력이 순환하도록:
 * - 리빌딩 구단: 3년 이상 리빌딩했고 1군 전력이 리그 중간 이상이 되었거나, 5년이 지나면 '균형'으로 전환
 * - 윈나우·균형 구단: 2년 연속 하위 3위 + 1군 평균 나이 29.5세 이상이면 '리빌딩'으로 전환
 * - 균형 구단: 2년 연속 상위 3위면 '윈나우'로 전환
 * - 재정 안정형(frugal)·육성형(develop)은 구단 정체성으로 유지. 전환 후 3년간 유지. 사용자 구단은 대상 아님
 * (게임 AI 규칙. 실제 구단 운영 사례를 옮긴 것이 아님)
 */
export function reviewStrategy(state, t) {
  // v0.9: 육성(develop)·긴축(frugal) 구단도 성적·선수단·재정에 따라 방향을 바꾼다(이전에는 고정이라 30시즌 내내 같은 전략).
  if (humanGM(state, t.id)) return null;
  t.strategySince ??= state.year - 3;
  if (state.year - t.strategySince < 3) return null;
  const seasons = (state.history?.seasons || []).slice(-2);
  const rankOf = (season) => {
    const st = [...season.standings].sort((a, b) => (b.w / Math.max(1, b.w + b.l)) - (a.w / Math.max(1, a.w + a.l)));
    return st.findIndex(r => r.teamId === t.id) + 1;
  };
  const ranks = seasons.map(rankOf);
  const n = state.teams.length;
  const first = t.roster.map(id => state.players[id]).filter(p => p && !p.retired && p.squad === '1군');
  const age = first.reduce((a, p) => a + p.age, 0) / Math.max(1, first.length);
  const ovrOf = team => { const f = team.roster.map(id => state.players[id]).filter(p => p && !p.retired && p.squad === '1군'); return f.reduce((a, p) => a + p.ovr, 0) / Math.max(1, f.length); };
  const ovrRank = [...state.teams].sort((a, b) => ovrOf(b) - ovrOf(a)).findIndex(x => x.id === t.id) + 1;
  // 재정 상태: (현금 - 부채) / 연 매출. 구단 재정 모델이 없는 구단(테스트용 축소 상태)은 판단하지 않는다.
  const inc = t.club ? Math.max(1, t.club.history?.at(-1)?.income || 0) : 0;
  const fin = t.club && inc > 1 ? (t.club.cash - (t.club.loans || []).reduce((a, l) => a + (l.balance || 0), 0)) / inc : null;
  const youthOwner = ['youth', 'long_term'].includes(t.club?.owner?.type);
  const both = (f) => ranks.length === 2 && ranks.every(f);
  const years = state.year - t.strategySince;
  let next = null;
  if (fin != null && fin < -0.15 && t.strategy !== 'frugal') next = 'frugal'; // 적자·부채 누적 → 긴축
  else if (t.strategy === 'frugal') {
    if (fin == null || fin >= 0.2) next = both(r => r <= Math.ceil(n / 2)) ? 'contend' : 'balanced';
  } else if (t.strategy === 'develop') {
    if (ovrRank <= Math.ceil(n / 2) || both(r => r <= Math.ceil(n / 2)) || years >= 6) next = 'balanced';
  } else if (t.strategy === 'rebuild') {
    if (ovrRank <= Math.ceil(n / 2) || years >= 5) next = youthOwner && ovrRank > Math.ceil(n / 2) ? 'develop' : 'balanced';
  } else if (both(r => r > n - 3) && age >= 29.5) next = 'rebuild';
  else if (t.strategy === 'balanced' && both(r => r <= 3)) next = 'contend';
  else if (t.strategy === 'contend' && both(r => r > Math.ceil(n / 2))) next = youthOwner && age < 28 ? 'develop' : 'balanced';
  if (!next || next === t.strategy) return null;
  (t.strategyHistory ||= []).push({ year: state.year, from: t.strategy, to: next });
  if (t.strategyHistory.length > 10) t.strategyHistory.shift();
  t.strategy = next;
  t.strategySince = state.year;
  news(state, `${t.name}, 구단 운영 방향을 '${STRATEGY_KO[next] || next}'(으)로 전환`, t.id);
  return next;
}
const STRATEGY_KO = { rebuild: '리빌딩', balanced: '균형', contend: '윈나우', develop: '육성', frugal: '긴축' };

/**
 * AI 오프시즌 선수단 정리: (보유 한도 - 입단 예정 신인 - 여유 3명)까지 가치가 낮은 선수부터 정리.
 * - 유망주(24세 이하·잠재력 62 이상)와 최근 2년 내 입단 선수는 대상에서 제외 → 매년 유망주를 내보내지 않음
 * - 계약이 올해로 끝나는 선수는 재계약 포기(비용 없음), 남은 보장액이 작은 선수는 방출(잔여 연봉 지급), 고액 잔여 계약은 유지
 */
export function aiOffseasonCuts(state, t) {
  const max = ruleValue(rulesOf(state).rosterMax);
  const incoming = (t.incoming || []).filter(id => !state.players[id]?.devPlayer).length;
  const aiTarget = ruleValue((state.rules?.development || DEFAULT_RULES.development).aiRosterTarget ?? DEFAULT_RULES.development.aiRosterTarget);
  const target = Math.min(max - 3, aiTarget) - incoming;
  if (t.roster.length <= target) return 0;
  const protectedP = p => p.foreign || (p.age <= 24 && perceivedPotential(state, t.id, p) >= 62) || (p.rookieYear ?? 0) >= state.year - 1;
  const cands = t.roster.map(id => state.players[id]).filter(p => p && !protectedP(p))
    .map(p => ({ p, v: playerTradeValue(state, p, t.id) })).sort((a, b) => a.v - b.v);
  let n = 0;
  for (const { p } of cands) {
    if (t.roster.length <= target || n >= 16) break;
    if (positionDepth(state, t, positionKey(p)) <= (POSITION_FLOOR[positionKey(p)] ?? 2)) continue; // 포지션 최소 인원은 남긴다
    const c = contractOf(state, p);
    if (c && c.status === 'active' && c.endYear <= state.year) {
      closeContract(state, c, 'expired', '재계약 포기(시즌 후 정리)');
      t.roster = t.roster.filter(id => id !== p.id);
      p.teamId = null; p.lastTeamId = t.id; p.squad = '2군';
      (p.teamHistory ||= []).push({ year: state.year, from: t.id, to: null, how: '재계약 포기' });
      if (state.market && !state.market.freeAgents.includes(p.id)) state.market.freeAgents.push(p.id);
      logTx(state, 'non-tender', { teamId: t.id, pids: [p.id], note: '시즌 후 선수단 정리(재계약 포기)' });
      n++;
    } else if (remainingGuaranteed(state, c) <= minSalary(state, state.year + 1) * 2) {
      releasePlayerNow(state, t.id, p.id, '시즌 후 선수단 정리(방출)');
      n++;
    }
  }
  return n;
}

/** 다음 시즌 시작: 드래프트 준비 · 얼리 드래프트 신청 · 스카우팅 연도 갱신 · 2군 새 시즌 · 보유 한도 정리 */
export function youthSeasonStart(state) {
  if (!state.amateurs) return;
  const ar = amRng(state);
  prepareApplications(state, ar);
  saveAmRng(state, ar);
  state._consensus = null;
  prepareDraft(state);
  ensurePicks(state);
  for (const t of state.teams) { resetScoutingYear(state, t); autoDiscover(state, t); }
  ensureFarm(state);
  for (const t of state.teams) {
    for (const id of t.roster) defaultTraining(state.players[id]);
    enforceRosterMax(state, t);
  }
}

/** 보유 한도 초과 정리(시즌 개막 시): 가치가 가장 낮은 선수부터 웨이버 공시 (기록 남김) */
export function enforceRosterMax(state, t) {
  const max = ruleValue(rulesOf(state).rosterMax);
  let guard = 0;
  while (t.roster.length > max && guard++ < 30) {
    const worst = t.roster.map(id => state.players[id]).filter(p => !p.foreign).sort((a, b) => playerTradeValue(state, a, t.id) - playerTradeValue(state, b, t.id))[0];
    if (!worst) break;
    waivePlayer(state, t.id, worst.id, { silent: true });
    if (t.roster.includes(worst.id)) break;
    if (t.id === state.userTeamId) news(state, `[보유 한도] ${worst.name} 웨이버 공시 (소속선수 ${max}명 초과 자동 정리)`, t.id);
  }
}

/** 화면용: 유망주 목록 (25세 이하 + 육성 선수) */
export function prospectsOf(state, team) {
  return [...team.roster, ...(team.devRoster || [])].map(id => state.players[id]).filter(p => p && !p.retired && (p.age <= 25 || p.devPlayer))
    .sort((a, b) => (perceivedPotential(state, team.id, b) - perceivedPotential(state, team.id, a)) || (a.age - b.age));
}
export { eligibility, rookieFund, draftRules };
