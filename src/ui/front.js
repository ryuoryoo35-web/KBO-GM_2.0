// 프런트 오피스 화면 (12종): 계약 현황 · 계약 상세 · 연봉 협상 · FA 시장 · FA 제안 · 트레이드 시장 · 트레이드 협상
//                         · 외국인 시장 · 외국인 스카우팅 · 방출/웨이버 · 연봉 총액(재정) · 계약 이력/영입 기록
// 화면은 표시와 입력만 담당하고, 모든 판단·검증은 core/front-office.js 와 engines/* 에서 한다.
import { esc, teamChip, playerLink, r, table, money, toast } from './dom.js';
import { userTeam, getTeam } from '../core/game-state.js';
import { POS_KO } from '../engines/player.js';
import { act } from './store.js';
import {
  CONTRACT_TYPES, CONTRACT_STATUS, STRATEGIES, contractOf, salaryIn, yearsLeft, remainingGuaranteed, faEligible, faExpectedYear, faRequiredSeasons,
  faGrade, financeSummary, marketValue, releasePreview, perfScore, careerSummary, contractYear, rulesOf, capPayroll, minSalary
} from '../engines/contracts.js';
import { playerAsk, RESULT_KO, teamPower, expectedRole } from '../engines/negotiation.js';
import { playerTradeValue, tradeWindowOpen } from '../engines/trade.js';
import { scoutedOvr, scoutedRating, foreignSlots, usdToManwon, SCOUT_SD } from '../engines/foreign.js';
import {
  userRenewalOffer, userNonTender, submitOffer, withdrawOffer, scoutPlayer, userProposeTrade, confirmTrade, cancelPendingTrade,
  respondProposal, waivePlayer, claimWaiver, waiverOrder
} from '../core/front-office.js';
import { RULE_SOURCES, ruleValue } from '../data/league-rules.js';
import { educationLabel } from '../engines/amateur.js';
import { picksOwnedBy, pickLabel, pickValue, draftRules } from '../engines/draft.js';
import { avg, ops, era, ipString, fmt3, fmt2 } from '../core/stats.js';

const TABS = [
  ['fa', 'FA 시장'], ['trade', '트레이드'], ['foreign', '외국인 시장'], ['release', '방출·웨이버'],
  ['contracts', '계약 관리'], ['offers', '받은 제안'], ['log', '이적 기록'], ['finance', '연봉 총액·재정']
];
const TX_KO = { renew: '재계약', 'fa-declare': 'FA 선언', 'fa-sign': 'FA 계약', 'foreign-sign': '외국인 계약', 'free-sign': '자유계약 영입', trade: '트레이드', waiver: '웨이버 공시', claim: '웨이버 클레임', release: '방출', 'non-tender': '재계약 포기', 'draft-sign': '신인 계약', 'dev-sign': '육성 선수 계약', 'dev-promote': '정식 선수 등록', callup: '1군 등록', option: '1군 말소' };
const CAT_KO = { salary: '연봉', foreign: '외국인 연봉', bonus: '계약금', release: '방출 잔여 비용', compPaid: 'FA 보상금 지급', compRecv: 'FA 보상금 수령', options: '옵션·인센티브', penalty: '샐러리캡 제재금', scouting: '스카우팅' };
const METRIC_KO = { pa: '타석', outs: '아웃카운트', g: '경기', postseason: '팀 포스트시즌 진출', award: '개인 수상' };

// 화면 사이에 유지되는 입력 상태(게임 상태 아님)
const ui = { tradeTeam: null, give: new Set(), get: new Set(), givePicks: new Set(), getPicks: new Set(), tradeResult: null, lastResult: {}, waiveConfirm: null, logScope: 'mine' };

const m = s => s.market;
const pos = p => esc(POS_KO[p.pos] || p.pos);
const statLine = (s, p) => {
  const cur = s.seasonStats?.[p.id];
  const last = cur || (p.career || []).filter(x => x.year === (p.career[p.career.length - 1]?.year)).reduce((a, x) => x, null);
  if (!last) return '<span class="muted">기록 없음</span>';
  if (p.isPitcher) return last.pit?.outs ? `${ipString(last.pit.outs)}이닝 ERA ${fmt2(era(last.pit))} ${last.pit.w}승 ${last.pit.sv}세이브` : '-';
  return last.bat?.pa ? `타율 ${fmt3(avg(last.bat))} ${last.bat.hr}홈런 OPS ${fmt3(ops(last.bat))}` : '-';
};
const careerLine = p => {
  const c = careerSummary(p);
  if (!c.seasons) return '<span class="muted">-</span>';
  return p.isPitcher ? `${c.seasons}시즌 ${ipString(c.outs)}이닝 ERA ${c.outs ? fmt2(c.er * 27 / c.outs) : '-'} ${c.w}승 ${c.sv}세이브` : `${c.seasons}시즌 타율 ${c.ab ? fmt3(c.h / c.ab) : '-'} ${c.hr}홈런`;
};
const keyRatings = p => p.isPitcher ? `구속 ${p.pitch.velocity} · 구위 ${r(p.pitch.stuff)} · 제구 ${r(p.pitch.control)} · 체력 ${r(p.pitch.stamina)}` : `컨택 ${r(p.bat.contact)} · 파워 ${r(p.bat.power)} · 선구 ${r(p.bat.eye)} · 주력 ${r(p.bat.speed)}`;
const typeTag = c => c ? `<span class="tag">${esc(CONTRACT_TYPES[c.type] || c.type)}</span>` : '<span class="muted">없음</span>';

function tabs(active) {
  return `<div class="tabs">${TABS.map(([k, l]) => `<a href="${k === 'offers' ? '#/offers' : `#/front/${k}`}" class="${k === active ? 'on' : ''}">${l}</a>`).join('')}</div>`;
}
function phaseNote(s) {
  if (s.phase === 'offseason' && s.offseason && !s.offseason.done) return `<p class="small">오프시즌 이적 시장 <b>${m(s).day}/${s.offseason.days}일차</b> · 진행은 <a href="#/dashboard">홈</a>에서 합니다.</p>`;
  if (s.phase === 'offseason') return '<p class="small muted">이적 시장이 마감되었습니다. 홈에서 다음 시즌을 시작하세요.</p>';
  if (s.phase === 'postseason') return '<p class="small muted">포스트시즌 중에는 계약·트레이드를 할 수 없습니다.</p>';
  const w = tradeWindowOpen(s);
  return `<p class="small muted">정규시즌 중: 자유계약 선수 영입·웨이버·외국인 교체(연 ${rulesOf(s).foreign.replacementsPerYear}회)가 가능합니다. 트레이드 ${w.open ? `마감일 ${ruleValue(rulesOf(s).tradeDeadline)}까지 가능` : '마감'}.</p>`;
}
function resultBox(key) {
  const x = ui.lastResult[key];
  if (!x) return '';
  return `<div class="card ${x.ok ? '' : 'error'}"><b>${esc(x.title)}</b>${x.lines?.length ? `<ul class="list">${x.lines.map(l => `<li>${l}</li>`).join('')}</ul>` : ''}</div>`;
}

// ---------------- 1. 선수단 계약 현황 ----------------
function contractsView(s) {
  const t = userTeam(s);
  const year = contractYear(s);
  const ps = t.roster.map(id => s.players[id]).sort((a, b) => salaryIn(contractOf(s, b), year) - salaryIn(contractOf(s, a), year));
  const rows = ps.map(p => {
    const c = contractOf(s, p);
    const active = c && c.status === 'active';
    return [playerLink(p, p.foreign ? ' <small class="tag">외</small>' : ''), pos(p), p.age, r(p.ovr), typeTag(active ? c : null),
      active ? money(salaryIn(c, year) || salaryIn(c, c.startYear)) : '<span class="muted">미계약</span>', active ? `${c.startYear}~${c.endYear}` : '-', active ? `${yearsLeft(s, c)}년` : '-',
      active ? money(c.totalValue) : '-', active ? money(remainingGuaranteed(s, c)) : '-',
      p.foreign ? '<span class="muted">해당 없음</span>' : faEligible(s, p) ? '<b>자격 보유</b>' : `${faExpectedYear(s, p)}년 후 (${p.faService}/${faRequiredSeasons(s, p)}시즌)`,
      `<a href="#/front/contract/${esc(p.id)}">상세</a>`];
  });
  const mk = m(s);
  const ren = (mk.renewals || []).map(id => ({ p: s.players[id], neg: mk.negotiations[id] })).filter(x => x.p && x.neg);
  const renRows = ren.map(({ p, neg }) => [playerLink(p), pos(p), p.age, r(p.ovr), neg.kind === 'foreignRenew' ? '외국인 재계약' : '연봉 협상',
    esc({ open: '협상 중', signed: '계약 완료', holdout: '결렬(연봉 조정 예정)', arbitrated: '연봉 조정', nonTender: '재계약 포기', declaredFA: 'FA 선언', walked: '결렬', released: '계약 종료' }[neg.status] || neg.status),
    neg.status === 'open' ? `<a class="btn small" href="#/front/negotiate/${esc(p.id)}">협상</a>` : '']);
  return `${phaseNote(s)}
    ${ren.length ? `<div class="card"><h3>재계약 대상 (${ren.filter(x => x.neg.status === 'open').length}명 협상 대기)</h3>${table(['이름', '포지션', '나이', 'OVR', '구분', '상태', ''], renRows)}</div>` : ''}
    <div class="card"><h3>${teamChip(t, false)} 선수단 계약 (${year}년 기준)</h3>${table(['이름', '포지션', '나이', 'OVR', '유형', '연봉', '기간', '잔여', '총액', '잔여 보장', 'FA', ''], rows)}</div>`;
}

// ---------------- 2. 선수 계약 상세 ----------------
function contractDetail(s, pid) {
  const p = s.players[pid];
  if (!p) return '<div class="card error">선수를 찾을 수 없습니다.</div>';
  const c = contractOf(s, p);
  const t = p.teamId && getTeam(s, p.teamId);
  const all = (p.contractHistory || []).map(id => s.contracts[id]).filter(Boolean);
  const salRows = c ? Object.entries(c.salaryByYear).map(([y, v]) => [y, money(v), c.paid?.[y] ? money(Math.round(c.paid[y])) : '-', c.optionsPaid?.[y] ? money(c.optionsPaid[y]) : '-']) : [];
  const isMine = p.teamId === s.userTeamId;
  return `<div class="card"><h2>${playerLink(p)} 계약 상세</h2>
    <p>${t ? teamChip(t, false) : '<span class="tag">무소속</span>'} · ${pos(p)} · ${p.age}세 · OVR ${r(p.ovr)} · ${esc(p.personality)} · ${esc(educationLabel(p))}${p.foreign ? ` · ${esc(p.nationality)}${p.asia ? ' (아시아쿼터)' : ''}` : ''}</p>
    ${c ? `<div class="kpis">
      <div class="kpi"><span>계약 유형</span><b>${esc(CONTRACT_TYPES[c.type])}</b><small>${esc(CONTRACT_STATUS[c.status])}</small></div>
      <div class="kpi"><span>기간</span><b>${c.years}년</b><small>${c.startYear}~${c.endYear} · 잔여 ${yearsLeft(s, c)}년</small></div>
      <div class="kpi"><span>총액(최대)</span><b>${money(c.totalValue)}</b><small>보장 ${money(c.guaranteed)}</small></div>
      <div class="kpi"><span>계약금</span><b>${money(c.signingBonus)}</b><small>${c.usd ? `${c.usd.toLocaleString()}달러` : ''}</small></div>
      <div class="kpi"><span>잔여 보장액</span><b>${money(remainingGuaranteed(s, c))}</b><small>방출 시 부담</small></div>
      <div class="kpi"><span>FA</span><b>${p.foreign ? '-' : faEligible(s, p) ? '자격 보유' : `${faExpectedYear(s, p)}년 후`}</b><small>${p.foreign ? '외국인' : `등록 ${p.faService}시즌 · FA ${p.faCount}회`}</small></div>
    </div>
    <h4>연도별 연봉</h4>${table(['연도', '연봉', '지급액', '옵션·인센티브 지급'], salRows)}
    <h4>옵션 · 인센티브 (비보장)</h4>
    ${c.options.length || c.incentives.length ? `<ul class="list">${c.options.map(o => `<li>옵션: 시즌 ${METRIC_KO[o.metric]} ${o.threshold} 이상 → ${money(o.amount)}</li>`).join('')}${c.incentives.map(o => `<li>인센티브: ${METRIC_KO[o.metric]} → ${money(o.amount)}</li>`).join('')}</ul>` : '<p class="muted">없음</p>'}
    <h4>계약 이력</h4><ul class="list">${c.history.map(h => `<li>${h.year}${h.date ? ` (${esc(h.date)})` : ''} · ${esc(h.event)} ${h.note ? `— ${esc(h.note)}` : ''}</li>`).join('')}</ul>` : '<p class="muted">현재 유효한 계약이 없습니다.</p>'}
    <div class="actions">${isMine ? `<a class="btn" href="#/front/release">방출·웨이버 검토</a>` : ''}${m(s).negotiations[p.id]?.status === 'open' ? `<a class="btn primary" href="#/front/negotiate/${esc(p.id)}">연봉 협상</a>` : ''}</div>
  </div>
  <div class="grid2">
    <div class="card"><h3>지난 계약</h3>${table(['계약', '구단', '유형', '기간', '총액', '상태'], all.map(x => [esc(x.id), teamChip(getTeam(s, x.teamId)), esc(CONTRACT_TYPES[x.type]), `${x.startYear}~${x.endYear}`, money(x.totalValue), esc(CONTRACT_STATUS[x.status])]))}</div>
    <div class="card"><h3>소속 이력</h3><ul class="list">${(p.teamHistory || []).map(h => `<li>${h.year}${h.date ? ` ${esc(h.date)}` : ''} · ${esc(h.how)} · ${h.from ? esc(getTeam(s, h.from)?.short) : '-'} → ${h.to ? esc(getTeam(s, h.to)?.short) : '무소속'}</li>`).join('') || '<li class="muted">없음</li>'}</ul></div>
  </div>`;
}

// ---------------- 3. 연봉 협상 ----------------
function factorRows(s, p, teamId, ask) {
  const t = getTeam(s, teamId);
  const pf = perfScore(s, p);
  const rec = t.record; const pct = rec.w + rec.l ? rec.w / (rec.w + rec.l) : 0.5;
  const f = financeSummary(s, teamId);
  const pr = p.prefs || {};
  return [
    ['최근 성적', `${statLine(s, p)} <small class="muted">(평가 ${pf >= 0 ? '+' : ''}${pf.toFixed(2)})</small>`],
    ['통산 성적', careerLine(p)],
    ['나이 · 능력 · 잠재력', `${p.age}세 · OVR ${r(p.ovr)} · 잠재 ${r(p.potential)}`],
    ['시장 가치(추정)', money(marketValue(s, p))],
    ['FA 자격', p.foreign ? '외국인' : faEligible(s, p) ? '보유' : `${faExpectedYear(s, p)}년 후 취득 예정`],
    ['만족도', `${p.satisfaction ?? 60}/100`],
    ['구단 재정', `${esc(t.wealth)} · 사용 가능 예산 ${money(f.available)}`],
    ['팀 성적', `${rec.w}승 ${rec.l}패 (${fmt3(pct)})`],
    ['선호 성향', `돈 ${pr.money} · 안정 ${pr.security} · 우승 ${pr.winning} · 출전 ${pr.playing} · 의리 ${pr.loyalty}`],
    ['요구 조건', `연 ${money(ask.aav)} · ${ask.years}년 희망${ask.reasons?.length ? ` <small class="muted">(${esc(ask.reasons.join(', '))})</small>` : ''}`]
  ];
}
function negotiateView(s, pid) {
  const p = s.players[pid];
  const neg = m(s).negotiations[pid];
  if (!p || !neg) return '<div class="card error">협상 대상이 아닙니다.</div>';
  const foreign = neg.kind === 'foreignRenew';
  const ask = neg.ask;
  const open = neg.status === 'open';
  const log = (neg.log || []).map(x => [x.round, `${x.offer.years}년 · ${money(x.offer.aav)}`, esc(RESULT_KO[x.result] || x.result), x.counter ? `${x.counter.years}년 · ${money(x.counter.aav)}` : '-']);
  return `<div class="card"><h2>${playerLink(p)} ${foreign ? '외국인 재계약' : '연봉 협상'}</h2>
    ${table(['항목', '내용'], factorRows(s, p, neg.teamId, ask))}
    <p class="small">남은 인내심: <b>${Math.max(0, neg.patience)}</b> · 상태: <b>${esc(neg.status)}</b>${foreign && neg.prevUsd ? ` · 직전 연봉 ${neg.prevUsd.toLocaleString()}달러` : ''}</p>
    ${open ? `<form class="form" id="negForm">
      <label>계약 기간(년) <input name="years" type="number" min="1" max="${foreign ? 3 : 6}" value="${ask.years}"></label>
      ${foreign ? `<label>연봉(달러) <input name="usd" type="number" step="10000" min="50000" value="${Math.round(ask.aav / ruleValue(rulesOf(s).foreign.usdToManwon) / 10000) * 10000}"></label>`
        : `<label>연봉(만원) <input name="aav" type="number" step="100" min="${minSalary(s)}" value="${Math.round(ask.aav * 0.92 / 100) * 100}"></label>
           <label>계약금(만원) <input name="signingBonus" type="number" step="100" min="0" value="0"></label>`}
      <button class="btn primary" type="submit">제시</button>
      <button class="btn ghost" type="button" data-act="nontender">재계약 포기</button>
    </form>` : '<p class="muted">협상이 종료되었습니다.</p>'}
    ${resultBox('neg')}
    <h4>협상 기록</h4>${table(['라운드', '구단 제시', '선수 반응', '선수 역제안'], log)}
  </div>`;
}

// ---------------- 4. FA 시장 ----------------
function negStatus(s, pid) {
  const st = m(s).status[pid];
  const offers = m(s).offers[pid] || [];
  const mine = offers.find(o => o.teamId === s.userTeamId);
  if (!st) return '-';
  if (!st.open) return st.signedWith ? `계약: ${teamChip(getTeam(s, st.signedWith))}` : '종료';
  if (st.blocked.includes(s.userTeamId)) return '<span class="neg">협상 거부</span>';
  return `제안 ${offers.length}건${mine ? ' (내 제안 있음)' : ''} · 결정 ${st.decisionDay}일차 전후`;
}
function faView(s) {
  const mk = m(s);
  const kind = ui.faTab || 'fa';
  const ids = kind === 'fa' ? mk.fa : mk.freeAgents;
  const rows = ids.map(id => s.players[id]).filter(p => p && !p.teamId).sort((a, b) => b.ovr - a.ovr).map(p => {
    const st = mk.status[p.id];
    const ask = st?.ask || playerAsk(s, p, null, 'fa');
    const pr = p.prefs || {};
    const likes = [pr.winning >= 1.2 ? '우승 전력' : null, pr.playing >= 1.2 ? '출전 기회' : null, pr.money >= 1.2 ? '금액' : null, pr.security >= 1.15 ? '장기 보장' : null].filter(Boolean).join('·') || '균형';
    return [playerLink(p), p.age, pos(p), statLine(s, p), careerLine(p), keyRatings(p), money(marketValue(s, p)), money(ask.aav), `${ask.years}년`,
      `${esc(pr.homeCity || '-')} 연고 · ${likes}${p.lastTeamId ? ` · 전 소속 ${esc(getTeam(s, p.lastTeamId)?.short)}` : ''}${st?.grade ? ` · <b>${st.grade}등급</b>` : ''}`,
      negStatus(s, p.id), st?.open ? `<a class="btn small" href="#/front/fa-offer/${esc(p.id)}">제안</a>` : ''];
  });
  return `${phaseNote(s)}
    <div class="tabs"><a href="#" data-fatab="fa" class="${kind === 'fa' ? 'on' : ''}">FA 선언 선수 ${mk.fa.length}</a><a href="#" data-fatab="free" class="${kind === 'free' ? 'on' : ''}">자유계약(무소속) ${mk.freeAgents.length}</a></div>
    <div class="card"><h3>${kind === 'fa' ? 'FA 시장' : '자유계약 선수'}</h3>
    <p class="muted small">FA 자격: 고졸 ${rulesOf(s).fa.seasonsHighSchool}시즌·대졸 ${rulesOf(s).fa.seasonsCollege}시즌 (출처: ${esc(RULE_SOURCES.faYears.split(':')[0])}). 1시즌 인정 기준 1군 등록 ${ruleValue(rulesOf(s).fa.seasonDays)}일은 게임 기본값입니다. 다른 구단 FA 영입 시 등급별 보상금을 원소속 구단에 지급합니다(보상 선수 지명은 미구현).</p>
    ${rows.length ? table(['이름', '나이', '포지션', '최근 성적', '통산', '주요 능력', '시장 가치', '요구 연봉', '희망 기간', '선호', '협상 상태', ''], rows) : '<p class="muted">해당 선수가 없습니다.</p>'}</div>`;
}

// ---------------- 5. FA 계약 제안 ----------------
function faOfferView(s, pid) {
  const p = s.players[pid];
  const st = m(s).status[pid];
  if (!p || !st || p.foreign) return '<div class="card error">FA·자유계약 선수가 아닙니다. 외국인 선수는 외국인 시장에서 제안하세요.</div>';
  const ask = st.ask;
  const mine = (m(s).offers[pid] || []).find(o => o.teamId === s.userTeamId);
  const role = expectedRole(s, p, s.userTeamId);
  const pw = teamPower(s, s.userTeamId).rank01;
  const comp = st.kind === 'fa' && st.prevTeam && st.prevTeam !== s.userTeamId ? Math.round((rulesOf(s).fa.compensation[st.grade] || 0) * (st.prevSalary || 0)) : 0;
  const d = mine || { years: ask.years, aav: ask.aav, signingBonus: 0, options: [], incentives: [] };
  return `<div class="card"><h2>${playerLink(p)} 계약 제안</h2>
    ${table(['항목', '내용'], [
      ['선수', `${p.age}세 · ${pos(p)} · OVR ${r(p.ovr)} · 잠재 ${r(p.potential)} · ${esc(p.personality)}`],
      ['최근 / 통산', `${statLine(s, p)} / ${careerLine(p)}`],
      ['요구', `연 ${money(ask.aav)} · ${ask.years}년 (시장 가치 ${money(marketValue(s, p))})`],
      ['우리 구단 매력', `전력 순위 지표 ${(pw * 100).toFixed(0)}/100 · 예상 역할 ${role >= 1 ? '주전' : role >= 0.5 ? '플래툰/백업' : '후보'} · 연고지 ${esc(userTeam(s).city)}${p.prefs?.homeCity === userTeam(s).city ? ' (선수 선호 지역)' : ''}`],
      ['보상금', st.grade ? `${st.grade}등급 · 다른 구단 영입 시 ${money(comp)} 지급` : '없음(자유계약)'],
      ['경쟁', `현재 ${(m(s).offers[pid] || []).length}개 구단 제안 · 결정 ${st.decisionDay}일차 전후`]
    ])}
    <form class="form" id="offerForm">
      <label>기간(년) <input name="years" type="number" min="1" max="${ruleValue(rulesOf(s).fa.maxYears)}" value="${d.years}"></label>
      <label>연봉(연평균, 만원) <input name="aav" type="number" step="100" value="${d.aav}"></label>
      <label>계약금(총액, 만원) <input name="signingBonus" type="number" step="100" min="0" value="${d.signingBonus || 0}"></label>
      <label>옵션: ${p.isPitcher ? '아웃카운트' : '타석'} <input name="optThreshold" type="number" min="0" value="${d.options?.[0]?.threshold || (p.isPitcher ? (p.pos === 'SP' ? 420 : 150) : 400)}"> 이상 시 <input name="optAmount" type="number" step="100" min="0" value="${d.options?.[0]?.amount || 0}">만원</label>
      <label>인센티브: 팀 포스트시즌 진출 시 <input name="incAmount" type="number" step="100" min="0" value="${d.incentives?.[0]?.amount || 0}">만원</label>
      <p class="small muted">총액 = 연봉×기간 + 계약금 (보장) + 옵션·인센티브 (비보장). 금액만으로 결정되지 않으며 기간·보장 비중·구단 전력·출전 기회·연고지·의리가 함께 평가됩니다.</p>
      <button class="btn primary" type="submit">${mine ? '제안 수정' : '제안'}</button>
      ${mine ? '<button class="btn ghost" type="button" data-act="withdraw">제안 철회</button>' : ''}
    </form>
    ${resultBox('offer')}</div>`;
}
function readOffer(form, p) {
  const f = Object.fromEntries(new FormData(form));
  const o = { years: Number(f.years), aav: Number(f.aav), signingBonus: Number(f.signingBonus || 0), options: [], incentives: [] };
  if (Number(f.optAmount) > 0) o.options.push({ metric: p.isPitcher ? 'outs' : 'pa', threshold: Number(f.optThreshold), amount: Number(f.optAmount) });
  if (Number(f.incAmount) > 0) o.incentives.push({ metric: 'postseason', amount: Number(f.incAmount) });
  if (f.usd) o.usd = Number(f.usd);
  return o;
}

// ---------------- 6. 트레이드 시장 ----------------
function tradeView(s) {
  const mk = m(s);
  const me = userTeam(s);
  const w = tradeWindowOpen(s);
  const props = (mk.proposals || []).filter(x => x.status === 'open');
  const teamRows = s.teams.filter(t => t.id !== me.id).map(t => {
    const top = t.roster.map(id => s.players[id]).sort((a, b) => b.ovr - a.ovr).slice(0, 3).map(p => `${esc(p.name)}(${p.ovr})`).join(', ');
    return [teamChip(t, false), esc(STRATEGIES[t.strategy] || t.strategy), `${t.record.w}-${t.record.l}`, money(financeSummary(s, t.id).available), top, `<a class="btn small" href="#/front/trade-deal/${esc(t.id)}">협상</a>`];
  });
  const names = ids => ids.map(id => playerLink(s.players[id])).join(', ');
  return `${phaseNote(s)}
    ${!w.open ? `<div class="card error">${esc(w.reason)}</div>` : ''}
    ${mk.pendingTrade ? `<div class="card"><h3>최종 승인 대기</h3><p>${teamChip(getTeam(s, mk.pendingTrade.deal.b))}: 내줄 선수 ${names(mk.pendingTrade.deal.aGives)} ↔ 받을 선수 ${names(mk.pendingTrade.deal.bGives)}</p>
      <div class="actions"><button class="btn primary" data-act="confirmTrade">최종 승인</button><button class="btn ghost" data-act="cancelTrade">취소</button></div></div>` : ''}
    ${props.length ? `<div class="card"><h3>받은 트레이드 제안</h3>${table(['구단', '받을 선수', '내줄 선수', '기한', ''], props.map(pr => [teamChip(getTeam(s, pr.from)), names(pr.give), names(pr.get), `${pr.expires}일차`, `<button class="btn small primary" data-prop="${esc(pr.id)}" data-ok="1">수락</button> <button class="btn small ghost" data-prop="${esc(pr.id)}" data-ok="0">거절</button>`]))}</div>` : ''}
    ${resultBox('trade')}
    <div class="card"><h3>트레이드 상대 구단</h3>${table(['구단', '운영 전략', '성적', '예산 여유', '주요 선수', ''], teamRows)}
    <p class="muted small">AI 구단은 전략에 따라 선수 가치를 다르게 봅니다: 우승 도전형은 즉시 전력, 리빌딩·육성형은 젊은 선수와 잠재력, 재정 안정형은 연봉 부담을 중시합니다. 트레이드된 선수는 ${30}일 동안 다시 트레이드할 수 없습니다.</p></div>`;
}

// ---------------- 7. 트레이드 협상 ----------------
function tradeDealView(s, teamId) {
  const other = getTeam(s, teamId);
  if (!other || teamId === s.userTeamId) return '<div class="card error">상대 구단을 선택하세요.</div>';
  if (ui.tradeTeam !== teamId) { ui.tradeTeam = teamId; ui.give = new Set(); ui.get = new Set(); ui.givePicks = new Set(); ui.getPicks = new Set(); ui.tradeResult = null; }
  const me = userTeam(s);
  const row = (p, side, set) => {
    const c = contractOf(s, p);
    return [`<input type="checkbox" data-side="${side}" value="${esc(p.id)}" ${set.has(p.id) ? 'checked' : ''}>`, playerLink(p, p.foreign ? ' <small class="tag">외</small>' : ''), pos(p), p.age, r(p.ovr), r(p.potential),
      c ? `${money(salaryIn(c, contractYear(s)) || salaryIn(c, c.startYear))} · ${yearsLeft(s, c)}년` : '-', p.injury ? `<span class="neg">부상 ${Math.round(p.injury.days)}일</span>` : '',
      playerTradeValue(s, p, teamId).toFixed(1)];
  };
  const sort = list => list.map(id => s.players[id]).sort((a, b) => b.ovr - a.ovr);
  const res = ui.tradeResult;
  return `${phaseNote(s)}<div class="card"><h2>트레이드 협상: ${teamChip(other, false)} <small class="muted">${esc(STRATEGIES[other.strategy])}</small></h2>
    <p class="small">선택: 내줄 선수 <b>${ui.give.size}</b>명${ui.givePicks.size ? ` + 지명권 ${ui.givePicks.size}장` : ''} · 받을 선수 <b>${ui.get.size}</b>명${ui.getPicks.size ? ` + 지명권 ${ui.getPicks.size}장` : ''} (다대다 가능) <button class="btn primary" data-act="propose">제안하기</button> <button class="btn ghost" data-act="clearDeal">선택 초기화</button></p>
    ${res ? `<div class="card ${res.ok ? '' : 'error'}"><b>${esc(res.title)}</b><ul class="list">${res.lines.map(l => `<li>${l}</li>`).join('')}</ul>${res.counter ? '<button class="btn" data-act="applyCounter">역제안 반영</button>' : ''}${res.accept ? '<button class="btn primary" data-act="confirmTrade">최종 승인</button>' : ''}</div>` : ''}
    <div class="grid2">
      <div><h3>내 선수 (${esc(me.short)})</h3>${table(['', '이름', '포지션', '나이', 'OVR', '잠재', '연봉·잔여', '상태', '상대 평가'], sort(me.roster).map(p => row(p, 'give', ui.give)))}</div>
      <div><h3>상대 선수 (${esc(other.short)})</h3>${table(['', '이름', '포지션', '나이', 'OVR', '잠재', '연봉·잔여', '상태', '상대 평가'], sort(other.roster).map(p => row(p, 'get', ui.get)))}</div>
    </div>
    ${draftRules(s).pickTrading ? `<div class="grid2">
      <div><h3>내 신인 지명권</h3>${pickRows(s, me.id, 'givePick', ui.givePicks, teamId)}</div>
      <div><h3>상대 신인 지명권</h3>${pickRows(s, other.id, 'getPick', ui.getPicks, teamId)}</div>
    </div><p class="muted small">지명권 트레이드는 확인된 사례가 있는 규정입니다(출처: ${esc(RULE_SOURCES.draft?.title || '')}). 지명권 가치 평가는 게임 판단 기준입니다.</p>` : ''}</div>`;
}
function pickRows(s, teamId, side, set, evalTeam) {
  const ks = picksOwnedBy(s, teamId).filter(k => Number(k.split(':')[0]) >= s.year).sort();
  if (!ks.length) return '<p class="muted">거래 가능한 지명권이 없습니다.</p>';
  return table(['', '지명권', '상대 평가'], ks.map(k => [`<input type="checkbox" data-pickside="${side}" value="${esc(k)}" ${set.has(k) ? 'checked' : ''}>`, esc(pickLabel(s, k)), pickValue(s, k, evalTeam).toFixed(1)]));
}

// ---------------- 8. 외국인 시장 ----------------
function foreignView(s) {
  const mk = m(s);
  const me = s.userTeamId;
  const sl = foreignSlots(s, me);
  const rows = mk.foreignPool.map(id => s.players[id]).filter(p => p && !p.teamId).map(p => {
    const sc = scoutedOvr(s, p, me);
    const ll = p.lastLeague || {};
    const line = p.kboExperience ? `KBO 경력 · ${statLine(s, p)}` : ll.league ? (p.isPitcher ? `${ll.league} ${ll.season ?? ''} ERA ${ll.era} ${ll.ip}이닝 ${ll.so}K` : `${ll.league} ${ll.season ?? ''} 타율 ${fmt3(ll.avg)} ${ll.hr}홈런`) : '-';
    return [playerLink(p), `${esc(p.nationality)}${p.asia ? ' <small class="tag">아시아</small>' : ''}`, p.age, pos(p), `${p.throws === 'L' ? '좌' : '우'}투${p.bats === 'L' ? '좌' : p.bats === 'S' ? '양' : '우'}타`,
      sc.exact ? `<b>${sc.est}</b>` : `${sc.est} <small class="muted">(${sc.lo}~${sc.hi})</small>`, line, `${(p.askUsd || 0).toLocaleString()}달러 <small class="muted">(${money(usdToManwon(s, p.askUsd || 0))})</small>`,
      `${p.wantYears || 1}년`, sc.level >= 2 || p.kboExperience ? r(p.adaptability ?? 50) : '?', p.injuryProne >= 65 ? '높음' : p.injuryProne <= 35 ? '낮음' : '보통', esc(p.personality),
      `${(mk.offers[p.id] || []).length}개 구단`, `<a class="btn small" href="#/front/scout/${esc(p.id)}">스카우팅·제안</a>`];
  });
  return `${phaseNote(s)}<div class="card"><h3>외국인 선수 시장</h3>
    <p class="small">보유 현황: 외국인 <b>${sl.regular}/${sl.maxRegular}</b> · 아시아쿼터 <b>${sl.asia}/${sl.maxAsia}</b> · 스카우팅 ${mk.scoutActions}/${rulesOf(s).scouting.actionsPerOffseason}회 사용</p>
    <p class="muted small">규정: 외국인 3명 + 아시아쿼터 1명 보유, 아시아쿼터 신규 계약 최대 ${rulesOf(s).foreign.asiaMaxUsd.toLocaleString()}달러 (출처: ${esc(RULE_SOURCES.foreign.split(':')[0])}). 신규 외국인 상한 ${ruleValue(rulesOf(s).foreign.newForeignMaxUsd).toLocaleString()}달러와 환율(1달러=${ruleValue(rulesOf(s).foreign.usdToManwon) * 10000}원)은 게임 기본값입니다. 능력치는 스카우팅 단계에 따라 오차가 있습니다.</p>
    ${rows.length ? table(['이름', '국적', '나이', '포지션', '투타', '추정 OVR', '직전 리그 성적', '요구 연봉', '희망 기간', '적응력', '부상 위험', '성격', '경쟁', ''], rows) : '<p class="muted">후보가 없습니다. 오프시즌에 새 후보가 등록됩니다.</p>'}</div>`;
}

// ---------------- 9. 외국인 스카우팅 ----------------
function scoutView(s, pid) {
  const p = s.players[pid];
  if (!p || !p.foreign) return '<div class="card error">외국인 후보가 아닙니다.</div>';
  const me = s.userTeamId;
  const sc = scoutedOvr(s, p, me);
  const R = (k, v) => r(scoutedRating(s, p, me, k, v));
  const ratings = p.isPitcher
    ? [['구속', `${p.pitch.velocity + (sc.exact ? 0 : Math.round((scoutedRating(s, p, me, 'velo', 60) - 60) / 3))}km/h`], ['구위', R('stuff', p.pitch.stuff)], ['무브먼트', R('movement', p.pitch.movement)], ['제구', R('control', p.pitch.control)], ['체력', R('stamina', p.pitch.stamina)], ['구종', p.pitch.pitches.map(x => esc(x.name)).join(', ')]]
    : [['컨택', R('contact', p.bat.contact)], ['파워', R('power', p.bat.power)], ['선구안', R('eye', p.bat.eye)], ['삼진 회피', R('avoidK', p.bat.avoidK)], ['주력', R('speed', p.bat.speed)], ['수비', R('range', p.field.range)]];
  const st = m(s).status[pid];
  const mine = (m(s).offers[pid] || []).find(o => o.teamId === me);
  const lv = sc.level;
  return `<div class="card"><h2>${playerLink(p)} 스카우팅 리포트</h2>
    <p>${esc(p.nationality)}${p.asia ? ' (아시아쿼터)' : ''} · ${p.age}세 · ${pos(p)} · ${esc(p.personality)}</p>
    <p class="small">스카우팅 단계 <b>${lv}/3</b> (능력치 오차 ±${SCOUT_SD[lv]}) · 추정 OVR <b>${sc.est}</b>${sc.exact ? '' : ` (${sc.lo}~${sc.hi})`}</p>
    ${table(['능력', '추정치'], [...ratings, ['적응력', lv >= 2 || p.kboExperience ? r(p.adaptability ?? 50) : '스카우팅 2단계 이상 필요'], ['부상 위험', lv >= 1 || p.kboExperience ? (p.injuryProne >= 65 ? '높음' : p.injuryProne <= 35 ? '낮음' : '보통') : '스카우팅 1단계 이상 필요']])}
    <div class="actions">${!p.kboExperience && lv < 3 && m(s).open ? `<button class="btn" data-act="scout">스카우팅 ${lv + 1}단계 진행 (${money(rulesOf(s).scouting.costPerLevel)})</button>` : ''}</div>
    ${st?.open && !p.teamId ? `<h4>계약 제안</h4><form class="form" id="foreignForm">
      <label>기간(년) <input name="years" type="number" min="1" max="3" value="${mine?.years || p.wantYears || 1}"></label>
      <label>연봉(달러) <input name="usd" type="number" step="10000" value="${mine?.usd || p.askUsd}"></label>
      <p class="small muted">요구 ${(p.askUsd || 0).toLocaleString()}달러 · ${p.wantYears || 1}년 희망 · 현재 ${(m(s).offers[pid] || []).length}개 구단 제안</p>
      <button class="btn primary" type="submit">${mine ? '제안 수정' : '제안'}</button>
    </form>` : '<p class="muted">계약 제안을 받을 수 없는 상태입니다.</p>'}
    ${resultBox('offer')}</div>`;
}

// ---------------- 10. 방출 · 웨이버 ----------------
function releaseView(s) {
  const t = userTeam(s);
  const mk = m(s);
  const ps = t.roster.map(id => s.players[id]).sort((a, b) => a.ovr - b.ovr);
  const rows = ps.map(p => {
    const pv = releasePreview(s, p);
    const confirm = ui.waiveConfirm === p.id;
    return [playerLink(p), pos(p), p.age, r(p.ovr), `${pv.yearsLeft}년`, money(pv.remaining), money(pv.contract?.guaranteed || 0), `${pv.satisfaction}`, money(pv.marketValue),
      pv.claimLikely ? '<span class="pos">클레임 가능성 있음</span>' : '낮음', money(pv.costIfUnclaimed),
      confirm ? `<button class="btn small primary" data-waive="${esc(p.id)}">공시 확정</button> <button class="btn small ghost" data-act="cancelWaive">취소</button>` : `<button class="btn small" data-preWaive="${esc(p.id)}">웨이버 공시</button>`];
  });
  const order = waiverOrder(s, null).map((id, i) => `${i + 1}. ${esc(getTeam(s, id).short)}`).join(' ');
  const wl = mk.waivers.map(w => {
    const p = s.players[w.pid];
    const mineClaim = w.claims.includes(s.userTeamId);
    return [playerLink(p), teamChip(getTeam(s, w.from)), pos(p), p.age, r(p.ovr), money(w.remaining), `${w.daysLeft}일`, w.from === s.userTeamId ? '<span class="muted">내가 공시</span>' : mineClaim ? '클레임 신청함' : `<button class="btn small" data-claim="${esc(p.id)}">클레임 신청</button>`];
  });
  return `${phaseNote(s)}${resultBox('release')}
    <div class="card"><h3>웨이버 공시 선수</h3>
    <p class="muted small">공시 기간 ${ruleValue(rulesOf(s).waiver.days)}일(게임 기본값). 우선순위는 직전 성적 역순: ${order}. 클레임 구단은 남은 계약을 그대로 승계하고, 아무도 데려가지 않으면 원소속 구단이 잔여 보장액을 지급하고 방출됩니다.</p>
    ${wl.length ? table(['이름', '공시 구단', '포지션', '나이', 'OVR', '잔여 보장액', '남은 기간', ''], wl) : '<p class="muted">공시 중인 선수가 없습니다.</p>'}</div>
    <div class="card"><h3>내 선수 방출 검토</h3>
    <p class="muted small">방출해도 계약이 비용 없이 사라지지 않습니다. 잔여 보장액(남은 연봉)이 재정에 손실로 기록되며, 베테랑·리더 방출 시 팀 사기가 떨어집니다.</p>
    ${table(['이름', '포지션', '나이', 'OVR', '잔여 기간', '잔여 연봉', '총 보장액', '만족도', '시장 가치', '타 구단 클레임', '미클레임 시 비용', ''], rows)}</div>`;
}

// ---------------- 11. 구단 연봉 총액 · 재정 ----------------
function financeView(s) {
  const t = userTeam(s);
  const f = financeSummary(s, t.id);
  const pct = Math.min(100, Math.round(f.capUsed / f.cap * 100));
  const fin = t.finance || {};
  const sp = f.spent;
  // 오프시즌 재계약 협상 중인 선수의 예상 연봉(요구액 기준) — 아직 계약 전이라 총 연봉에 포함되지 않음
  const mk = m(s);
  const pend = (mk.renewals || []).filter(id => ['open', 'holdout'].includes(mk.negotiations[id]?.status)).map(id => mk.negotiations[id].ask.aav);
  const pendSum = pend.reduce((a, b) => a + b, 0);
  const league = s.teams.map(x => { const g = financeSummary(s, x.id); return [teamChip(x), esc(STRATEGIES[x.strategy]), esc(x.wealth), money(g.payroll), money(g.capUsed), `${Math.round(g.capUsed / g.cap * 100)}%`, money(g.budget), `<span class="${g.available < 0 ? 'neg' : ''}">${money(g.available)}</span>`]; });
  return `${phaseNote(s)}<div class="card"><h2>${teamChip(t, false)} 재정 (${f.year}년)</h2>
    <div class="kpis">
      <div class="kpi"><span>선수단 총 연봉</span><b>${money(f.payroll)}</b><small>국내 ${money(f.domestic)} · 외국인 ${money(f.foreign)}</small></div>
      ${pend.length ? `<div class="kpi"><span>재계약 협상 중</span><b>${money(pendSum)}</b><small>${pend.length}명 요구액 합계(미포함)</small></div>` : ''}
      <div class="kpi"><span>잔여 보장액</span><b>${money(f.guaranteedFuture)}</b><small>모든 계약 남은 연봉</small></div>
      <div class="kpi"><span>연간 예산</span><b>${money(f.budget)}</b><small>재정 규모 ${esc(t.wealth)}</small></div>
      <div class="kpi"><span>사용 가능 예산</span><b class="${f.available < 0 ? 'neg' : 'pos'}">${money(f.available)}</b><small>${f.available < 0 ? (f.budgetRoom >= 0 ? '자금 부족(현금·신용 한도)' : '예산 초과') : '여유'} · <a href="#/club/dash">구단 재정</a></small></div>
      <div class="kpi"><span>샐러리캡</span><b>${pct}%</b><small>${money(f.capUsed)} / ${money(f.cap)}</small></div>
      <div class="kpi"><span>연속 초과</span><b>${f.overStreak}회</b><small>제재금 ${rulesOf(s).salaryCap.penaltyRates.map(x => `${x * 100}%`).join('·')}</small></div>
    </div>
    <div class="capbar"><i style="width:${pct}%"></i></div>
    <h4>올해 지출 내역</h4>${table(['항목', '금액'], [['지급된 국내 연봉', money(Math.round(sp.salary))], ['지급된 외국인 연봉', money(Math.round(sp.foreign))], ['계약금(FA 등)', money(sp.bonus)], ['FA 보상금 지급', money(sp.compPaid)], ['FA 보상금 수령(수입)', sp.compRecv ? `-${money(sp.compRecv)}` : '0만'], ['방출 잔여 비용', money(sp.release)], ['옵션·인센티브', money(sp.options)], ['샐러리캡 제재금', money(sp.penalty)], ['스카우팅', money(sp.scouting)]])}
    <h4>예정 지출(계약된 연봉)</h4>${table(['연도', '금액'], Object.entries(f.futureByYear).sort().map(([y, v]) => [y, money(v)]))}
    <p class="muted small">샐러리캡: 외국인·신인을 제외한 상위 ${rulesOf(s).salaryCap.topN}명의 연봉 + 옵션 실지급액 + FA 계약금 연평균 안분액. 연도별 상한 ${Object.entries(rulesOf(s).salaryCap.byYear).map(([y, v]) => `${y} ${money(v)}`).join(', ')} (출처: ${esc(RULE_SOURCES.salaryCap.split(':')[0])}, 제외 대상 출처: ${esc(RULE_SOURCES.capExclusions.split(':')[0])}). 2029년 이후는 연 5% 인상 가정(게임 기본값). 연간 예산 계수는 게임 기본값입니다.</p>
  </div>
  <div class="grid2">
    <div class="card"><h3>연도별 샐러리캡 기록</h3>${table(['연도', '상한', '산입액', '초과', '제재금', '총지출', '예산'], (fin.capHistory || []).map(h => [h.year, money(h.cap), money(h.used), h.over ? `<span class="neg">${money(h.over)}</span>` : '-', h.penalty ? money(h.penalty) : '-', money(Math.round(h.spent)), money(h.budget)]))}</div>
    <div class="card"><h3>최근 재정 기록</h3>${table(['연도', '항목', '금액', '내용'], (fin.ledger || []).slice(-25).reverse().map(l => [l.year, esc(CAT_KO[l.cat] || l.cat), money(l.amount), esc(l.note)]))}</div>
  </div>
  <div class="card"><h3>리그 구단 연봉 비교</h3>${table(['구단', '전략', '재정', '총 연봉', '캡 산입액', '캡 소진율', '예산', '사용 가능'], league)}</div>`;
}

// ---------------- 12. 계약 이력 · 영입 기록 ----------------
function logView(s) {
  const scope = ui.logScope;
  const list = (s.transactions || []).filter(x => scope === 'all' || x.teamId === s.userTeamId || x.otherTeamId === s.userTeamId).slice(-200).reverse();
  const rows = list.map(x => [esc(x.date), esc(TX_KO[x.type] || x.type), teamChip(getTeam(s, x.teamId)), x.pids.map((id, i) => s.players[id] ? playerLink(s.players[id]) : esc(x.names[i])).join(', '), esc(x.note)]);
  const trades = (s.tradeHistory || []).slice(-30).reverse().map(tr => [tr.year, esc(tr.date || ''), teamChip(getTeam(s, tr.a)), tr.aGives.map(id => esc(tr.names[id])).join(', '), teamChip(getTeam(s, tr.b)), tr.bGives.map(id => esc(tr.names[id])).join(', ')]);
  return `<div class="card"><h3>계약 이력 · 영입 기록</h3>
    <div class="tabs"><a href="#" data-scope="mine" class="${scope === 'mine' ? 'on' : ''}">내 구단</a><a href="#" data-scope="all" class="${scope === 'all' ? 'on' : ''}">리그 전체</a></div>
    ${rows.length ? table(['일자', '구분', '구단', '선수', '내용'], rows) : '<p class="muted">기록이 없습니다.</p>'}</div>
    <div class="card"><h3>트레이드 기록</h3>${trades.length ? table(['연도', '일자', '구단 A', 'A가 내준 선수', '구단 B', 'B가 내준 선수'], trades) : '<p class="muted">트레이드 기록이 없습니다.</p>'}</div>`;
}

// ---------------- 라우팅 ----------------
const VIEWS = {
  contracts: s => contractsView(s), contract: (s, p) => contractDetail(s, p[1]), negotiate: (s, p) => negotiateView(s, p[1]),
  fa: s => faView(s), 'fa-offer': (s, p) => faOfferView(s, p[1]), trade: s => tradeView(s), 'trade-deal': (s, p) => tradeDealView(s, p[1]),
  offers: s => offersView(s), foreign: s => foreignView(s), scout: (s, p) => scoutView(s, p[1]), release: s => releaseView(s), finance: s => financeView(s), log: s => logView(s)
};
/** 받은 제안 · 진행 중인 제안 한곳에 모아 보기(트레이드 제안 수락·거절은 트레이드 화면과 같은 명령) */
function offersView(s) {
  const mk = m(s), me = s.userTeamId;
  const names = ids => ids.map(id => playerLink(s.players[id])).join(', ') || '-';
  const props = (mk?.proposals || []).filter(x => x.status === 'open');
  const myFaOffers = Object.entries(mk?.offers || {}).filter(([, list]) => list.some(o => o.teamId === me)).map(([pid]) => s.players[pid]).filter(Boolean);
  const myFas = (mk?.fa || []).map(id => s.players[id]).filter(p => p && p.lastTeamId === me);
  const ren = (mk?.renewals || []).filter(id => mk.negotiations?.[id]?.status === 'open').map(id => s.players[id]).filter(Boolean);
  return `${phaseNote(s)}
    ${mk?.pendingTrade ? `<div class="card"><h3>최종 승인 대기 트레이드</h3><p>${teamChip(getTeam(s, mk.pendingTrade.deal.b))}: 내줄 선수 ${names(mk.pendingTrade.deal.aGives)} ↔ 받을 선수 ${names(mk.pendingTrade.deal.bGives)}</p>
      <div class="actions"><button class="btn primary" data-act="confirmTrade">최종 승인</button><button class="btn ghost" data-act="cancelTrade">취소</button></div></div>` : ''}
    <div class="card"><h3>받은 트레이드 제안 (${props.length})</h3>${props.length ? table(['구단', '받을 선수', '내줄 선수', '기한', ''], props.map(pr => [teamChip(getTeam(s, pr.from)), names(pr.give), names(pr.get), `${pr.expires}일차`, `<button class="btn small primary" data-prop="${esc(pr.id)}" data-ok="1">수락</button> <button class="btn small ghost" data-prop="${esc(pr.id)}" data-ok="0">거절</button>`])) : '<p class="muted">받은 트레이드 제안이 없습니다. AI 구단 제안은 트레이드 기간 중에 도착합니다.</p>'}</div>
    ${resultBox('trade')}
    <div class="card"><h3>우리가 낸 FA·자유계약 제안 (${myFaOffers.length})</h3>${myFaOffers.length ? table(['선수', '나이', 'OVR', '협상 상태', ''], myFaOffers.map(p => [playerLink(p), p.age, r(p.ovr), negStatus(s, p.id), `<a class="btn small" href="#/front/fa-offer/${esc(p.id)}">제안 보기</a>`])) : '<p class="muted">진행 중인 제안이 없습니다. <a href="#/front/fa">FA 시장</a>에서 제안할 수 있습니다.</p>'}</div>
    <div class="card"><h3>FA 선언한 우리 선수 (${myFas.length})</h3>${myFas.length ? table(['선수', '나이', 'OVR', '받은 제안·상태', ''], myFas.map(p => [playerLink(p), p.age, r(p.ovr), negStatus(s, p.id), mk.status[p.id]?.open ? `<a class="btn small" href="#/front/fa-offer/${esc(p.id)}">잔류 제안</a>` : ''])) : '<p class="muted">없습니다.</p>'}</div>
    <div class="card"><h3>연봉 협상 대기 (${ren.length})</h3>${ren.length ? table(['선수', '나이', 'OVR', ''], ren.map(p => [playerLink(p), p.age, r(p.ovr), `<a class="btn small" href="#/front/negotiate/${esc(p.id)}">협상</a>`])) : '<p class="muted">없습니다.</p>'}</div>`;
}
const PARENT = { offers: 'offers', contract: 'contracts', negotiate: 'contracts', 'fa-offer': 'fa', 'trade-deal': 'trade', scout: 'foreign' };

export function render(s, view, params) {
  if (view === 'offers') params = ['offers', ...params];
  const sub = VIEWS[params[0]] ? params[0] : 'contracts';
  // 다른 화면으로 이동하면 이전 화면의 결과 메시지를 지운다
  const route = params.join('/');
  if (ui.route !== route) { ui.route = route; ui.lastResult = {}; ui.waiveConfirm = null; }
  return `<nav class="subnav" aria-label="이적시장 화면">${tabs(PARENT[sub] || sub)}</nav>${VIEWS[sub](s, params)}`;
}

/** 명령 실행 후 결과 메시지를 설정하고 화면을 다시 그린다 (메시지가 한 박자 늦게 보이지 않도록 한 번에 처리) */
function run(key, fn, okTitle) {
  let out = null;
  act(st => {
    try { out = fn(st); if (okTitle) ui.lastResult[key] = { ok: true, title: okTitle(out), lines: [] }; }
    catch (e) { ui.lastResult[key] = { ok: false, title: e.message, lines: [] }; }
  });
  return out;
}
/** 결과 객체를 메시지로 바꾸는 명령 (협상·제안·트레이드) */
function runWith(fn, toResult) {
  act(st => {
    try { toResult(fn(st)); }
    catch (e) { toResult(null, e); }
  });
}

export function bind(root, s, view, params) {
  const sub = params[0];
  const pid = params[1];
  const on = (sel, ev, fn) => root.querySelectorAll(sel).forEach(el => el.addEventListener(ev, e => { e.preventDefault(); fn(el, e); }));
  // 연봉 협상
  on('#negForm', 'submit', form => {
    const f = Object.fromEntries(new FormData(form));
    runWith(st => userRenewalOffer(st, pid, { years: Number(f.years), aav: Number(f.aav || 0), signingBonus: Number(f.signingBonus || 0), usd: f.usd ? Number(f.usd) : undefined }), (res, err) => {
      ui.lastResult.neg = err ? { ok: false, title: err.message, lines: [] } : res.result === 'invalid' ? { ok: false, title: '제시 조건 오류', lines: res.errors.map(esc) }
        : { ok: res.result === 'accept', title: `선수 반응: ${res.label}`, lines: res.counter ? [`역제안: ${res.counter.years}년 · ${money(res.counter.aav)}`] : [] };
    });
  });
  on('[data-act="nontender"]', 'click', () => { run('neg', st => userNonTender(st, pid), () => '재계약을 포기했습니다. 선수는 시장으로 나갑니다.'); toast('재계약 포기'); });
  // FA 제안
  on('#offerForm', 'submit', form => {
    const p = s.players[pid];
    runWith(st => submitOffer(st, pid, readOffer(form, p)), (res, err) => {
      ui.lastResult.offer = err ? { ok: false, title: err.message, lines: [] } : res.status === 'invalid' ? { ok: false, title: '제안 조건 오류', lines: res.errors.map(esc) } : { ok: res.status !== 'refused' && res.status !== 'rejected', title: res.message, lines: [] };
    });
  });
  on('[data-act="withdraw"]', 'click', () => run('offer', st => withdrawOffer(st, pid), () => '제안을 철회했습니다.'));
  on('[data-fatab]', 'click', el => { ui.faTab = el.dataset.fatab; act(() => null); });
  // 외국인
  on('[data-act="scout"]', 'click', () => run('offer', st => scoutPlayer(st, pid), lv => `스카우팅 ${lv}단계 완료`));
  on('#foreignForm', 'submit', form => {
    const f = Object.fromEntries(new FormData(form));
    runWith(st => submitOffer(st, pid, { years: Number(f.years), usd: Number(f.usd) }), (res, err) => {
      ui.lastResult.offer = err ? { ok: false, title: err.message, lines: [] } : res.status === 'invalid' ? { ok: false, title: '제안 조건 오류', lines: res.errors.map(esc) } : { ok: res.status === 'pending' || res.status === 'signed', title: res.message, lines: [] };
    });
  });
  // 트레이드
  on('input[data-side]', 'change', el => { const set = el.dataset.side === 'give' ? ui.give : ui.get; el.checked ? set.add(el.value) : set.delete(el.value); });
  on('input[data-pickside]', 'change', el => { const set = el.dataset.pickside === 'givePick' ? ui.givePicks : ui.getPicks; el.checked ? set.add(el.value) : set.delete(el.value); });
  on('[data-act="clearDeal"]', 'click', () => { ui.give = new Set(); ui.get = new Set(); ui.givePicks = new Set(); ui.getPicks = new Set(); ui.tradeResult = null; act(() => null); });
  on('[data-act="propose"]', 'click', () => {
    const nm = id => esc(s.players[id]?.name);
    runWith(st => userProposeTrade(st, pid, [...ui.give], [...ui.get], [...ui.givePicks], [...ui.getPicks]), (res, err) => {
    if (err) { ui.tradeResult = { ok: false, title: err.message, lines: [] }; return; }
    if (res.result === 'invalid' || res.result === 'duplicate') ui.tradeResult = { ok: false, title: '제안할 수 없습니다', lines: res.errors.map(esc) };
    else if (res.result === 'accept') ui.tradeResult = { ok: true, accept: true, title: '상대 구단이 수락했습니다. 최종 승인하면 트레이드가 실행됩니다.', lines: res.ev.reasons.map(esc).concat([`가치 평가(상대 기준): 받는 쪽 ${res.ev.gain} / 주는 쪽 ${res.ev.loss}`]) };
    else if (res.result === 'counter') {
      ui.tradeResult = { ok: false, title: '상대 구단 역제안', lines: res.ev.reasons.map(esc).concat([`가치 평가(상대 기준): 받는 쪽 ${res.ev.gain} / 필요 ${res.ev.need}`]), counter: res.counter };
      if (res.counter) ui.tradeResult.lines.push(res.counter.type === 'add' ? `요구: ${nm(res.counter.pid)} 추가` : `조정: 상대가 ${nm(res.counter.pid)} 제외`);
      else ui.tradeResult.lines.push('맞출 수 있는 역제안을 찾지 못했습니다.');
    } else ui.tradeResult = { ok: false, title: '상대 구단이 거절했습니다', lines: res.ev.reasons.map(esc).concat([`가치 평가(상대 기준): 받는 쪽 ${res.ev.gain} / 주는 쪽 ${res.ev.loss}`]) };
    });
  });
  on('[data-act="applyCounter"]', 'click', () => {
    const c = ui.tradeResult?.counter;
    if (c) { ui.give = new Set(c.incoming); ui.get = new Set(c.outgoing); ui.tradeResult = null; act(() => null); }
  });
  on('[data-act="confirmTrade"]', 'click', () => {
    let done = false;
    runWith(st => confirmTrade(st), (rec, err) => { if (err) ui.tradeResult = { ok: false, title: err.message, lines: [] }; else { done = true; ui.tradeResult = null; ui.give = new Set(); ui.get = new Set(); ui.givePicks = new Set(); ui.getPicks = new Set(); } });
    if (done) { toast('트레이드 완료'); location.hash = '#/front/log'; }
  });
  on('[data-act="cancelTrade"]', 'click', () => run('trade', st => cancelPendingTrade(st), () => '승인 대기 트레이드를 취소했습니다.'));
  on('[data-prop]', 'click', el => run('trade', st => respondProposal(st, el.dataset.prop, el.dataset.ok === '1'), out => (out ? '트레이드가 완료되었습니다.' : '제안을 거절했습니다.')));
  // 방출·웨이버
  on('[data-prewaive]', 'click', el => { ui.waiveConfirm = el.dataset.prewaive; act(() => null); });
  on('[data-act="cancelWaive"]', 'click', () => { ui.waiveConfirm = null; act(() => null); });
  on('[data-waive]', 'click', el => { ui.waiveConfirm = null; run('release', st => waivePlayer(st, st.userTeamId, el.dataset.waive), pv => `웨이버 공시 완료 (미클레임 시 비용 ${money(pv.costIfUnclaimed)})`); });
  on('[data-claim]', 'click', el => run('release', st => claimWaiver(st, st.userTeamId, el.dataset.claim), () => '클레임을 신청했습니다. 공시 기간 종료 시 우선순위에 따라 결정됩니다.'));
  // 기록
  on('[data-scope]', 'click', el => { ui.logScope = el.dataset.scope; act(() => null); });
}
