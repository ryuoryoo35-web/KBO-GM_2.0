// 드래프트 화면 (7종): 드래프트 메인 · 참가 선수 목록 · 선수 상세 평가 · 스카우팅 보고서 · 지명 화면 · 구단별 결과 · 신인 계약 현황
// 화면은 표시와 입력만 담당하고, 판단·검증은 engines/draft.js · engines/scouting.js · core/youth.js 에서 한다.
// 아마추어 선수 능력은 항상 '우리 구단 스카우팅 추정치'로 보여준다(참값 비공개).
import { esc, teamChip, r, table, money, toast } from './dom.js';
import { userTeam, getTeam } from '../core/game-state.js';
import { POS_KO } from '../engines/player.js';
import { act } from './store.js';
import { AMATEUR_TYPES, DEV_TYPES, REGIONS, TYPE_ORDER } from '../data/amateur.js';
import { RULE_SOURCES, ruleValue } from '../data/league-rules.js';
import { eligibility, entryType } from '../engines/amateur.js';
import { LEVEL_KO, careerBlock, schoolLine } from './amateur-career.js';
import { scoutingReport, levelOf, SCOUT_LEVELS, SCOUT_ACTIONS, KEY_KO, keyList, scoutCost, scoutAmateur, scoutRegion, daysToDraft, gradeOf, resetScoutingYear } from '../engines/scouting.js';
import { currentPick, makePick, passPick, runUntilUser, rookieFund, draftRules, picksOwnedBy, pickLabel, isDraftDue, devCandidates } from '../engines/draft.js';
import { userStartDraft, userFinishDraftAuto, userRookieOffer, userGiveUpRookie } from '../core/youth.js';
import { dateLabel } from '../core/calendar.js';

const TABS = [['main', '드래프트 메인'], ['pool', '참가 선수'], ['scouting', '스카우팅'], ['live', '지명'], ['results', '구단별 결과'], ['contracts', '신인 계약']];
const ui = { type: 'all', pos: 'all', sort: 'mine', known: false, lastResult: {} };
const STATUS_KO = { upcoming: '예정', live: '진행 중', done: '종료' };
const SIGN_KO = { pending: '협상 중', signed: '계약 완료', refused: '계약 무산', passed: '지명 포기' };
const typeKo = t => (t ? AMATEUR_TYPES[t]?.label || t : '-');
const levelKo = LEVEL_KO;
const hand = p => `${p.throws === 'L' ? '좌' : '우'}투${p.bats === 'L' ? '좌' : p.bats === 'S' ? '양' : '우'}타`;
const findPlayer = (s, id) => s.amateurs?.[id] || s.players[id];
const plink = p => `<a href="#/draft/player/${esc(p.id)}" class="plink">${esc(p.name)}</a>`;
const posGroup = p => (p.isPitcher ? 'P' : p.pos === 'C' ? 'C' : ['1B', '2B', '3B', 'SS'].includes(p.pos) ? 'IF' : 'OF');

function tabs(active) {
  return `<div class="tabs">${TABS.map(([k, l]) => `<a href="#/draft/${k}" class="${k === active ? 'on' : ''}">${l}</a>`).join('')}</div>`;
}
function resultBox(key) {
  const x = ui.lastResult[key];
  if (!x) return '';
  return `<div class="card ${x.ok ? '' : 'error'}"><b>${esc(x.title)}</b>${x.lines?.length ? `<ul class="list">${x.lines.map(l => `<li>${l}</li>`).join('')}</ul>` : ''}</div>`;
}
function run(key, fn, okTitle) {
  let out = null;
  act(st => {
    try { out = fn(st); if (okTitle) ui.lastResult[key] = { ok: true, title: okTitle(out), lines: [] }; }
    catch (e) { ui.lastResult[key] = { ok: false, title: e.message, lines: [] }; }
  });
  return out;
}
function noDraft(s) {
  return !s.draft ? '<section class="card"><p class="muted">드래프트 데이터가 없습니다.</p></section>' : '';
}
const ruleTag = rule => (rule && typeof rule === 'object' && rule.verified ? '<span class="tag">확인된 규정</span>' : '<span class="tag">게임 기본값</span>');

// ---------------- 1. 드래프트 메인 ----------------
function mainView(s) {
  const d = s.draft, t = userTeam(s);
  const dr = draftRules(s);
  const fund = rookieFund(s, t, d.year);
  resetScoutingYear(s, t);
  const sc = t.scouting;
  const mine = picksOwnedBy(s, t.id, d.year);
  const due = isDraftDue(s);
  const left = daysToDraft(s);
  const prev = s.history.seasons.find(h => h.year === d.year - 1);
  const orderRows = d.order.map((id, i) => {
    const row = prev?.standings.find(x => x.teamId === id);
    const owner = s.draftPicks?.[`${d.year}:1:${id}`] || id;
    return [i + 1, teamChip(getTeam(s, id)), row ? `${row.w}승 ${row.l}패` : '<span class="muted">첫 시즌(전력 역순)</span>', owner !== id ? `${teamChip(getTeam(s, owner))} 보유` : ''];
  });
  const action = d.status === 'done' ? `<a class="btn" href="#/draft/results">지명 결과 보기</a> <a class="btn primary" href="#/draft/contracts">신인 계약 진행</a>`
    : d.status === 'live' ? `<a class="btn primary" href="#/draft/live">지명 화면으로</a>`
    : due ? `<button class="btn primary" data-act="startDraft">드래프트 시작</button> <button class="btn ghost" data-act="autoDraft">AI에게 위임하고 자동 진행</button>`
    : `<span class="muted">드래프트 일자(${s.phase === 'regular' ? dateLabel(d.date) : d.date})가 되면 홈 화면의 진행이 멈추고 드래프트가 열립니다.</span>`;
  return `${tabs('main')}
  <section class="card">
    <h2>${d.year} 신인 드래프트 <span class="tag">${STATUS_KO[d.status]}</span></h2>
    <div class="kpis">
      <div class="kpi"><span>드래프트 일자</span><b>${esc(d.date.slice(5).replace('-', '/'))}</b><small>${d.status === 'upcoming' && s.phase === 'regular' ? (left ? `${left}경기일 남음` : '오늘') : ''}</small></div>
      <div class="kpi"><span>참가 자격 선수</span><b>${Object.values(s.amateurs).filter(p => eligibility(s, p).ok || p.amateur.status === 'drafted').length}</b><small>게임 축소 규모</small></div>
      <div class="kpi"><span>우리 지명권</span><b>${mine.length || d.picks.filter(x => x.teamId === t.id).length}</b><small>${dr.rounds}라운드</small></div>
      <div class="kpi"><span>신인 계약 예산</span><b>${money(fund.budget - fund.spent)}</b><small>사용 ${money(fund.spent)} / ${money(fund.budget)}</small></div>
      <div class="kpi"><span>스카우팅 예산</span><b>${money(sc.budget - sc.spent)}</b><small>사용 ${money(sc.spent)} / ${money(sc.budget)}</small></div>
    </div>
    <div class="actions" style="margin-top:10px">${action}</div>
    ${resultBox('main')}
  </section>
  <div class="grid2">
    <section class="card"><h3>1라운드 지명 순서</h3>${table(['순번', '구단', '직전 시즌', '지명권'], orderRows)}
      ${mine.length ? `<p class="small">우리 지명권: ${mine.map(k => esc(pickLabel(s, k))).join(', ')}</p>` : ''}</section>
    <section class="card"><h3>드래프트 규정</h3>
      <ul class="list small">
        <li>지명 방식: 직전 시즌 순위 역순 ${ruleTag({ verified: true })} <span class="muted">${esc(RULE_SOURCES.draft?.title || '')}</span></li>
        <li>라운드: ${dr.rounds}라운드 ${ruleTag({ verified: true })}</li>
        <li>라운드별 순서: ${ruleValue(dr.snake) ? '스네이크' : '매 라운드 같은 순서'} ${ruleTag(dr.snake)}</li>
        <li>지명권 트레이드: ${dr.pickTrading ? '가능' : '불가'} ${ruleTag({ verified: true })}</li>
        <li>지명 포기: ${ruleValue(dr.allowPass) ? '가능' : '불가'} ${ruleTag(dr.allowPass)}</li>
        <li>얼리 드래프트: 대학 ${dr.earlyEntry?.collegeYears ?? 2}학년 이상 신청자 ${ruleTag({ verified: true })} <span class="muted">${esc(RULE_SOURCES.earlyDraft?.title || '')}</span></li>
        <li>신인 계약 기간: ${ruleValue(dr.rookieContractYears)}년 (이후 보류 선수) ${ruleTag(dr.rookieContractYears)}</li>
        <li>계약 마감: 오프시즌 개장 전 ${ruleTag(dr.signingDeadline)}</li>
        <li>계약금 기준·구단 신인 예산 ${ruleTag(dr.bonusScale)}</li>
      </ul>
      <p class="muted small">확인되지 않은 세부 규정은 게임 기본값이며 공식 규정이 아닙니다. 참가 인원은 저장 용량을 위해 실제(약 1,200명)보다 줄인 게임 규모입니다.</p>
    </section>
  </div>`;
}

// ---------------- 2. 참가 선수 목록 ----------------
function poolRows(s, t, list) {
  return list.map(({ p, rep }) => {
    const e = rep.est;
    const a = p.amateur;
    const st = a.status === 'drafted' ? `<span class="tag">${esc(getTeam(s, a.draftedBy)?.short)} 지명</span>` : a.proIntent < 35 ? '<span class="neg small">진학 고려</span>' : '<span class="muted small">진출 희망</span>';
    return [plink(p), p.age, esc(typeKo(entryType(s, p) || (a.status === 'drafted' ? s.draft.picks.find(x => x.aid === p.id)?.type : null))), `<small>${schoolLine(p)}</small>`, esc(POS_KO[p.pos]), hand(p),
      e ? r(e.ovr) : '<span class="muted">?</span>', e ? `${r(e.potential)} <small class="muted">${gradeOf(e.potential)}</small>` : '<span class="muted">?</span>',
      `${SCOUT_LEVELS[rep.level]}${rep.level ? ` <small class="muted">${rep.confidence}%</small>` : ''}`, esc(rep.growthLabel || '-'), rep.expectedPick ?? '-', st];
  });
}
function poolView(s) {
  const t = userTeam(s);
  const all = Object.values(s.amateurs).filter(p => eligibility(s, p).ok || p.amateur.status === 'drafted');
  let list = all.map(p => ({ p, rep: scoutingReport(s, t, p) }));
  if (ui.type !== 'all') list = list.filter(x => (entryType(s, x.p) || s.draft.picks.find(y => y.aid === x.p.id)?.type) === ui.type);
  if (ui.pos !== 'all') list = list.filter(x => posGroup(x.p) === ui.pos);
  if (ui.known) list = list.filter(x => x.rep.level > 0);
  const key = x => (ui.sort === 'mine' ? (x.rep.est ? x.rep.overall : -1) : ui.sort === 'pot' ? (x.rep.est?.potential ?? -1) : ui.sort === 'age' ? -x.p.age : -(x.rep.expectedPick ?? 999));
  list.sort((a, b) => key(b) - key(a));
  const counts = TYPE_ORDER.map(k => [k, all.filter(p => entryType(s, p) === k).length]);
  const sel = (id, opts, v) => `<select id="${id}">${opts.map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  return `${tabs('pool')}
  <section class="card">
    <h2>${s.draft.year} 드래프트 참가 선수 <small class="muted">${all.length}명</small></h2>
    <p class="small">${counts.map(([k, n]) => `${esc(typeKo(k))} ${n}명`).join(' · ')}</p>
    <div class="form">
      <label>유형 ${sel('fType', [['all', '전체'], ...TYPE_ORDER.map(k => [k, typeKo(k)])], ui.type)}</label>
      <label>포지션 ${sel('fPos', [['all', '전체'], ['P', '투수'], ['C', '포수'], ['IF', '내야수'], ['OF', '외야수']], ui.pos)}</label>
      <label>정렬 ${sel('fSort', [['mine', '우리 종합 평가'], ['pot', '추정 잠재력'], ['rank', '예상 지명 순위'], ['age', '나이(어린 순)']], ui.sort)}</label>
      <label><input type="checkbox" id="fKnown" ${ui.known ? 'checked' : ''} style="width:auto"> 우리 스카우트가 본 선수만</label>
    </div>
    <p class="muted small">능력치는 우리 구단 스카우팅 추정치(오차 포함)입니다. '?'는 아직 보지 못한 선수(공개 정보만 확인 가능). 신뢰도는 스카우팅 단계와 스카우트 능력으로 정해집니다.</p>
    ${table(['이름', '나이', '유형', '출신', '포지션', '투타', '추정 현재', '추정 잠재', '스카우팅(신뢰도)', '성장 가능성', '예상 순위', '상태'], poolRows(s, t, list.slice(0, 200)), 'num-tbl')}
    ${list.length > 200 ? `<p class="muted small">상위 200명만 표시 (전체 ${list.length}명)</p>` : ''}
  </section>`;
}

// ---------------- 3. 선수 상세 평가 ----------------
function playerView(s, aid) {
  const p = findPlayer(s, aid);
  if (!p || !p.amateur) return `${tabs('pool')}<div class="card">아마추어 선수를 찾을 수 없습니다. (프로 입단 선수는 <a href="#/player/${esc(aid)}">선수 화면</a>에서 확인)</div>`;
  const t = userTeam(s);
  const signed = !!s.players[aid];
  const a = p.amateur;
  const rep = signed ? null : scoutingReport(s, t, p);
  const el = eligibility(s, p);
  const pk = currentPick(s);
  const myTurn = pk && pk.teamId === t.id && el.ok;
  const lv = rep?.level || 0;
  const e = rep?.est;
  const keys = keyList(p);
  const ratingRows = e ? keys.map(k => [esc(KEY_KO[k]), k === 'velocity' ? `${e.cur[k]}km/h` : r(e.cur[k]), lv >= 3 ? (k === 'velocity' ? `${e.pot[k]}km/h` : r(e.pot[k])) : '<span class="muted">집중 관찰 필요</span>']) : [];
  const acts = ['observe', 'focus', 'analysis', 'final'].map(k => {
    const def = SCOUT_ACTIONS[k];
    const disabled = signed || lv >= def.max || (def.need && lv < def.need);
    return `<button class="btn small" data-scout="${k}" ${disabled ? 'disabled' : ''}>${def.label} (${scoutCost(s, k).toLocaleString()}만)</button>`;
  }).join(' ');
  const statRows = (a.stats || []).map(x => p.isPitcher
    ? [x.year, levelKo[x.level] || '-', x.g, (x.outs / 3).toFixed(1), x.outs ? (x.er * 27 / x.outs).toFixed(2) : '-', x.so, x.bb, x.w]
    : [x.year, levelKo[x.level] || '-', x.g, x.pa, x.ab ? (x.h / x.ab).toFixed(3) : '-', x.hr, x.bb, x.so, x.sb]);
  return `${tabs('pool')}
  <section class="card">
    <h2>${esc(p.name)} <span class="tag">${esc(typeKo(el.type || entryType(s, p)))}</span> ${a.status === 'drafted' ? `<span class="tag">${esc(getTeam(s, a.draftedBy)?.short)} 지명</span>` : ''}</h2>
    <p>${esc(POS_KO[p.pos])} · ${p.age}세 · ${hand(p)} · ${p.heightCm}cm ${p.weightKg}kg · ${esc(a.region)} · ${esc(a.schoolName)}${a.highSchool && a.highSchool !== a.schoolName ? ` (출신 고교 ${esc(a.highSchool)})` : ''}</p>
    <p class="small">${a.level === 'college' || a.level === 'junior_college' ? `${esc(levelKo[a.level])} ${a.grade}학년 (${a.enrollYear}년 입학)` : a.level === 'high_school' ? `고교 ${a.grade}학년` : esc(levelKo[a.level])} · 드래프트 자격: ${el.ok ? '<b>있음</b>' : `<span class="muted">${esc(el.reason)}</span>`}${a.applied ? ' · <b>얼리 드래프트 신청</b>' : ''}</p>
    <p class="small">프로 진출 의사: ${a.proIntent >= 70 ? '강함' : a.proIntent >= 40 ? '보통' : '약함(진학·해외 고려)'} · 성격: ${lv >= 2 ? esc(p.personality) : '<span class="muted">관찰 필요</span>'}</p>
    ${myTurn ? `<div class="actions"><button class="btn primary" data-pick="${esc(aid)}">이 선수 지명</button></div>` : ''}
    ${resultBox('player')}
  </section>
  ${signed ? `<section class="card"><p>프로 계약을 마친 선수입니다. <a href="#/player/${esc(aid)}">선수 화면</a>에서 실제 능력치를 확인하세요.</p><h3>아마추어 경력</h3>${careerBlock(p)}</section>` : `
  <div class="grid2">
    <section class="card"><h3>스카우팅 보고서 <small class="muted">${SCOUT_LEVELS[lv]}${lv ? ` · 신뢰도 ${rep.confidence}%` : ''}</small></h3>
      ${lv ? `<div class="kpis">
        <div class="kpi"><span>종합 평가</span><b>${rep.grade}</b><small>${rep.overall}</small></div>
        <div class="kpi"><span>예상 현재 능력</span><b>${e.ovr}</b></div>
        <div class="kpi"><span>예상 잠재 능력</span><b>${e.potential}</b></div>
        <div class="kpi"><span>성장 가능성</span><b>${esc(rep.growthLabel)}</b></div>
        <div class="kpi"><span>부상 위험</span><b>${esc(rep.injury)}</b></div>
        <div class="kpi"><span>예상 지명 순위</span><b>${rep.expectedPick ?? '-'}</b><small>리그 평판 기준</small></div>
      </div>
      <ul class="list small">
        <li>장점: ${rep.strengths.length ? esc(rep.strengths.join(', ')) : '<span class="muted">관찰 필요</span>'}</li>
        <li>약점: ${rep.weaknesses.length ? esc(rep.weaknesses.join(', ')) : '<span class="muted">관찰 필요</span>'}</li>
        <li>성장 여지가 큰 능력: ${lv >= 3 ? esc(rep.growthUpside.join(', ')) : '<span class="muted">집중 관찰 필요</span>'}</li>
        <li>포지션 적성: ${rep.posApt ? esc(rep.posApt) : '<span class="muted">집중 관찰 필요</span>'}</li>
        <li>프로 적응 가능성: ${rep.adaptability != null ? `${rep.adaptability}/100` : '<span class="muted">집중 관찰 필요</span>'}</li>
        <li>성장 유형: ${e.devType ? esc(DEV_TYPES[e.devType].label) : '<span class="muted">파악하지 못함(정밀 분석 시 확인 가능)</span>'}</li>
      </ul>
      ${table(['능력', '추정 현재', '추정 잠재'], ratingRows, 'num-tbl')}` : '<p class="muted">아직 우리 스카우트가 보지 못한 선수입니다. 공개 정보(학교·포지션·체격)만 알 수 있습니다.</p>'}
      <div class="actions" style="margin-top:8px">${acts}</div>
      <p class="muted small">추정치는 오차를 포함합니다. 조사 단계가 높을수록, 해당 분야 스카우트 능력이 좋을수록 오차가 줄어듭니다. 예산은 정확도와 발견 범위를 높일 뿐 선수의 실제 재능을 바꾸지 않습니다.</p>
    </section>
    <section class="card"><h3>아마추어 경력</h3>
      ${careerBlock(p)}
      <h4>경력 이력</h4>
      <ul class="list small">${(a.history || []).map(h => `<li>${h.year} · ${esc(h.event)}</li>`).join('')}</ul>
      <h4>최근 시즌 기록 <small class="muted">(가상 기록)</small></h4>
      ${statRows.length ? table(p.isPitcher ? ['연도', '소속', '경기', '이닝', 'ERA', '삼진', '볼넷', '승'] : ['연도', '소속', '경기', '타석', '타율', '홈런', '볼넷', '삼진', '도루'], statRows, 'num-tbl') : '<p class="muted">기록 없음</p>'}
      ${lv >= 2 && (p.injuryHistory || []).length ? `<h4>부상 이력</h4><ul class="list small">${p.injuryHistory.map(h => `<li>${h.year} ${esc(h.name)} (${h.days}일)</li>`).join('')}</ul>` : ''}
    </section>
  </div>`}`;
}

// ---------------- 4. 스카우팅 보고서 ----------------
function scoutingView(s) {
  const t = userTeam(s);
  resetScoutingYear(s, t);
  const sc = t.scouting;
  const board = Object.values(s.amateurs).filter(p => levelOf(t, p.id) && (eligibility(s, p).ok || p.amateur.status === 'drafted'))
    .map(p => ({ p, rep: scoutingReport(s, t, p) })).sort((a, b) => b.rep.overall - a.rep.overall).slice(0, 30);
  const prospects = Object.values(s.amateurs).filter(p => levelOf(t, p.id) && !eligibility(s, p).ok && p.amateur.status === 'active').length;
  return `${tabs('scouting')}
  <section class="card">
    <h2>스카우팅 보고서</h2>
    <div class="kpis">
      <div class="kpi"><span>예산</span><b>${money(sc.budget - sc.spent)}</b><small>사용 ${money(sc.spent)} / ${money(sc.budget)}</small></div>
      <div class="kpi"><span>파악한 참가 선수</span><b>${Object.values(s.amateurs).filter(p => levelOf(t, p.id) && eligibility(s, p).ok).length}</b></div>
      <div class="kpi"><span>정밀 분석 완료</span><b>${Object.values(sc.reports).filter(x => x.level >= 4).length}</b></div>
      <div class="kpi"><span>저학년 관찰 선수</span><b>${prospects}</b><small>내년 이후 후보</small></div>
    </div>
    ${resultBox('scouting')}
  </section>
  <div class="grid2">
    <section class="card"><h3>스카우트</h3>
      ${table(['이름', '담당', '타격', '투수', '수비', '잠재력', '신체', '부상', '정확도'], t.scouts.map(x => [esc(x.name), esc(x.region), r(x.hitting), r(x.pitching), r(x.fielding), r(x.potential), r(x.physical), r(x.injury), r(x.accuracy)]), 'num-tbl')}
      <p class="muted small">해당 분야 능력이 가장 좋은 스카우트의 평가가 반영됩니다. 담당 지역 스카우팅은 발견 확률이 높습니다.</p>
      <h4>지역 스카우팅 <small class="muted">(${scoutCost(s, 'region').toLocaleString()}만원 · 숨은 선수 발견)</small></h4>
      <div class="actions">${REGIONS.map(g => `<button class="btn small" data-region="${esc(g)}">${esc(g)}${sc.regions[g] ? ` (${sc.regions[g]})` : ''}</button>`).join('')}</div>
    </section>
    <section class="card"><h3>활동 기록</h3>
      ${sc.log.length ? table(['날짜', '활동', '비용'], sc.log.slice(0, 20).map(x => [esc(String(x.date).slice(5) || x.date), esc(x.note), money(x.cost)])) : '<p class="muted">아직 활동이 없습니다.</p>'}
    </section>
  </div>
  <section class="card"><h3>우리 구단 평가 순위 (상위 30명)</h3>
    ${table(['#', '이름', '유형', '포지션', '나이', '종합', '추정 현재', '추정 잠재', '단계', '부상 위험', '예상 순위'], board.map(({ p, rep }, i) => [i + 1, plink(p), esc(typeKo(entryType(s, p))), esc(POS_KO[p.pos]), p.age, `<b>${rep.grade}</b> ${rep.overall}`, r(rep.est.ovr), r(rep.est.potential), SCOUT_LEVELS[rep.level], esc(rep.injury), rep.expectedPick ?? '-']), 'num-tbl')}
  </section>`;
}

// ---------------- 5. 지명 화면 ----------------
function liveView(s) {
  const d = s.draft, t = userTeam(s);
  if (d.status === 'upcoming') return `${tabs('live')}<section class="card"><p>${isDraftDue(s) ? '드래프트 일자입니다.' : '드래프트가 아직 열리지 않았습니다.'}</p>${isDraftDue(s) ? '<button class="btn primary" data-act="startDraft">드래프트 시작</button>' : ''}${resultBox('live')}</section>`;
  const pk = currentPick(s);
  const myTurn = pk && pk.teamId === t.id;
  const nextMine = d.picks.slice(d.cursor).find(x => x.teamId === t.id);
  const avail = Object.values(s.amateurs).filter(p => eligibility(s, p).ok).map(p => ({ p, rep: scoutingReport(s, t, p) }))
    .sort((a, b) => (b.rep.est ? b.rep.overall : -1) - (a.rep.est ? a.rep.overall : -1)).slice(0, 25);
  const log = d.picks.filter(x => x.aid || x.passed).slice(-24).reverse();
  return `${tabs('live')}
  <section class="card">
    <h2>${d.year} 드래프트 ${d.status === 'done' ? '<span class="tag">종료</span>' : ''}</h2>
    ${pk ? `<p class="big">${pk.round}라운드 ${pk.inRound}번째 (전체 ${pk.no}순위) · 지명 구단: ${teamChip(getTeam(s, pk.teamId), false)} ${pk.teamId !== pk.origTeamId ? `<small class="muted">(${esc(getTeam(s, pk.origTeamId).short)} 지명권 양도)</small>` : ''}</p>` : '<p>모든 지명이 끝났습니다. <a href="#/draft/contracts">신인 계약 현황</a>에서 계약을 진행하세요.</p>'}
    ${pk ? `<div class="actions">
      ${myTurn ? '<b class="pos">우리 구단 순번입니다. 아래 목록이나 선수 상세 화면에서 지명하세요.</b>' : `<button class="btn primary" data-act="runUntil">우리 순번까지 진행</button>`}
      ${myTurn && ruleValue(draftRules(s).allowPass) ? '<button class="btn danger" data-act="pass">지명 포기</button>' : ''}
      <button class="btn ghost" data-act="autoDraft">남은 지명 AI 위임</button>
    </div>
    <p class="small muted">다음 우리 순번: ${nextMine ? `${nextMine.round}라운드 (전체 ${nextMine.no}순위)` : '없음'}</p>` : ''}
    ${resultBox('live')}
  </section>
  <div class="grid2">
    <section class="card"><h3>남은 선수 (우리 평가순)</h3>
      ${table(['이름', '유형', '포지션', '나이', '종합', '추정 잠재', '단계', ''], avail.map(({ p, rep }) => [plink(p), esc(typeKo(entryType(s, p))), esc(POS_KO[p.pos]), p.age, rep.est ? `<b>${rep.grade}</b> ${rep.overall}` : '?', rep.est ? r(rep.est.potential) : '?', SCOUT_LEVELS[rep.level], myTurn ? `<button class="btn small" data-pick="${esc(p.id)}">지명</button>` : '']), 'num-tbl')}
    </section>
    <section class="card"><h3>지명 기록 (최근)</h3>
      ${table(['순위', '라운드', '구단', '선수', '포지션', '유형'], log.map(x => [x.no, x.round, teamChip(getTeam(s, x.teamId)), x.passed ? '<span class="muted">지명 포기</span>' : plink(findPlayer(s, x.aid) || { id: x.aid, name: x.name }), x.pos ? esc(POS_KO[x.pos]) : '-', esc(typeKo(x.type))]), 'num-tbl')}
    </section>
  </div>`;
}

// ---------------- 6. 구단별 결과 ----------------
function resultsView(s, params) {
  const years = Object.keys(s.draftHistory || {}).map(Number).sort((a, b) => b - a);
  if (!years.length) return `${tabs('results')}<section class="card"><p class="muted">아직 끝난 드래프트가 없습니다.</p></section>`;
  const year = Number(params[1]) || years[0];
  const teamId = params[2] || s.userTeamId;
  const h = s.draftHistory[year];
  if (!h) return `${tabs('results')}<section class="card"><p class="muted">${year}년 드래프트 기록이 없습니다.</p></section>`;
  const picks = h.picks.filter(x => x.teamId === teamId);
  const statusOf = x => {
    if (x.passed) return '지명 포기';
    const p = s.players[x.aid];
    if (p) return p.retired ? '은퇴' : p.teamId === teamId ? (p.devPlayer ? '육성' : p.squad === '입단예정' ? '입단 예정' : `소속(${p.squad})`) : p.teamId ? `이적(${getTeam(s, p.teamId)?.short})` : '방출';
    return SIGN_KO[x.status] || x.status;
  };
  const summary = s.teams.map(t => {
    const ps = h.picks.filter(x => x.teamId === t.id);
    const types = {};
    for (const x of ps.filter(x => x.aid)) types[x.type] = (types[x.type] || 0) + 1;
    return [teamChip(t), ps.filter(x => x.aid).length, ps.filter(x => x.status === 'signed').length, ps.filter(x => x.passed).length, TYPE_ORDER.map(k => types[k] || 0).join(' / ')];
  });
  return `${tabs('results')}
  <section class="card">
    <div class="row between wrap"><h2>${year} 드래프트 결과</h2>
      <div class="row"><select id="resYear">${years.map(y => `<option value="${y}" ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select>
      <select id="resTeam">${s.teams.map(t => `<option value="${esc(t.id)}" ${t.id === teamId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></div></div>
    ${table(['순위', '라운드', '선수', '포지션', '유형', '계약금', '현재 상태'], picks.map(x => [x.no, x.round, x.passed ? '-' : (s.players[x.aid] ? `<a href="#/player/${esc(x.aid)}" class="plink">${esc(x.name)}</a>` : esc(x.name || '-')), x.pos ? esc(POS_KO[x.pos]) : '-', esc(typeKo(x.type)), x.bonus != null ? money(x.bonus) : '-', esc(statusOf(x))]), 'num-tbl')}
  </section>
  <section class="card"><h3>구단별 요약</h3>
    ${table(['구단', '지명', '계약', '포기', `유형별 (${TYPE_ORDER.map(k => typeKo(k).replace('4년제 대학 ', '')).join(' / ')})`], summary)}
    <p class="muted small">참가 선수 ${h.poolSize ?? '-'}명</p>
  </section>`;
}

// ---------------- 7. 신인 계약 현황 ----------------
function contractsView(s) {
  const d = s.draft, t = userTeam(s);
  const fund = rookieFund(s, t, d.year);
  const mine = Object.values(d.signings || {}).filter(x => x.teamId === t.id).sort((a, b) => a.no - b.no);
  const rows = mine.map(sg => {
    const p = findPlayer(s, sg.aid);
    const form = sg.status === 'pending' ? `<form class="form rookieForm" data-aid="${esc(sg.aid)}" style="margin:0"><input name="bonus" type="number" min="0" step="100" value="${sg.ask}"> <button class="btn small primary">제시</button> <button type="button" class="btn small danger" data-giveup="${esc(sg.aid)}">포기</button></form>` : '';
    return [sg.no, sg.round, p ? plink(p) : esc(sg.aid), p ? esc(POS_KO[p.pos]) : '-', money(sg.ask), sg.lastOffer != null ? money(sg.lastOffer) : '-', `${sg.offers}/3`, `<b>${SIGN_KO[sg.status]}</b>${sg.bonus != null && sg.status === 'signed' ? ` ${money(sg.bonus)}` : ''}`, form];
  });
  const league = s.teams.map(x => {
    const list = Object.values(d.signings || {}).filter(y => y.teamId === x.id);
    const f = rookieFund(s, x, d.year);
    return [teamChip(x), list.length, list.filter(y => y.status === 'signed').length, list.filter(y => y.status === 'refused').length, list.filter(y => y.status === 'pending').length, money(f.spent)];
  });
  const devMine = (d.devSignings || []).filter(x => x.teamId === t.id);
  return `${tabs('contracts')}
  <section class="card">
    <h2>${d.year} 신인 계약 현황</h2>
    <div class="kpis">
      <div class="kpi"><span>신인 계약 예산</span><b>${money(fund.budget - fund.spent)}</b><small>사용 ${money(fund.spent)} / ${money(fund.budget)}</small></div>
      <div class="kpi"><span>계약 완료</span><b>${mine.filter(x => x.status === 'signed').length}</b><small>지명 ${mine.length}명</small></div>
      <div class="kpi"><span>협상 중</span><b>${mine.filter(x => x.status === 'pending').length}</b></div>
      <div class="kpi"><span>육성 선수 계약</span><b>${devMine.length}</b><small><a href="#/dev/devroster">육성 선수 관리</a></small></div>
    </div>
    <p class="small">연봉은 최저 연봉, 계약 기간 ${ruleValue(draftRules(s).rookieContractYears)}년. 협상은 선수당 최대 3번이며, 금액만으로 계약이 보장되지 않습니다(진학·해외 진출을 고려하는 선수는 거절할 수 있음). 계약을 마친 선수는 오프시즌 개장 때 로스터에 등록됩니다.</p>
    <label class="small"><input type="checkbox" id="autoSign" ${s.settings?.autoRookieSign !== false ? 'checked' : ''} style="width:auto"> 계약 마감 때 남은 협상은 구단 실무진이 기준 조건으로 마무리 (해제하면 미계약 선수는 계약 무산)</label>
    ${resultBox('contracts')}
    ${mine.length ? table(['순위', '라운드', '선수', '포지션', '희망 계약금', '최근 제시', '협상', '상태', '제시'], rows, 'num-tbl') : `<p class="muted">${d.status === 'done' ? '지명한 선수가 없습니다.' : '드래프트가 끝나면 지명 선수와 계약을 진행합니다.'}</p>`}
  </section>
  ${d.status === 'done' ? `<section class="card"><h3>리그 신인 계약 현황</h3>${table(['구단', '지명', '계약', '무산', '협상 중', '계약금 합계'], league)}</section>` : ''}`;
}

export function render(s, view, params) {
  if (!s.draft) return noDraft(s);
  const sub = params[0] || 'main';
  if (sub === 'pool') return poolView(s);
  if (sub === 'player') return playerView(s, params[1]);
  if (sub === 'scouting') return scoutingView(s);
  if (sub === 'live') return liveView(s);
  if (sub === 'results') return resultsView(s, params);
  if (sub === 'contracts') return contractsView(s);
  return mainView(s);
}

let lastSub = null;
export function bind(root, s, view, params) {
  const sub = params[0] || 'main';
  if (sub !== lastSub) { ui.lastResult = {}; lastSub = sub; }
  const on = (sel, ev, fn) => root.querySelectorAll(sel).forEach(el => el.addEventListener(ev, e => { if (ev !== 'change') e.preventDefault(); fn(el, e); }));
  const key = sub === 'player' ? 'player' : sub;
  on('[data-act="startDraft"]', 'click', () => { const pk = run(key, st => userStartDraft(st), () => '드래프트를 시작했습니다.'); if (pk !== null) location.hash = '#/draft/live'; });
  on('[data-act="autoDraft"]', 'click', () => { run(key, st => userFinishDraftAuto(st), () => '남은 지명을 AI 판단으로 진행했습니다.'); toast('드래프트 종료'); });
  on('[data-act="runUntil"]', 'click', () => run('live', st => runUntilUser(st), pk => (pk ? `우리 순번입니다 (${pk.round}라운드 ${pk.no}순위).` : '드래프트가 끝났습니다.')));
  on('[data-act="pass"]', 'click', () => run('live', st => { passPick(st, st.userTeamId); return runUntilUser(st); }, () => '지명을 포기했습니다.'));
  on('[data-pick]', 'click', el => {
    const aid = el.dataset.pick;
    run(key, st => { const pk = makePick(st, st.userTeamId, aid); runUntilUser(st); return pk; }, pk => `${pk.name} 지명 완료 (${pk.round}라운드 ${pk.no}순위)`);
    if (sub === 'player') location.hash = '#/draft/live';
  });
  on('[data-scout]', 'click', el => run('player', st => scoutAmateur(st, st.userTeamId, params[1], el.dataset.scout), lv => `조사 완료: ${SCOUT_LEVELS[lv]} 단계`));
  on('[data-region]', 'click', el => run('scouting', st => scoutRegion(st, st.userTeamId, el.dataset.region), found => `${el.dataset.region} 지역에서 새 선수 ${found.length}명 발견`));
  on('#fType', 'change', el => { ui.type = el.value; act(() => null); });
  on('#fPos', 'change', el => { ui.pos = el.value; act(() => null); });
  on('#fSort', 'change', el => { ui.sort = el.value; act(() => null); });
  on('#fKnown', 'change', el => { ui.known = el.checked; act(() => null); });
  on('#resYear', 'change', el => { location.hash = `#/draft/results/${el.value}/${params[2] || s.userTeamId}`; });
  on('#resTeam', 'change', el => { location.hash = `#/draft/results/${params[1] || ''}/${el.value}`; });
  on('#autoSign', 'change', el => act(st => { st.settings.autoRookieSign = el.checked; }));
  on('.rookieForm', 'submit', form => {
    const aid = form.dataset.aid;
    const bonus = Number(new FormData(form).get('bonus'));
    act(st => {
      try {
        const res = userRookieOffer(st, aid, bonus);
        const nm = findPlayer(st, aid)?.name;
        ui.lastResult.contracts = res.result === 'invalid' ? { ok: false, title: '제시할 수 없습니다', lines: res.errors.map(esc) }
          : res.result === 'accept' ? { ok: true, title: `${nm} 입단 계약 완료 (계약금 ${money(bonus)})`, lines: [] }
          : res.result === 'refused' ? { ok: false, title: `${nm}: 입단을 거부했습니다 (협상 3회 결렬).`, lines: [] }
          : res.result === 'reject' ? { ok: false, title: `${nm}: 제시액이 너무 낮다며 거절했습니다.`, lines: [`희망 계약금 ${money(res.sg.ask)}`] }
          : { ok: false, title: `${nm}: 조금 더 생각해 보겠다고 합니다.`, lines: [`수정 희망 계약금 ${money(res.counter)}`] };
      } catch (e) { ui.lastResult.contracts = { ok: false, title: e.message, lines: [] }; }
    });
  });
  on('[data-giveup]', 'click', el => run('contracts', st => userGiveUpRookie(st, el.dataset.giveup), () => '계약을 포기했습니다. 선수는 아마추어로 돌아갑니다.'));
}
export { devCandidates };
