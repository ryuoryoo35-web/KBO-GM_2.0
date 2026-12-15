// v0.5 구단 운영 화면: 재정 대시보드 · 수입/지출 내역 · 예산 관리 · 스폰서 · 시설 · 구단주/팬 · 코칭스태프
// 화면은 표시와 입력만 담당한다. 모든 계산·검증은 core/club.js · engines/finance.js 에서 하며, 표시 값은 모두 실제 장부 데이터다.
import { esc, teamChip, table, money, toast } from './dom.js';
import { userTeam, getTeam } from '../core/game-state.js';
import { act } from './store.js';
import {
  BUDGET_KEYS, BUDGET_KO, FACILITY_TYPES, FACILITY_KEYS, OWNER_TYPES, INCOME_CATS, EXPENSE_CATS, STAFF_ROLES, STAFF_KEYS, OWNER_GOAL_KO, GM_STATUS_KO,
  financeRuleRows, setFinanceRule, resetFinanceRules, budgetOf, budgetStatus, ownerCeiling, ownerPlayerBudget, setBudget, projectPnL, setTicketPrice, ticketForecast, takeLoan, repayLoan, acceptSponsor, declineSponsor,
  sponsorIncome, facilityUpgradeCheck, upgradeFacility, holdFanEvent, staffCandidates, hireStaff, renewStaff, staffPayroll, spendingRoom, defaultBudget
} from '../core/club.js';
import { fiscalYear, profitOf, sumObj, debtOf, creditLimit, monthlyInterest, maintenanceOf, upgradeCost, fr, starPower } from '../engines/finance.js';
import { FINANCE_SOURCES, FLOW_CATS } from '../data/finance-rules.js';
import { financeSummary, totalPayroll } from '../engines/contracts.js';
import { getStadium } from '../data/stadiums.js';
import { standings } from '../core/season.js';

const TABS = [['dash', '재정 대시보드'], ['ledger', '수입·지출 내역'], ['budget', '예산 관리'], ['sponsor', '스폰서'], ['ticket', '입장권'], ['facility', '시설'], ['owner', '구단주·팬'], ['staff', '코칭스태프'], ['rules', '재정 규칙']];
const CAT = { ...INCOME_CATS, ...EXPENSE_CATS, ...FLOW_CATS };
const ui = { result: null, route: null, ledgerYear: null, preview: null };
const won = v => (v < 0 ? `<span class="neg">-${money(Math.abs(Math.round(v)))}</span>` : money(Math.round(v)));
const pct = v => `${Math.round(v * 100)}%`;
const resultBox = () => (ui.result ? `<div class="card ${ui.result.ok ? '' : 'error'}"><b>${esc(ui.result.title)}</b>${ui.result.lines?.length ? `<ul class="list">${ui.result.lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}</div>` : '');
const tabs = a => `<div class="tabs">${TABS.map(([k, l]) => `<a href="#/club/${k}" class="${k === a ? 'on' : ''}">${l}</a>`).join('')}</div>`;

/** 재정 경고 문구(대시보드·알림에서도 사용) */
export function financeWarnings(s, t) {
  const c = t.club;
  if (!c) return [];
  const w = [];
  if (c.cash < 0) w.push('현금이 마이너스입니다. 영입·시설 투자가 제한되고 구단주·스폰서 신뢰도가 떨어집니다. 대출·예산 축소·선수 정리로 대응하세요.');
  const bs = budgetStatus(s, t);
  for (const r of bs.overItems) w.push(`${r.label} 예산 초과 ${money(r.over)} — 시즌 종료 시 구단주 신뢰도에 불이익이 있습니다.`);
  if (debtOf(t) > creditLimit(s, t) * 0.8) w.push('부채가 신용 한도의 80%를 넘었습니다.');
  if (c.owner.gmStatus === 'warning') w.push('구단주가 단장 해임을 경고했습니다(신뢰도 25 미만). 2년 연속 신뢰도 12 미만이면 해임됩니다.');
  if (s.gmFired?.teamId === t.id) w.push(`${s.gmFired.year}시즌 종료 후 구단주가 단장 해임을 통보했습니다. (기록에 남으며, 게임은 계속 진행할 수 있습니다)`);
  return w;
}
function warnings(s, t) {
  const w = financeWarnings(s, t);
  return w.length ? `<div class="notice neg" role="alert"><div><b>재정 경고</b><ul class="list">${w.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div></div>` : '';
}

function ticketCard(s) {
  const t = userTeam(s), c = t.club;
  const fc = [0.85, 1, 1.15].map(m => ticketForecast(s, t, Math.round(c.ticket.price * m / 100) * 100));
  return `<div class="card"><h3>입장권 가격</h3>
      <p>현재 평균 입장권 가격 <b>${c.ticket.price.toLocaleString()}원</b> (설정 범위 ${fr(s, 'ticket.minPrice').toLocaleString()}~${fr(s, 'ticket.maxPrice').toLocaleString()}원)</p>
      ${table(['가격', '예상 평균 관중', '점유율', '경기당 입장 수입', '72경기 환산'], fc.map(f => [`${f.price.toLocaleString()}원`, f.attendance.toLocaleString(), pct(f.occupancy), money(f.perGame), money(f.season)]))}
      <form id="priceForm" class="form"><label>새 가격(원) <input name="price" type="number" step="500" value="${c.ticket.price}"></label><button class="btn small primary">가격 변경</button></form>
      <p class="muted small">관중 수요는 성적·최근 10경기·순위·라이벌전·상대 인기·스타 선수·요일·공휴일·날씨·팬 만족도·인기도·홈구장 시설·마케팅·가격에 따라 정해지고 구장 수용 인원을 넘지 않습니다. 예상치는 평일·주말 평균 조건 기준입니다. 기준 가격보다 많이 비싸면 팬 만족도가 서서히 떨어집니다.</p></div>`;
}
function ticketView(s) {
  const t = userTeam(s), c = t.club;
  const ss = c.season?.year === s.year ? c.season : null;
  const hist = c.history.slice(-8).reverse().map(h => [h.year, `${(h.ticketPrice ?? 0).toLocaleString()}원`, h.avgAttendance.toLocaleString(), pct(h.occupancy), h.sellouts]);
  return `<div class="grid2">${ticketCard(s)}<div class="card"><h3>올 시즌 관중</h3>${ss?.homeGames ? `<div class="kpis"><div class="kpi"><span>홈 경기</span><b>${ss.homeGames}</b></div><div class="kpi"><span>평균 관중</span><b>${Math.round(ss.attendance / ss.homeGames).toLocaleString()}</b></div><div class="kpi"><span>입장 수입</span><b>${money(Math.round(t.club.books?.[fiscalYear(s)]?.in?.ticket ?? 0))}</b></div></div>` : '<p class="muted">올 시즌 홈 경기가 아직 없습니다.</p>'}
    <h3>시즌별 관중</h3>${hist.length ? table(['연도', '입장권', '평균 관중', '점유율', '매진'], hist) : '<p class="muted">첫 시즌이 끝나면 기록됩니다.</p>'}</div></div>${resultBox()}`;
}

// ---------------- 1. 재정 대시보드 ----------------
function dashView(s) {
  const t = userTeam(s), c = t.club;
  const y = fiscalYear(s);
  const p = profitOf(t, y);
  const pj = projectPnL(s, t);
  const fs = financeSummary(s, t.id, y);
  const ss = c.season?.year === s.year ? c.season : null;
  const avgAtt = ss?.homeGames ? Math.round(ss.attendance / ss.homeGames) : c.history.at(-1)?.avgAttendance || 0;
  const cap = getStadium(t.stadium).capacity;
  const fc = [0.85, 1, 1.15].map(m => ticketForecast(s, t, Math.round(c.ticket.price * m / 100) * 100));
  const loans = c.loans.map(l => [esc(l.id), l.emergency ? '<span class="neg">긴급 차입</span>' : '은행 대출', money(l.principal), money(l.balance), `${(l.rate * 100).toFixed(1)}%`, `${l.takenYear}~${l.takenYear + l.termYears - 1}`, money(monthlyInterest(l)),
    `<button class="btn small" data-repay="${esc(l.id)}" ${c.cash < l.balance ? 'disabled' : ''}>전액 상환</button>`]);
  const league = s.teams.map(x => { const h = x.club.history.at(-1); const q = profitOf(x, y); return [teamChip(x), esc(OWNER_TYPES[x.club.owner.type].label), won(q.income), won(q.expense), won(q.net), won(x.club.cash), money(debtOf(x)), h ? `${h.avgAttendance.toLocaleString()} (${pct(h.occupancy)})` : '-', `${x.club.ticket.price.toLocaleString()}원`]; });
  return `${warnings(s, t)}<div class="card"><h2>${teamChip(t, false)} 재정 현황 <small class="muted">${y} 회계 연도</small></h2>
    <div class="kpis">
      <div class="kpi"><span>보유 현금</span><b>${won(c.cash)}</b><small>영입 가능 자금 ${won(spendingRoom(s, t))}</small></div>
      <div class="kpi"><span>부채</span><b>${money(debtOf(t))}</b><small>신용 한도 ${money(creditLimit(s, t))}</small></div>
      <div class="kpi"><span>올해 누적 수입</span><b>${won(p.income)}</b><small>지출 ${won(p.expense)}</small></div>
      <div class="kpi"><span>올해 누적 손익</span><b>${won(p.net)}</b><small>시즌 예상 ${won(pj.net)}</small></div>
      <div class="kpi"><span>선수단 연봉</span><b>${money(fs.payroll)}</b><small>예산 ${money(fs.budget)} · 여유 ${won(fs.budgetRoom)}</small></div>
      <div class="kpi"><span>코칭스태프 인건비</span><b>${money(staffPayroll(t))}</b><small>${STAFF_KEYS.length}개 보직 + 보조 인력</small></div>
      <div class="kpi"><span>평균 관중</span><b>${avgAtt.toLocaleString()}</b><small>수용 ${cap.toLocaleString()}명 · ${pct(avgAtt / cap)}</small></div>
      <div class="kpi"><span>팬 만족도 · 인기도</span><b>${Math.round(c.fanSatisfaction)} · ${Math.round(c.popularity)}</b><small>구단주 신뢰 ${c.owner.trust} (${esc(GM_STATUS_KO[c.owner.gmStatus])})</small></div>
    </div></div>
  <div class="grid2">
    ${ticketCard(s)}
    <div class="card"><h3>대출</h3>
      ${loans.length ? table(['번호', '종류', '원금', '잔액', '연 이율', '기간', '월 이자', ''], loans) : '<p class="muted">대출이 없습니다.</p>'}
      <form id="loanForm" class="form"><label>대출 금액(만원) <input name="amount" type="number" step="10000" value="100000"></label><button class="btn small">대출 받기 (연 ${(fr(s, 'debt.bankRate') * 100).toFixed(1)}%, ${fr(s, 'debt.termYears')}년 분할 상환)</button></form>
      <p class="muted small">현금이 마이너스가 되면 신용 한도 안에서 긴급 단기 차입(연 ${(fr(s, 'debt.emergencyRate') * 100).toFixed(1)}%)이 자동으로 실행됩니다. 한도가 없으면 현금이 마이너스로 남고, 신용 한도 절반 이상 마이너스면 시즌 종료 때 모기업 긴급 증자(구단주 신뢰도 크게 하락)가 이루어집니다.</p></div>
  </div>
  ${resultBox()}
  <div class="card"><h3>리그 구단 재정 비교 (${y})</h3>${table(['구단', '구단주', '수입', '지출', '손익', '현금', '부채', '직전 시즌 평균 관중', '입장권'], league)}</div>`;
}

// ---------------- 2. 수입·지출 내역 ----------------
function ledgerView(s) {
  const t = userTeam(s), c = t.club;
  const years = Object.keys(c.books).map(Number).sort((a, b) => b - a);
  const y = ui.ledgerYear && c.books[ui.ledgerYear] ? ui.ledgerYear : years[0];
  const b = c.books[y] || { in: {}, out: {}, months: {} };
  const prev = c.books[y - 1];
  const months = Object.keys(b.months).map(Number).sort((a, z) => (a === 0 ? -1 : z === 0 ? 1 : a - z));
  let cum = 0;
  const mrows = months.map(m => { const x = b.months[m]; const i = sumObj(x.in), o = sumObj(x.out); cum += i - o; return [m === 0 ? '비시즌' : `${m}월`, won(i), won(o), won(i - o), won(cum)]; });
  const cats = (kind, dict) => Object.keys(dict).filter(k => b[kind][k] || prev?.[kind]?.[k]).map(k => [esc(dict[k]), won(b[kind][k] || 0), prev ? won(prev[kind][k] || 0) : '-', prev && prev[kind][k] ? `${Math.round(((b[kind][k] || 0) / prev[kind][k] - 1) * 100)}%` : '-']);
  const ledger = c.ledger.filter(l => l.year === y).slice(-60).reverse().map(l => [l.month === 0 ? '비시즌' : `${l.month}월`, esc(CAT[l.cat] || l.cat), l.kind === 'in' || l.cat === 'loanIn' ? won(l.amount) : won(-l.amount), esc(l.note), won(l.cash)]);
  const hist = c.history.slice().reverse().map(h => [h.year, `${h.rank}위${h.champion ? ' 🏆' : ''}`, won(h.income), won(h.expense), won(h.net), won(h.cash), money(h.debt), h.avgAttendance.toLocaleString(), `${h.ticketPrice.toLocaleString()}원`, money(h.sponsors), money(h.payroll)]);
  return `<div class="card"><h3>회계 연도</h3><div class="tabs">${years.map(x => `<a href="#" data-year="${x}" class="${x === y ? 'on' : ''}">${x}</a>`).join('')}</div>
    <p class="muted small">회계 연도 ${y} = ${y - 1}시즌 종료 후 비시즌(11~2월) + ${y} 정규시즌·포스트시즌. 매일 반복되는 연봉·입장권 같은 항목은 월별·항목별 합계로, 계약금·보상금·대출 같은 개별 거래는 아래 내역으로 기록됩니다.</p></div>
  <div class="grid2">
    <div class="card"><h3>월별 수입·지출</h3>${mrows.length ? table(['월', '수입', '지출', '손익', '누적'], mrows) : '<p class="muted">기록이 없습니다.</p>'}</div>
    <div class="card"><h3>수입 항목 (전년 대비)</h3>${table(['항목', String(y), String(y - 1), '증감'], cats('in', INCOME_CATS))}
      <h3>지출 항목 (전년 대비)</h3>${table(['항목', String(y), String(y - 1), '증감'], cats('out', EXPENSE_CATS))}</div>
  </div>
  <div class="card"><h3>개별 거래 내역 (${y}, 최근 60건)</h3>${ledger.length ? table(['월', '항목', '금액', '내용', '거래 후 현금'], ledger) : '<p class="muted">개별 거래가 없습니다.</p>'}</div>
  <div class="card"><h3>시즌별 재정 기록</h3>${hist.length ? table(['연도', '순위', '수입', '지출', '손익', '시즌 말 현금', '부채', '평균 관중', '입장권', '스폰서', '선수단 연봉'], hist) : '<p class="muted">첫 시즌이 끝나면 기록됩니다.</p>'}</div>`;
}

// ---------------- 3. 예산 관리 ----------------
function budgetView(s) {
  const t = userTeam(s), c = t.club;
  const y = fiscalYear(s);
  const b = budgetOf(t, y) || defaultBudget(s, t, y);
  const bs = budgetStatus(s, t, y);
  const ceiling = ownerCeiling(s, t, y);
  const pj = projectPnL(s, t, ui.preview ? { budget: ui.preview } : {});
  const rows = bs.rows.map(r => [esc(r.label), money(r.budget), money(r.used), r.budget ? pct(r.used / r.budget) : '-', r.over ? `<span class="neg">${money(r.over)}</span>` : '-',
    `<input class="bud" name="${r.key}" type="number" step="1000" value="${ui.preview?.[r.key] ?? b[r.key]}">`]);
  const pjRows = [...Object.entries(pj.income).map(([k, v]) => ['수입', esc(INCOME_CATS[k] || k), money(v)]), ...Object.entries(pj.expense).map(([k, v]) => ['지출', esc(BUDGET_KO[k] || k), money(v)])];
  return `${warnings(s, t)}<div class="card"><h2>예산 관리 <small class="muted">${y} 회계 연도</small></h2>
    <div class="kpis">
      <div class="kpi"><span>총예산</span><b>${money(bs.total)}</b><small>구단주 승인 한도 ${money(ceiling)}</small></div>
      <div class="kpi"><span>집행액</span><b>${money(bs.used)}</b><small>${pct(bs.used / Math.max(1, bs.total))}</small></div>
      <div class="kpi"><span>구단주 승인 선수단 예산</span><b>${money(ownerPlayerBudget(s, t, y))}</b><small>최대 110%까지 배정 가능</small></div>
      <div class="kpi"><span>예상 손익(${ui.preview ? '변경안' : '현재안'})</span><b>${won(pj.net)}</b><small>예상 연말 현금 ${won(pj.cashEnd)}</small></div>
    </div>
    <form id="budgetForm">${table(['항목', '예산', '집행', '집행률', '초과', '변경안(만원)'], rows)}
      <div class="row"><button class="btn small" data-act="preview">손익 미리보기</button><button class="btn small primary" data-act="saveBudget">예산 확정</button><button class="btn small ghost" data-act="resetPreview">변경안 취소</button></div></form>
    <p class="muted small">선수단 예산은 FA·외국인·재계약·트레이드의 예산 한도로 쓰이고, 실제 현금·신용 한도가 부족하면 예산이 남아도 영입할 수 없습니다. 스카우트 예산은 아마추어 스카우팅 한도, 육성 예산은 시즌 중 집행되어 다음 성장 처리 때 육성 효율(최대 ±10%대)에, 마케팅 예산은 관중·상품·인기도에, 시설 예산은 시설 공사 한도에 반영됩니다. 기타 운영비는 실제 발생액(프런트 인건비·원정·숙박·식비·장비·구장·시설 유지·이자)을 추적합니다.</p>
  </div>
  ${resultBox()}
  <div class="card"><h3>예상 손익 시뮬레이션</h3>${table(['구분', '항목', '금액'], pjRows)}
    <p class="small">예상 수입 ${money(pj.totalIncome)} · 예상 지출 ${money(pj.totalExpense)} · 예상 손익 <b>${won(pj.net)}</b></p>
    <p class="muted small">입장 수입은 현재 가격의 예상 관중(평균 조건) × 72경기, 상품은 직전 시즌 실적 기준, 포스트시즌 배당은 직전 시즌의 절반으로 보수적으로 추정합니다. 실제 결과는 성적·관중에 따라 달라집니다.</p></div>`;
}

// ---------------- 4. 스폰서 ----------------
function sponsorView(s) {
  const t = userTeam(s), c = t.club;
  const y = fiscalYear(s);
  const act = c.sponsors.filter(x => x.status === 'active' && x.endYear >= y).map(x => [esc(x.name), x.tier === 'parent' ? '모기업' : '일반', money(x.annual), `${x.startYear}~${x.endYear}`, money(x.annual * (x.endYear - x.startYear + 1)), money(x.perfBonus), money(x.champBonus)]);
  const offers = c.sponsorOffers.map(o => [esc(o.name), o.renewalOf ? '재계약 제안' : '신규', money(o.annual), `${o.years}년`, money(o.annual * o.years), money(o.perfBonus), money(o.champBonus),
    `<button class="btn small primary" data-sponsor="${esc(o.id)}">계약</button> <button class="btn small ghost" data-decline="${esc(o.id)}">거절</button>`]);
  const hist = c.sponsorHistory.slice(-30).reverse().map(h => [h.year, esc(h.event), esc(h.name), money(h.annual || 0), h.years ? `${h.years}년` : '-']);
  const subs = c.sponsors.filter(x => x.status === 'active' && x.tier === 'sub' && x.startYear <= y && x.endYear >= y).length;
  return `<div class="card"><h2>스폰서</h2>
    <div class="kpis"><div class="kpi"><span>올해 스폰서 수입(연간 계약액)</span><b>${money(sponsorIncome(t, y))}</b><small>성적·우승 보너스 별도</small></div>
    <div class="kpi"><span>일반 스폰서 슬롯</span><b>${subs}/${fr(s, 'sponsor.slots')}</b></div><div class="kpi"><span>스폰서 신뢰도</span><b>${c.sponsorTrust}</b><small>성적·재정 안정성에 따라 변동</small></div></div>
    <h3>계약 중</h3>${table(['스폰서', '구분', '연간 금액', '기간', '총액', '성적 보너스(5위 이내)', '우승 보너스'], act)}</div>
  ${resultBox()}
  <div class="card"><h3>제안 (${y})</h3>${offers.length ? table(['기업', '구분', '연간 금액', '기간', '총액', '성적 보너스', '우승 보너스', ''], offers) : '<p class="muted">현재 제안이 없습니다. 제안은 시즌이 끝난 뒤 새 회계 연도가 시작될 때 들어옵니다.</p>'}
    <p class="muted small">제안 금액은 구단 인기도·직전 성적·최근 우승·관중·스타 선수·연고지 시장·브랜드·스폰서 신뢰도로 정해집니다. 처리하지 않은 제안은 개막일에 ${s.settings?.autoSponsor === false ? '만료됩니다' : '조건이 좋은 순서로 자동 체결됩니다'}. <a href="#" data-act="toggleAutoSponsor">${s.settings?.autoSponsor === false ? '자동 체결 켜기' : '자동 체결 끄기'}</a></p>
    <p class="muted small">기업명은 가상입니다. 모기업 지원(광고) 금액은 매년 갱신되며 직전 시즌 손익 일부를 상쇄하도록 조정됩니다(흑자 시 축소·적자 시 일부 보전, 구단주 신뢰도가 낮으면 보전 폭 감소 — 게임 가정).</p></div>
  <div class="card"><h3>스폰서 이력</h3>${hist.length ? table(['연도', '구분', '기업', '연간 금액', '기간'], hist) : '<p class="muted">기록이 없습니다.</p>'}</div>`;
}

// ---------------- 5. 시설 ----------------
function facilityView(s) {
  const t = userTeam(s), c = t.club;
  const proj = c.facilityProjects || [];
  const rows = FACILITY_KEYS.map(k => {
    const def = FACILITY_TYPES[k];
    const lv = c.facilities[k];
    const chk = facilityUpgradeCheck(s, t, k);
    const p = proj.find(x => x.key === k);
    return [esc(def.label), `${lv}/5${p ? ` → ${p.to} <small class="muted">(공사 중)</small>` : ''}`, esc(def.effect), money(Math.round(def.maint[lv] * fr(s, 'facilities.maintScale'))), lv < 5 ? money(upgradeCost(k, lv + 1, s)) : '-',
      lv < 5 && !p ? (chk.ok ? `<button class="btn small primary" data-upgrade="${k}">업그레이드</button>` : `<span class="muted small">${esc(chk.reason)}</span>`) : '-'];
  });
  const hist = c.facilityHistory.slice(-30).reverse().map(h => [h.year, esc(FACILITY_TYPES[h.key].label), `${h.from}→${h.to}`, esc(h.event), money(h.cost)]);
  const y = fiscalYear(s);
  const b = budgetOf(t, y);
  const used = c.books[y]?.out?.facilityInvest || 0;
  return `<div class="card"><h2>시설</h2>
    <div class="kpis"><div class="kpi"><span>연간 유지비</span><b>${money(maintenanceOf(t, s))}</b><small>레벨이 높을수록 증가</small></div>
    <div class="kpi"><span>시설 투자 예산</span><b>${money(b?.facilities || 0)}</b><small>집행 ${money(used)}</small></div></div>
    ${table(['시설', '레벨', '효과', '연 유지비', '다음 단계 비용', ''], rows)}
    <p class="muted small">공사비는 즉시 지출되고 효과는 다음 시즌 개막부터 적용됩니다. 실제 연결: 실내 연습장 → 전체 훈련 효율, 야외 훈련장 → 수비·주루 훈련, 웨이트 → 파워·구속·체력 훈련과 부상 위험, 재활·의료 → 부상 회복 속도·부상 위험, 2군 시설 → 2군·육성 선수 성장, 데이터 분석 → 외국인 선수 평가 오차, 스카우트 시설 → 아마추어 평가 오차·지역 스카우팅 발견 확률, 홈구장 → 관중 수요·가격 저항·상품 판매. 레벨 3이 기준(효과 배율 1.0)입니다.</p></div>
  ${resultBox()}
  <div class="card"><h3>시설 이력</h3>${hist.length ? table(['연도', '시설', '레벨', '구분', '비용'], hist) : '<p class="muted">기록이 없습니다.</p>'}</div>`;
}

// ---------------- 6. 구단주 · 팬 ----------------
export function goalValue(s, t, g) {
  const y = fiscalYear(s);
  const st = s.phase === 'regular' ? standings(s) : null;
  const rank = st ? st.findIndex(r => r.team.id === t.id) + 1 : null;
  const c = t.club;
  switch (g.type) {
    case 'rank': return `목표 ${g.target}위 이내 · 현재 ${rank ?? '-'}위`;
    case 'postseason': return `5위 이내 · 현재 ${rank ?? '-'}위`;
    case 'champion': return '한국시리즈 우승';
    case 'profit': case 'deficit': return `손익 ${money(Math.max(g.target, 0))} 이상${g.target < 0 ? `(적자 ${money(-g.target)} 이내)` : ''} · 현재 ${won(profitOf(t, y).net)}`;
    case 'payroll': { const f = financeSummary(s, t.id, y); return `선수단 지출 ≤ 예산 · 현재 ${money(f.committed)} / ${money(f.budget)}`; }
    case 'prospects': return `24세 이하 1군 주전급(150타석·30이닝) ${g.target}명 이상`;
    case 'attendance': { const ss = c.season; return `평균 관중 ${g.target.toLocaleString()}명 · 현재 ${ss?.homeGames ? Math.round(ss.attendance / ss.homeGames).toLocaleString() : '-'}명`; }
    default: return '';
  }
}
function ownerView(s) {
  const t = userTeam(s), c = t.club;
  const o = OWNER_TYPES[c.owner.type];
  const goals = c.owner.goals.map(g => [esc(OWNER_GOAL_KO[g.type]), esc(goalValue(s, t, g)), g.weight.toFixed(1)]);
  const oh = c.owner.history.slice().reverse().map(h => [h.year, h.trust, `${h.change >= 0 ? '+' : ''}${h.change}`, h.goals.map(g => `${OWNER_GOAL_KO[g.type]} ${g.ok ? '✓' : '✗'}`).join(' · '), esc(GM_STATUS_KO[h.gmStatus]), h.bailout ? money(h.bailout) : '-']);
  const fh = c.history.slice().reverse().map(h => [h.year, h.fanSatisfaction, h.popularity, h.avgAttendance.toLocaleString(), pct(h.occupancy), h.sellouts]);
  const ev = c.fanEvents?.[fiscalYear(s)] || 0;
  return `${warnings(s, t)}<div class="grid2"><div class="card"><h2>구단주</h2>
    <div class="kpis"><div class="kpi"><span>성향</span><b>${esc(o.label)}</b></div><div class="kpi"><span>신뢰도</span><b>${c.owner.trust}</b><small>${esc(GM_STATUS_KO[c.owner.gmStatus])}</small></div></div>
    <h3>${fiscalYear(s)} 시즌 목표</h3>${table(['목표', '조건 · 진행', '비중'], goals)}
    <p class="muted small">목표 달성 시 신뢰도 상승, 실패 시 하락(구단주 인내심에 따라 폭이 다름). 예산 항목 초과·현금 부족·과도한 부채도 신뢰도를 낮춥니다. 신뢰도가 낮으면 다음 시즌 선수단 예산 축소, 30 미만이면 시설 투자 보류, 25 미만이면 해임 경고, 2년 연속 12 미만이면 해임 통보가 나옵니다.</p></div>
  <div class="card"><h2>팬</h2>
    <div class="kpis"><div class="kpi"><span>팬 만족도(단기)</span><b>${Math.round(c.fanSatisfaction)}</b><small>승패·라이벌전·가격·스타 영입/이탈</small></div>
    <div class="kpi"><span>구단 인기도(장기)</span><b>${Math.round(c.popularity)}</b><small>시즌마다 만족도·성적·마케팅 반영</small></div>
    <div class="kpi"><span>브랜드 · 시장</span><b>${Math.round(c.brand)} · ${c.market.toFixed(2)}</b><small>${esc(t.city)}</small></div>
    <div class="kpi"><span>스타 파워</span><b>${Math.round(starPower(s, t))}</b><small>인기 상위 5명</small></div></div>
    <h3>팬 이벤트 (올해 ${ev}/6회)</h3><div class="row wrap">
      <button class="btn small" data-event="fanday">팬 사인회·팬데이 (800만)</button><button class="btn small" data-event="discount">입장권 할인 이벤트 (1,500만)</button><button class="btn small" data-event="festival">대형 팬 페스티벌 (3,000만)</button></div>
    <p class="muted small">이벤트 비용은 마케팅 지출로 기록되며, 반복할수록 효과가 줄어듭니다. 만족도는 관중 수요·상품 판매에, 인기도는 관중·상품·스폰서 가치에 영향을 줍니다.</p></div></div>
  ${resultBox()}
  <div class="grid2"><div class="card"><h3>구단주 평가 이력</h3>${oh.length ? table(['연도', '신뢰도', '변화', '목표 결과', '단장 평가', '긴급 증자'], oh) : '<p class="muted">첫 시즌이 끝나면 기록됩니다.</p>'}</div>
  <div class="card"><h3>팬 지표 이력</h3>${fh.length ? table(['연도', '만족도', '인기도', '평균 관중', '점유율', '매진'], fh) : '<p class="muted">첫 시즌이 끝나면 기록됩니다.</p>'}</div></div>`;
}

// ---------------- 7. 코칭스태프 ----------------
function staffView(s) {
  const t = userTeam(s), c = t.club;
  const y = fiscalYear(s);
  const b = budgetOf(t, y);
  const rows = STAFF_KEYS.map(role => {
    const x = c.staff.find(q => q.role === role);
    const cands = staffCandidates(s, t, role).map(q => `<button class="btn small ghost" data-hire="${role}|${esc(q.id)}" title="${q.endYear - q.startYear + 1}년 계약">${esc(q.name)} ${q.rating} · ${money(q.salary)}</button>`).join(' ');
    return [esc(STAFF_ROLES[role].label), x ? esc(x.name) : '-', x?.rating ?? '-', x ? money(x.salary) : '-', x ? `${x.startYear}~${x.endYear}` : '-', `<button class="btn small" data-renew="${role}">2년 재계약</button>`, cands];
  });
  const hist = c.staffHistory.slice(-30).reverse().map(h => [h.year, esc(STAFF_ROLES[h.role]?.label || h.role), esc(h.name), h.rating ?? '-', h.salary != null ? money(h.salary) : '-', esc(h.event), h.severance ? money(h.severance) : '-']);
  return `<div class="card"><h2>코칭스태프</h2>
    <p><a class="btn small" href="#/manager/staff">감독·전술 → 코칭스태프(능력·성향·후보·해임·성장 효과)</a></p>
    <div class="kpis"><div class="kpi"><span>인건비(보조 인력 포함)</span><b>${money(staffPayroll(t))}</b><small>코칭스태프 예산 ${money(b?.coaching || 0)}</small></div>
    <div class="kpi"><span>성장 반영 코치 능력</span><b>${t.coaches.hitting}/${t.coaches.pitching}/${t.coaches.fielding}/${t.coaches.development}</b><small>타격/투수/수비/육성</small></div></div>
    ${table(['보직', '이름', '능력', '연봉', '계약', '', `${y} 영입 후보(능력 · 연봉)`], rows)}
    <p class="muted small">타격·투수 코치는 해당 능력 성장, 수비·주루 코치는 수비 성장, 수석코치·2군 감독은 육성 능력, 감독은 모든 코치 효과에 소폭 가감됩니다. 트레이너 팀장은 부상 위험·회복, 데이터 팀장은 외국인 평가 오차, 스카우트 팀장은 아마추어 평가 오차·발견에 반영됩니다. 교체 시 기존 코치의 남은 계약 연봉을 해지 보상금으로 지급합니다. 계약이 끝난 코치는 새 회계 연도에 1년 자동 재계약됩니다(직접 교체 가능).</p></div>
  ${resultBox()}
  <div class="card"><h3>코칭스태프 이력</h3>${hist.length ? table(['연도', '보직', '이름', '능력', '연봉', '구분', '해지 보상'], hist) : '<p class="muted">기록이 없습니다.</p>'}</div>
  <p class="muted small">출처: ${esc(Object.values(FINANCE_SOURCES).map(x => x.split(':')[0]).join(' · '))} — 확인된 수치는 포스트시즌 배당 비율뿐이며, 나머지 금액은 게임 기본값입니다.</p>`;
}

// ---------------- 8. 재정 규칙(설정값) ----------------
function rulesView(s) {
  const rows = financeRuleRows(s).map(r => {
    const num = typeof r.value === 'number';
    const val = num ? r.value.toLocaleString() : esc(Array.isArray(r.value) ? r.value.join(', ') : JSON.stringify(r.value));
    const edit = r.verified ? '<span class="muted small">확인된 규정(고정)</span>' : num ? `<input class="rule" data-path="${esc(r.path)}" type="number" step="any" value="${r.value}">` : '<span class="muted small">목록 값</span>';
    const note = esc(r.note || (r.source ? FINANCE_SOURCES[r.source]?.split(':')[0] : ''));
    return [`<code>${esc(r.path)}</code>`, val, r.verified ? '<b>확인</b>' : '게임 기본값', edit, `<div class="small" style="white-space:normal;text-align:left;min-width:280px;max-width:520px">${note}</div>`];
  });
  return `<div class="card"><h2>재정 규칙 (설정값)</h2>
    <p class="small">실제 KBO 자료로 확인한 값은 <b>확인</b>으로 표시하고 고정합니다. 확인하지 못한 수익 구조·비용·계수는 모두 이 설정값으로 계산되며, 바꾸면 이 세이브의 다음 계산부터 바로 적용됩니다(코드 수정 없이 경제 밸런스 조정 가능). 시설별 공사비·유지비 기준표는 배율(<code>facilities.costScale</code>·<code>maintScale</code>)로 조정합니다.</p>
    <p class="muted small">출처: ${esc(Object.values(FINANCE_SOURCES).map(x => x.split(':')[0]).join(' · '))}</p>
    <div class="row"><button class="btn small primary" data-act="saveRules">변경 저장</button><button class="btn small ghost" data-act="resetRules">기본값으로 되돌리기</button></div>
    ${table(['항목', '현재 값', '구분', '변경', '설명'], rows)}</div>${resultBox()}`;
}

const VIEWS = { rules: rulesView, dash: dashView, ticket: ticketView, ledger: ledgerView, budget: budgetView, sponsor: sponsorView, facility: facilityView, owner: ownerView, staff: staffView };

export function render(s, view, params) {
  const sub = VIEWS[params[0]] ? params[0] : 'dash';
  const route = params.join('/');
  if (ui.route !== route) { ui.route = route; ui.result = null; if (sub !== 'budget') ui.preview = null; }
  if (!userTeam(s).club) return '<div class="card error">이 세이브에는 구단 재정 데이터가 없습니다. 저장 후 다시 불러오면 자동으로 변환됩니다.</div>';
  return `<nav class="subnav" aria-label="구단 운영 화면">${tabs(sub)}</nav>${VIEWS[sub](s)}`;
}

function run(fn, ok) {
  act(st => {
    try { const out = fn(st); ui.result = ok ? { ok: true, title: ok(out), lines: [] } : null; }
    catch (e) { ui.result = { ok: false, title: e.message, lines: [] }; }
  });
}
const readBudget = root => Object.fromEntries([...root.querySelectorAll('input.bud')].map(i => [i.name, Number(i.value)]));

export function bind(root, s) {
  const on = (sel, ev, fn) => root.querySelectorAll(sel).forEach(el => el.addEventListener(ev, e => { e.preventDefault(); fn(el, e); }));
  const me = s.userTeamId;
  on('#priceForm', 'submit', f => run(st => setTicketPrice(st, me, Number(new FormData(f).get('price'))), p => `입장권 가격을 ${p.toLocaleString()}원으로 바꿨습니다.`));
  on('#loanForm', 'submit', f => run(st => takeLoan(st, me, Number(new FormData(f).get('amount'))), l => `${money(l.principal)} 대출을 받았습니다.`));
  on('[data-repay]', 'click', el => run(st => repayLoan(st, me, el.dataset.repay), a => `${money(a)} 상환했습니다.`));
  on('[data-year]', 'click', el => { ui.ledgerYear = Number(el.dataset.year); act(() => null); });
  on('[data-act="preview"]', 'click', () => { ui.preview = readBudget(root); act(() => null); });
  on('[data-act="resetPreview"]', 'click', () => { ui.preview = null; act(() => null); });
  on('[data-act="saveBudget"]', 'click', () => {
    const alloc = readBudget(root);
    act(st => {
      const r = setBudget(st, me, alloc);
      ui.result = r.ok ? { ok: true, title: `예산을 확정했습니다. 총 ${money(r.total)} (한도 ${money(r.ceiling)})`, lines: [] } : { ok: false, title: '예산을 확정할 수 없습니다', lines: r.errors };
      if (r.ok) ui.preview = null;
    });
  });
  on('[data-sponsor]', 'click', el => run(st => acceptSponsor(st, me, el.dataset.sponsor), x => `${x.name}와 ${x.years}년 · 연 ${money(x.annual)} 계약했습니다.`));
  on('[data-decline]', 'click', el => run(st => declineSponsor(st, me, el.dataset.decline), () => '제안을 거절했습니다.'));
  on('[data-act="toggleAutoSponsor"]', 'click', () => act(st => { st.settings ||= {}; st.settings.autoSponsor = st.settings.autoSponsor === false; }));
  on('[data-upgrade]', 'click', el => run(st => upgradeFacility(st, me, el.dataset.upgrade), x => `${FACILITY_TYPES[x.key].label} ${x.to}단계 공사를 시작했습니다(${money(x.cost)}).`));
  on('[data-event]', 'click', el => run(st => holdFanEvent(st, me, el.dataset.event), x => `팬 이벤트 개최 — 만족도 +${x.effect.toFixed(1)}`));
  on('[data-renew]', 'click', el => run(st => renewStaff(st, me, el.dataset.renew, 2), x => `${x.name} 재계약 (~${x.endYear})`));
  on('[data-hire]', 'click', el => { const [role, id] = el.dataset.hire.split('|'); run(st => hireStaff(st, me, role, id), x => `${STAFF_ROLES[role].label} ${x.name} 선임`); });
  on('[data-act="saveRules"]', 'click', () => {
    const changed = [...root.querySelectorAll('input.rule')].filter(i => Number(i.value) !== Number(i.defaultValue));
    act(st => {
      const errs = [];
      for (const i of changed) { try { setFinanceRule(st, i.dataset.path, i.value); } catch (e) { errs.push(`${i.dataset.path}: ${e.message}`); } }
      ui.result = errs.length ? { ok: false, title: '일부 값을 바꾸지 못했습니다', lines: errs } : { ok: true, title: `재정 규칙 ${changed.length}개를 바꿨습니다.`, lines: [] };
    });
  });
  on('[data-act="resetRules"]', 'click', () => run(st => resetFinanceRules(st), () => '재정 규칙을 기본값으로 되돌렸습니다.'));
  if (ui.result?.ok) toast(ui.result.title);
}
export { getTeam, totalPayroll };
