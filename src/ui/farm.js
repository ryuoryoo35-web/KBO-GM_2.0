// 육성 화면 (7종): 유망주 리스트 · 2군 로스터(1군 등록·말소) · 2군 경기 결과 · 훈련 관리 · 성장 이력 · 포지션 전환 · 육성 선수 관리
import { esc, teamChip, playerLink, r, table, money, toast } from './dom.js';
import { userTeam, getTeam } from '../core/game-state.js';
import { POS_KO } from '../engines/player.js';
import { act } from './store.js';
import { DEV_TYPES, AMATEUR_TYPES } from '../data/amateur.js';
import { ruleValue, DEFAULT_RULES } from '../data/league-rules.js';
import { FIRST_SQUAD_LIMIT } from '../engines/ai.js';
import { TRAINING, PROGRAM_DESC, INTENSITY, programsFor, setTraining, CONVERSIONS, conversionAptitude, startConversion, cancelConversion, beforeOf } from '../engines/training.js';
import { contractOf, remainingGuaranteed, CONTRACT_TYPES, rulesOf } from '../engines/contracts.js';
import { devCandidates, signDevPlayer, devRosterCount } from '../engines/draft.js';
import { levelOf, scoutingReport } from '../engines/scouting.js';
import { setSquad, clearSquadLocks, promoteDevPlayer, releaseDevPlayer, canPromoteDev, prospectsOf } from '../core/youth.js';
import { entryType } from '../engines/amateur.js';

const TABS = [['prospects', '유망주'], ['farm', '2군 로스터'], ['games', '2군 경기'], ['training', '훈련 관리'], ['history', '성장 이력'], ['convert', '포지션 전환'], ['devroster', '육성 선수']];
const ui = { lastResult: {} };
const devRules = s => s.rules?.development || DEFAULT_RULES.development;
const hand = p => `${p.throws === 'L' ? '좌' : '우'}투${p.bats === 'L' ? '좌' : p.bats === 'S' ? '양' : '우'}타`;
const fmt3 = v => (Number.isFinite(v) ? v.toFixed(3).replace(/^0/, '') : '-');
const squadTag = (t, p) => (t.devRoster?.includes(p.id) ? '<span class="tag">육성</span>' : p.squad === '1군' ? '<b>1군</b>' : p.injury ? '<span class="neg">부상</span>' : '2군');
const keyLine = p => (p.isPitcher ? `구속 ${p.pitch.velocity} · 구위 ${p.pitch.stuff} · 제구 ${p.pitch.control}` : `컨택 ${p.bat.contact} · 파워 ${p.bat.power} · 선구 ${p.bat.eye}`);

function tabs(active) {
  return `<div class="tabs">${TABS.map(([k, l]) => `<a href="#/dev/${k}" class="${k === active ? 'on' : ''}">${l}</a>`).join('')}</div>`;
}
function resultBox(key) {
  const x = ui.lastResult[key];
  return x ? `<div class="card ${x.ok ? '' : 'error'}"><b>${esc(x.title)}</b></div>` : '';
}
function run(key, fn, okTitle) {
  let out = null;
  act(st => {
    try { out = fn(st); if (okTitle) ui.lastResult[key] = { ok: true, title: okTitle(out) }; }
    catch (e) { ui.lastResult[key] = { ok: false, title: e.message }; }
  });
  return out;
}
const farmStat = (s, p) => s.farm?.stats?.[p.id];
function farmLine(s, p) {
  const x = farmStat(s, p);
  if (!x) return '<span class="muted">-</span>';
  if (p.isPitcher) return x.pit.outs ? `${x.pit.g}경기 ${(x.pit.outs / 3).toFixed(1)}이닝 ERA ${(x.pit.er * 27 / x.pit.outs).toFixed(2)}` : '-';
  return x.bat.pa ? `${x.bat.g}경기 타율 ${fmt3(x.bat.h / Math.max(1, x.bat.ab))} ${x.bat.hr}홈런` : '-';
}

// ---------------- 8. 유망주 리스트 ----------------
function prospectsView(s, params) {
  const t = getTeam(s, params[1]) || userTeam(s);
  const mine = t.id === s.userTeamId;
  const list = prospectsOf(s, t);
  const rows = list.map(p => {
    const c = contractOf(s, p);
    return [playerLink(p), p.age, esc(POS_KO[p.pos]), r(p.ovr), r(p.potential), mine ? esc(DEV_TYPES[p.devType]?.label || '-') : '<span class="muted">비공개</span>', squadTag(t, p),
      esc(TRAINING[p.training] || '균형'), esc(INTENSITY[p.intensity]?.label || '보통'), p.focusDev ? '<b>집중</b>' : '', c ? esc(CONTRACT_TYPES[c.type] || c.type) : '-',
      p.draft ? `${p.draft.year} ${p.draft.round ? `${p.draft.round}R` : '육성'}` : '<span class="muted">-</span>', farmLine(s, p)];
  });
  const sumPot = list.filter(p => p.potential >= 65).length;
  return `${tabs('prospects')}
  <section class="card">
    <div class="row between wrap"><h2>${teamChip(t, false)} 유망주 <small class="muted">${list.length}명 (25세 이하·육성 선수)</small></h2>
      <select id="teamSel">${s.teams.map(x => `<option value="${esc(x.id)}" ${x.id === t.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
    <p class="small">잠재력 65 이상 ${sumPot}명 · 육성 코치 ${t.coaches?.development ?? '-'} · 훈련 시설 ${t.facilities?.training ?? '-'} · 의료 시설 ${t.facilities?.medical ?? '-'}</p>
    ${table(['이름', '나이', '포지션', '현재', '잠재', '성장 유형', '소속', '훈련', '강도', '집중 육성', '계약', '입단', '2군 기록'], rows, 'num-tbl')}
  </section>`;
}

// ---------------- 9. 2군 로스터 · 1군 등록/말소 ----------------
function farmView(s) {
  const t = userTeam(s);
  const all = t.roster.map(id => s.players[id]);
  const first = all.filter(p => p.squad === '1군');
  const second = all.filter(p => p.squad !== '1군');
  const dev = (t.devRoster || []).map(id => s.players[id]);
  const locks = t.squadLocks || {};
  const rd = ruleValue(devRules(s).recallDays);
  const rowOf = (p, btn) => [playerLink(p), esc(POS_KO[p.pos]), p.age, r(p.ovr), r(p.potential), keyLine(p), farmLine(s, p),
    p.injury ? `<span class="neg">${esc(p.injury.name)} · ${esc(p.injury.phase)} ${Math.ceil(p.injury.days)}일</span>` : (p.demotedDay != null && (s.dayNo || 0) - p.demotedDay < rd && s.phase === 'regular' ? `<small class="muted">재등록 ${rd - ((s.dayNo || 0) - p.demotedDay)}일 후</small>` : ''),
    locks[p.id] ? '<span class="tag">직접 지정</span>' : '', btn];
  return `${tabs('farm')}
  <section class="card">
    <h2>1군·2군 관리</h2>
    <p class="small">1군 ${first.length}/${FIRST_SQUAD_LIMIT}명 · 2군 ${second.length}명 · 육성 ${dev.length}명 · 말소 후 ${rd}일간 재등록 불가(게임 기본값)</p>
    <p class="muted small">직접 등록·말소한 선수는 '직접 지정'으로 고정되고 나머지는 감독 AI가 자동 구성합니다. 1군이 꽉 찬 상태에서 등록하면 자동 구성된 같은 유형(투수/야수) 선수 중 한 명이 2군으로 내려갑니다. 부상·복귀 때도 직접 지정은 유지되며, 시즌이 끝나면 해제됩니다.</p>
    <div class="actions"><button class="btn small" data-act="clearLocks">직접 지정 모두 해제(자동 구성)</button></div>
    ${resultBox('farm')}
  </section>
  <section class="card"><h3>2군 (${second.length})</h3>
    ${table(['이름', '포지션', '나이', '현재', '잠재', '주요 능력', '2군 기록', '상태', '', ''], second.sort((a, b) => b.ovr - a.ovr).map(p => rowOf(p, p.injury ? '' : `<button class="btn small" data-squad="1군" data-pid="${esc(p.id)}">1군 등록</button>`)), 'num-tbl')}
  </section>
  <section class="card"><h3>1군 (${first.length})</h3>
    ${table(['이름', '포지션', '나이', '현재', '잠재', '주요 능력', '2군 기록', '상태', '', ''], first.sort((a, b) => Number(a.isPitcher) - Number(b.isPitcher) || b.ovr - a.ovr).map(p => rowOf(p, `<button class="btn small" data-squad="2군" data-pid="${esc(p.id)}">말소</button>`)), 'num-tbl')}
  </section>
  ${dev.length ? `<section class="card"><h3>육성 선수 (${dev.length})</h3>${table(['이름', '포지션', '나이', '현재', '잠재', '주요 능력', '2군 기록', '상태', '', ''], dev.map(p => rowOf(p, '<a href="#/dev/devroster">관리</a>')), 'num-tbl')}</section>` : ''}`;
}

// ---------------- 10. 2군 경기 결과 ----------------
function gamesView(s) {
  const farm = s.farm;
  const t = userTeam(s);
  if (!farm) return `${tabs('games')}<section class="card"><p class="muted">2군 기록이 없습니다.</p></section>`;
  const st = Object.entries(farm.standings).map(([id, x]) => ({ ...x, team: getTeam(s, id), pct: x.w / Math.max(1, x.w + x.l) })).sort((a, b) => b.pct - a.pct);
  const mine = farm.results.filter(g => g.home === t.id || g.away === t.id).slice(-15).reverse();
  const stats = Object.entries(farm.stats).filter(([, x]) => x.teamId === t.id).map(([id, x]) => ({ p: s.players[id], ...x })).filter(x => x.p);
  const hit = stats.filter(x => !x.p.isPitcher && x.bat.pa).sort((a, b) => b.bat.pa - a.bat.pa).slice(0, 15);
  const pit = stats.filter(x => x.p.isPitcher && x.pit.outs).sort((a, b) => b.pit.outs - a.pit.outs).slice(0, 12);
  const past = (s.farmHistory || []).slice(-3).reverse();
  return `${tabs('games')}
  <div class="grid2">
    <section class="card"><h3>${farm.year} 2군 순위 <small class="muted">${farm.games}경기 진행</small></h3>
      ${table(['#', '구단', '승', '패', '무', '승률', '득점', '실점'], st.map((x, i) => [i + 1, teamChip(x.team), x.w, x.l, x.t, fmt3(x.pct), x.rs, x.ra]), 'num-tbl')}
      ${past.length ? `<p class="small muted">지난 시즌 1위: ${past.map(h => { const best = Object.entries(h.standings).sort((a, b) => b[1].w - a[1].w)[0]; return `${h.year} ${esc(getTeam(s, best[0])?.short)}`; }).join(' · ')}</p>` : ''}
    </section>
    <section class="card"><h3>우리 2군 최근 경기</h3>
      ${mine.length ? table(['날짜', '경기', '결과', '선발'], mine.map(g => { const home = g.home === t.id; const my = home ? g.hs : g.as, op = home ? g.as : g.hs; return [esc(g.date.slice(5)), `${home ? 'vs' : '@'} ${teamChip(getTeam(s, home ? g.away : g.home))}`, `${my > op ? '<b class="pos">승</b>' : my < op ? '<b class="neg">패</b>' : '무'} ${my}:${op}`, playerLink(s.players[home ? g.hsp : g.asp])]; })) : '<p class="muted">아직 경기가 없습니다.</p>'}
    </section>
  </div>
  <div class="grid2">
    <section class="card"><h3>2군 타자 기록</h3>${table(['이름', '경기', '타석', '타율', '홈런', '타점', '볼넷', '삼진', 'OPS'], hit.map(x => { const b = x.bat; const obp = (b.h + b.bb) / Math.max(1, b.pa); const slg = (b.h + b.d2 + 2 * b.d3 + 3 * b.hr) / Math.max(1, b.ab); return [playerLink(x.p), b.g, b.pa, fmt3(b.h / Math.max(1, b.ab)), b.hr, b.rbi, b.bb, b.so, fmt3(obp + slg)]; }), 'num-tbl')}</section>
    <section class="card"><h3>2군 투수 기록</h3>${table(['이름', '경기', '선발', '승패', '이닝', 'ERA', '삼진', '볼넷'], pit.map(x => { const q = x.pit; return [playerLink(x.p), q.g, q.gs, `${q.w}-${q.l}`, (q.outs / 3).toFixed(1), (q.er * 27 / q.outs).toFixed(2), q.so, q.bb]; }), 'num-tbl')}</section>
  </div>
  <p class="muted small">2군 경기는 간소화된 타석 단위 시뮬레이션이며, 기록은 1군 기록과 분리해 저장됩니다(선수 화면의 2군 통산 기록).</p>`;
}

// ---------------- 11. 훈련 관리 ----------------
function trainingView(s) {
  const t = userTeam(s);
  const ps = [...t.roster, ...(t.devRoster || [])].map(id => s.players[id]).sort((a, b) => a.age - b.age || b.potential - a.potential);
  const sel = p => `<select data-train="${esc(p.id)}">${programsFor(p).map(k => `<option value="${k}" ${k === (p.training || 'balanced') ? 'selected' : ''}>${esc(TRAINING[k])}</option>`).join('')}</select>`;
  const isel = p => `<select data-intensity="${esc(p.id)}">${Object.entries(INTENSITY).map(([k, v]) => `<option value="${k}" ${k === (p.intensity || 'normal') ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select>`;
  return `${tabs('training')}
  <section class="card">
    <h2>훈련 관리</h2>
    <p class="small">육성 코치 ${t.coaches?.development ?? '-'} · 훈련 시설 ${t.facilities?.training ?? '-'} · 집중 육성 ${ps.filter(p => p.focusDev).length}/3명</p>
    <ul class="list small">${Object.entries(PROGRAM_DESC).map(([k, v]) => `<li><b>${esc(TRAINING[k])}</b>: ${esc(v)}</li>`).join('')}
      <li><b>강도</b>: 가볍게(성장 ×0.85, 부상 위험 ×0.85) · 보통 · 강하게(성장 ×1.15, 부상 위험 ×1.3, 2군 선수 피로 누적)</li></ul>
    <p class="muted small">훈련 효과는 시즌 종료 후 성장 계산에 반영됩니다. 부상 위험 배율은 시즌 중 바로 적용됩니다.</p>
    ${resultBox('training')}
    ${table(['이름', '나이', '포지션', '소속', '현재', '잠재', '주요 능력', '훈련 프로그램', '강도', '집중 육성', '부상 위험'], ps.map(p => [playerLink(p), p.age, esc(POS_KO[p.pos]), squadTag(t, p), r(p.ovr), r(p.potential), keyLine(p), sel(p), isel(p),
      `<input type="checkbox" data-focus="${esc(p.id)}" ${p.focusDev ? 'checked' : ''} style="width:auto">`, (p.injuryProne ?? 50) >= 65 ? '<span class="neg">높음</span>' : (p.injuryProne ?? 50) <= 35 ? '낮음' : '보통']), 'num-tbl')}
  </section>`;
}

// ---------------- 12. 성장 이력 ----------------
function historyView(s, params) {
  const t = userTeam(s);
  const ps = [...t.roster, ...(t.devRoster || [])].map(id => s.players[id]).filter(p => p.devHistory?.length);
  const p = s.players[params[1]] || ps.sort((a, b) => b.potential - a.potential)[0];
  const last = ps.map(q => ({ q, h: q.devHistory[q.devHistory.length - 1] })).filter(x => x.h.year === Math.max(...ps.map(z => z.devHistory[z.devHistory.length - 1].year)));
  const risers = last.slice().sort((a, b) => (b.h.ovr[1] - b.h.ovr[0]) - (a.h.ovr[1] - a.h.ovr[0])).slice(0, 8);
  const fallers = last.slice().sort((a, b) => (a.h.ovr[1] - a.h.ovr[0]) - (b.h.ovr[1] - b.h.ovr[0])).slice(0, 5);
  const KO = { contact: '컨택', power: '파워', eye: '선구', avoidK: '삼진억제', speed: '주력', range: '범위', glove: '포구', arm: '송구', stuff: '구위', movement: '무브', control: '제구', stamina: '체력', velocity: '구속' };
  const detail = p && p.devHistory?.length ? table(['시즌', '나이', 'OVR', '잠재력', '평가', '훈련', '강도', '출장', '부상일', '능력 변화'], p.devHistory.slice().reverse().map(h => {
    const b = beforeOf(h);
    return [h.year, h.age, `${h.ovr[0]} → <b>${h.ovr[1]}</b>`, `${h.pot[0]} → ${h.pot[1]}`, esc(h.eval), esc(TRAINING[h.training] || h.training), esc(INTENSITY[h.intensity]?.label || '-'), `${Math.round(h.playing * 100)}% <small class="muted">${esc(h.squad || '')}</small>`, h.injuredDays || 0,
      `<small>${Object.entries(h.diff).map(([k, v]) => `${KO[k] || k} ${b[k]}→${h.after[k]}(${v > 0 ? '+' : ''}${v})`).join(', ') || '변화 없음'}</small>`];
  }), 'num-tbl') : '<p class="muted">성장 기록이 없습니다 (시즌 종료 후 기록됩니다).</p>';
  return `${tabs('history')}
  <section class="card">
    <div class="row between wrap"><h2>성장 이력 ${p ? `· ${playerLink(p)} <small class="muted">${p.age}세 ${esc(POS_KO[p.pos])}</small>` : ''}</h2>
      <select id="histSel">${ps.map(q => `<option value="${esc(q.id)}" ${q === p ? 'selected' : ''}>${esc(q.name)} (${q.age}세 ${esc(POS_KO[q.pos])})</option>`).join('')}</select></div>
    ${p ? `<p class="small">성장 유형: ${esc(DEV_TYPES[p.devType]?.label || '기존 선수(유형 없음)')} · 성장 속도 ${p.growth?.rate ?? '-'} · 전성기 예상 ${p.growth?.peakAge ?? '-'}세${p.potRatings ? ` · 능력치별 잠재력: ${Object.entries(p.potRatings).map(([k, v]) => `${KO[k] || k} ${v}`).join(', ')}` : ''}</p>` : ''}
    ${detail}
    <p class="muted small">출장 = 1군 출장 비중 + 2군 출장(가중치 낮음). 성장 계산에는 나이·잠재력·코치·시설·훈련·강도·성격(사기)·컨디션·부상·개인 편차가 반영됩니다.</p>
  </section>
  ${last.length ? `<div class="grid2"><section class="card"><h3>지난 시즌 성장 상위</h3>${table(['이름', '나이', 'OVR 변화', '평가'], risers.map(x => [playerLink(x.q), x.h.age, `${x.h.ovr[0]} → ${x.h.ovr[1]}`, esc(x.h.eval)]), 'num-tbl')}</section>
  <section class="card"><h3>지난 시즌 하락</h3>${table(['이름', '나이', 'OVR 변화', '부상일'], fallers.map(x => [playerLink(x.q), x.h.age, `${x.h.ovr[0]} → ${x.h.ovr[1]}`, x.h.injuredDays]), 'num-tbl')}</section></div>` : ''}`;
}

// ---------------- 13. 포지션 전환 ----------------
function convertView(s) {
  const t = userTeam(s);
  const ps = [...t.roster, ...(t.devRoster || [])].map(id => s.players[id]);
  const active = ps.filter(p => p.conversion && !p.conversion.done);
  const done = ps.filter(p => p.conversion?.done);
  const cands = ps.filter(p => CONVERSIONS[p.pos] && !(p.conversion && !p.conversion.done)).sort((a, b) => a.age - b.age).slice(0, 40);
  const optRows = cands.map(p => [playerLink(p), p.age, esc(POS_KO[p.pos]), r(p.ovr),
    CONVERSIONS[p.pos].map(to => { const a = conversionAptitude(p, to); return `<button class="btn small" data-convert="${esc(p.id)}" data-to="${to}">${esc(POS_KO[to])} (적성 ${Math.round(a * 100)})</button>`; }).join(' ')]);
  return `${tabs('convert')}
  <section class="card"><h2>포지션 전환</h2>
    <p class="small">지원 전환: 유격수→2루수·3루수, 2루수·3루수→1루수, 외야수→1루수, 중견수→코너 외야, 포수→1루수, 선발↔구원. 전환에는 훈련 기간이 필요하고(2군 출장 시 단축), 성공 여부는 신체 조건·수비 능력·기존 경험(적성)에 따라 달라집니다. 성공하면 새 포지션 수비 적성은 낮게 시작해 시즌 경험마다 오릅니다.</p>
    ${resultBox('convert')}
    ${active.length ? table(['이름', '전환', '적성', '진행', '2군 출장', ''], active.map(p => { const c = p.conversion; return [playerLink(p), `${esc(POS_KO[c.from])} → ${esc(POS_KO[c.to])}`, Math.round(c.apt * 100), `<span class="capbar" style="display:inline-block;width:120px"><i style="width:${Math.min(100, c.progress / c.required * 100)}%"></i></span> ${Math.floor(c.progress)}/${c.required}일`, c.games || 0, `<button class="btn small danger" data-cancelconv="${esc(p.id)}">중단</button>`]; }), 'num-tbl') : '<p class="muted">진행 중인 전환 훈련이 없습니다.</p>'}
  </section>
  <section class="card"><h3>전환 시작</h3>${table(['이름', '나이', '현재 포지션', 'OVR', '전환 가능(적성)'], optRows, 'num-tbl')}</section>
  ${done.length ? `<section class="card"><h3>전환 기록</h3>${table(['이름', '전환', '결과', '현재 수비 적성'], done.map(p => { const c = p.conversion; return [playerLink(p), `${esc(POS_KO[c.from])} → ${esc(POS_KO[c.to])}`, c.success ? '<b class="pos">성공</b>' : `<span class="neg">${esc(c.note || '실패')}</span>`, p.isPitcher ? '-' : (p.field.positions[c.to] ?? '-')]; }), 'num-tbl')}</section>` : ''}`;
}

// ---------------- 14. 육성 선수 관리 ----------------
function devRosterView(s) {
  const t = userTeam(s);
  const max = ruleValue(devRules(s).devRosterMax);
  const dev = (t.devRoster || []).map(id => s.players[id]);
  const incoming = (t.incoming || []).map(id => s.players[id]).filter(p => p?.devPlayer);
  const cands = devCandidates(s).map(p => ({ p, rep: scoutingReport(s, t, p) })).sort((a, b) => (b.rep.est ? b.rep.overall : 0) - (a.rep.est ? a.rep.overall : 0)).slice(0, 40);
  const canPromote = canPromoteDev(s);
  const rosterMax = ruleValue(rulesOf(s).rosterMax);
  return `${tabs('devroster')}
  <section class="card"><h2>육성 선수 관리</h2>
    <p class="small">육성 선수 ${devRosterCount(s, t)}/${max}명 (소속선수 정원 ${rosterMax}명과 별도, 게임 기본값) · 정식 선수 등록: ${canPromote ? '<b>가능</b>' : `${ruleValue(devRules(s).devPromoteFrom).replace('-', '월 ')}일부터 가능`} · 현재 소속선수 ${t.roster.length}/${rosterMax}명</p>
    <p class="muted small">육성 선수를 방출하면 남은 보장 연봉을 구단이 부담합니다. 육성 계약은 1년 단위로, 오프시즌에 자동 재계약됩니다(필요 없으면 방출).</p>
    ${resultBox('dev')}
    ${dev.length ? table(['이름', '나이', '포지션', '현재', '잠재', '주요 능력', '2군 기록', '입단', '방출 비용', ''], dev.map(p => [playerLink(p), p.age, esc(POS_KO[p.pos]), r(p.ovr), r(p.potential), keyLine(p), farmLine(s, p), p.rookieYear ?? '-', money(remainingGuaranteed(s, contractOf(s, p))),
      `<button class="btn small primary" data-promote="${esc(p.id)}" ${canPromote ? '' : 'disabled'}>정식 등록</button> <button class="btn small danger" data-releasedev="${esc(p.id)}">방출</button>`]), 'num-tbl') : '<p class="muted">육성 선수가 없습니다.</p>'}
    ${incoming.length ? `<p class="small">입단 예정 육성 선수: ${incoming.map(p => esc(p.name)).join(', ')} (오프시즌 개장 때 등록)</p>` : ''}
  </section>
  <section class="card"><h3>육성 선수 계약 후보 (드래프트 미지명 선수)</h3>
    ${s.draft?.status === 'done' && s.draft.year === s.year && s.phase !== 'offseason'
      ? table(['이름', '유형', '포지션', '나이', '종합(추정)', '추정 잠재', '진출 의사', ''], cands.map(({ p, rep }) => [`<a href="#/draft/player/${esc(p.id)}" class="plink">${esc(p.name)}</a>`, esc(AMATEUR_TYPES[entryType(s, p)]?.label || '-'), esc(POS_KO[p.pos]), p.age, rep.est ? rep.overall : '?', rep.est ? r(rep.est.potential) : '?', p.amateur.proIntent >= 60 ? '강함' : p.amateur.proIntent >= 35 ? '보통' : '약함', `<button class="btn small" data-signdev="${esc(p.id)}">육성 계약</button>`]), 'num-tbl')
      : '<p class="muted">드래프트가 끝난 뒤부터 오프시즌 개장 전까지 미지명 선수와 육성 계약을 맺을 수 있습니다.</p>'}
  </section>`;
}

export function render(s, view, params) {
  const sub = params[0] || 'prospects';
  if (sub === 'farm') return farmView(s);
  if (sub === 'games') return gamesView(s);
  if (sub === 'training') return trainingView(s);
  if (sub === 'history') return historyView(s, params);
  if (sub === 'convert') return convertView(s);
  if (sub === 'devroster') return devRosterView(s);
  return prospectsView(s, params);
}

let lastSub = null;
export function bind(root, s, view, params) {
  const sub = params[0] || 'prospects';
  if (sub !== lastSub) { ui.lastResult = {}; lastSub = sub; }
  const on = (sel, ev, fn) => root.querySelectorAll(sel).forEach(el => el.addEventListener(ev, e => { if (ev !== 'change') e.preventDefault(); fn(el, e); }));
  on('#teamSel', 'change', el => { location.hash = `#/dev/prospects/${el.value}`; });
  on('#histSel', 'change', el => { location.hash = `#/dev/history/${el.value}`; });
  on('[data-squad]', 'click', el => run('farm', st => setSquad(st, st.userTeamId, el.dataset.pid, el.dataset.squad), p => `${p.name}: ${el.dataset.squad === '1군' ? '1군 등록' : '1군 말소'} 완료`));
  on('[data-act="clearLocks"]', 'click', () => run('farm', st => clearSquadLocks(st, st.userTeamId), () => '자동 구성으로 되돌렸습니다.'));
  on('[data-train]', 'change', el => run('training', st => setTraining(st, st.userTeamId, el.dataset.train, el.value, null), p => `${p.name}: ${TRAINING[el.value]} 훈련`));
  on('[data-intensity]', 'change', el => run('training', st => setTraining(st, st.userTeamId, el.dataset.intensity, null, el.value), p => `${p.name}: 훈련 강도 ${INTENSITY[el.value].label}`));
  on('[data-focus]', 'change', el => run('training', st => {
    const p = st.players[el.dataset.focus];
    const t = userTeam(st);
    if (el.checked && [...t.roster, ...(t.devRoster || [])].filter(id => st.players[id].focusDev).length >= 3) throw new Error('집중 육성은 3명까지 지정할 수 있습니다.');
    p.focusDev = el.checked; return p;
  }, p => `${p.name}: 집중 육성 ${p.focusDev ? '지정' : '해제'}`));
  on('[data-convert]', 'click', el => run('convert', st => startConversion(st, st.userTeamId, el.dataset.convert, el.dataset.to), c => `전환 훈련 시작 (예상 ${c.required}일, 적성 ${Math.round(c.apt * 100)})`));
  on('[data-cancelconv]', 'click', el => run('convert', st => cancelConversion(st, st.userTeamId, el.dataset.cancelconv), () => '전환 훈련을 중단했습니다.'));
  on('[data-promote]', 'click', el => run('dev', st => promoteDevPlayer(st, st.userTeamId, el.dataset.promote), p => `${p.name}: 정식 선수로 등록했습니다.`));
  on('[data-releasedev]', 'click', el => { run('dev', st => releaseDevPlayer(st, st.userTeamId, el.dataset.releasedev), cost => `방출 완료 (잔여 연봉 ${money(cost)} 지급)`); toast('육성 선수 방출'); });
  on('[data-signdev]', 'click', el => run('dev', st => signDevPlayer(st, st.userTeamId, el.dataset.signdev), res => (res.result === 'signed' ? '육성 선수 계약 완료 (오프시즌 개장 때 등록)' : '선수가 육성 계약을 거절했습니다(진학 희망).')));
}
export { levelOf };
