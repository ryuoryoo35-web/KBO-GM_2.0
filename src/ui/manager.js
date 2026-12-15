// v0.6 감독·전술 화면: 감독 · 코칭스태프 · 전술 · 라인업 · 경기 작전 · 선수단 분위기
// 화면은 표시와 입력만 담당한다. 모든 값은 core/coaching · core/manager-ops · core/live-game · core/clubhouse 를 거쳐
// 경기 엔진이 실제로 읽는 데이터(team.tactics · lineups · roles · club.staff · state.live)에 저장된다.
import { esc, table, money, toast, playerLink, r as rate } from './dom.js';
import { userTeam } from '../core/game-state.js';
import { act } from './store.js';
import { MANAGER_ABILITIES, COACH_ABILITIES, ROLE_DEFS, PERSONALITIES, TACTIC_DEFAULT, TACTIC_LABELS, TACTIC_OPTIONS, TACTIC_RANGES, TACTIC_PRESETS } from '../data/manager-data.js';
import { managerOf, personOf, marketFor, hirePerson, firePerson, evaluateManager, expectedPct, coachGrowthContext, roleRating } from '../core/coaching.js';
import { normalizeTactics, eff, managerContext } from '../engines/tactics.js';
import { setTactics, setTacticPreset, saveCustomTactic, deleteCustomTactic, setLineupMode, setManualLineup, autoLineup, setPitchingRoles, setNextStarter } from '../core/manager-ops.js';
import { LINEUP_POS, buildDepth, recentUsage } from '../engines/ai.js';
import { liveStart, liveOrder, liveAuto, liveCancel, userGameToday } from '../core/live-game.js';
import { teamMeeting, playerTalk, playOf } from '../core/clubhouse.js';
import { fiscalYear } from '../engines/finance.js';

const TABS = [['mgr', '감독'], ['staff', '코칭스태프'], ['tactics', '전술'], ['lineup', '라인업·보직'], ['live', '경기 작전'], ['clubhouse', '선수단 분위기']];
const ui = { result: null, route: null, market: null };
const ROLE_KEYS = Object.keys(ROLE_DEFS);
const resultBox = () => (ui.result ? `<div class="card ${ui.result.ok ? '' : 'error'}"><b>${esc(ui.result.title)}</b>${ui.result.lines?.length ? `<ul class="list">${ui.result.lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}</div>` : '');
const tabs = a => `<div class="tabs">${TABS.map(([k, l]) => `<a href="#/manager/${k}" class="${k === a ? 'on' : ''}">${l}</a>`).join('')}</div>`;
const P = (s, id) => s.players[id];
const nm = (s, id) => esc(P(s, id)?.name || '-');
const styleLabel = k => esc(PERSONALITIES[k]?.label || k);
const sel = (name, opts, val, attrs = '') => `<select name="${name}" ${attrs}>${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(val ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

// ---------------- 1. 감독 ----------------
function mgrView(s) {
  const t = userTeam(s);
  const mp = managerOf(s, t);
  const entry = t.club.staff.find(x => x.role === 'manager');
  if (!mp) return `<div class="card error">감독이 공석입니다. 코칭스태프 탭에서 감독을 선임하세요.</div>${marketBlock(s, t, 'manager')}`;
  const ev = evaluateManager(s, t);
  const seat = t.mgrSeat || {};
  const per = PERSONALITIES[mp.style];
  const abil = Object.entries(MANAGER_ABILITIES).map(([k, l]) => [esc(l), rate(mp.m[k])]);
  const EVK = { winPct: '승률', vsExpect: '기대 대비 성적', rank: '순위', postseason: '포스트시즌', squad: '선수단 관리(감독 신뢰)', prospects: '유망주 성장', ownerGoals: '구단주 목표', value: '연봉 대비 성과', morale: '선수단 분위기', fans: '팬 만족도' };
  const career = mp.career.filter(c => c.w != null || c.event).slice(-20).reverse().map(c => [c.year, esc(s.teams.find(x => x.id === c.teamId)?.short || c.teamId || '-'), esc(ROLE_DEFS[c.role]?.label || c.role || '-'), c.w != null ? `${c.w}승 ${c.l}패 · ${c.rank}위${c.champ ? ' 🏆' : c.ps ? ' (PS)' : ''}${c.eval != null ? ` · 평가 ${c.eval}` : ''}` : esc(c.event)]);
  const evals = (t.mgrEvals || []).slice().reverse().map(e => [e.year, esc(s.people[e.manager]?.name || '-'), `${e.w}승 ${e.l}패`, `${e.rank}위`, e.score]);
  const M = managerContext(s, t);
  const show = ['steal', 'hitAndRun', 'bunt', 'running', 'pinchHit', 'shift', 'defSub', 'hook', 'bullpenEarly', 'lefty'];
  const tilt = show.map(k => [esc(TACTIC_LABELS[k]), t.tactics?.[k] ?? TACTIC_DEFAULT[k], Math.round(eff(M, k))]);
  return `<div class="grid2"><div class="card"><h2>${esc(mp.name)} 감독${entry?.interim ? ' <span class="neg">(감독 대행)</span>' : ''}</h2>
    <p>${mp.age}세 · ${esc(mp.nation)}${mp.player ? ` · 선수 출신(${esc(mp.player.pos)}, ${mp.player.years}시즌)` : ''} · 지도자 경력 ${mp.exp}년 · 명성 ${mp.reputation}</p>
    <p><b>성향: ${styleLabel(mp.style)}</b> — ${esc(per?.desc || '')}</p>
    <p>계약 ${entry.startYear}~${entry.endYear} · 연봉 ${money(entry.salary)}${entry.options?.postseasonBonus ? ` · 옵션: 포스트시즌 진출 보너스 ${money(entry.options.postseasonBonus)}` : ''}</p>
    ${table(['능력', '값'], abil)}
    <p class="muted small">감독 능력은 선수 능력치에 더해지지 않습니다. 경기 운영·투수 운용·타자 운용 능력은 작전 성공 확률·투수 상태·대타 효과를 얼마나 정확히 읽는지(판단 오차)로 작동하고, 성향은 같은 상황에서 어떤 결정을 내리는지를 바꿉니다.</p></div>
  <div class="card"><h3>${s.year} 평가 (진행 중)</h3>
    <div class="kpis"><div class="kpi"><span>종합 평가</span><b>${ev.score}</b><small>기대 승률 ${(seat.exp ?? expectedPct(s, t)).toFixed(3)}</small></div>
    <div class="kpi"><span>경질 압박</span><b class="${(seat.pressure || 0) >= 70 ? 'neg' : ''}">${Math.round(seat.pressure || 0)}</b><small>${seat.warned ? '구단주 경고 받음' : '70 이상이면 구단주 경고'}${seat.demand ? ' · 감독 교체 요구 중' : ''}</small></div></div>
    ${table(['항목', '점수'], Object.entries(ev.parts).map(([k, v]) => [esc(EVK[k] || k), v]))}
    <p class="muted small">평가는 승률·기대 대비 성적·순위·포스트시즌·선수단 관리·유망주 성장·구단주 목표·연봉 대비 성과·분위기·팬 만족을 함께 봅니다. 짧은 연패만으로는 경질되지 않습니다(AI 구단은 60경기 이후 기대보다 크게 못하고 압박이 높을 때만 시즌 중 경질).</p>
    <div class="row"><button class="btn small" data-fire="manager">감독 해임(수석코치 대행)</button> <a class="btn small ghost" href="#/manager/staff">새 감독 찾기</a></div></div></div>
  ${resultBox()}
  <div class="card"><h3>성향이 실제 작전에 주는 영향</h3>${table(['항목', '구단 전술 값', '감독 성향 반영 후(경기 엔진이 쓰는 값)'], tilt)}
    <p class="muted small">구단 전술은 전술 탭에서 정하고, 감독 성향이 그 위에 기울기(40%)를 더합니다.</p></div>
  <div class="grid2"><div class="card"><h3>지도자 경력</h3>${career.length ? table(['연도', '구단', '직책', '성적·사건'], career) : '<p class="muted">기록이 없습니다.</p>'}</div>
  <div class="card"><h3>역대 감독 평가 (우리 구단)</h3>${evals.length ? table(['연도', '감독', '성적', '순위', '평가'], evals) : '<p class="muted">첫 시즌이 끝나면 기록됩니다.</p>'}</div></div>`;
}

// ---------------- 2. 코칭스태프 ----------------
function growthNote(s, t, role) {
  const ps = t.roster.map(id => P(s, id)).filter(p => p && !p.retired);
  const pick = { hitting: [p => !p.isPitcher && p.squad === '1군', 'contact'], pitching: [p => p.isPitcher && p.squad === '1군', 'stuff'], fielding: [p => !p.isPitcher && p.squad === '1군' && p.pos !== 'C', 'range'], battery: [p => p.pos === 'C', 'glove'], farmHitting: [p => !p.isPitcher && p.squad !== '1군', 'contact'], farmPitching: [p => p.isPitcher && p.squad !== '1군', 'stuff'] }[role];
  if (!pick) return '';
  const g = ps.filter(pick[0]).map(p => coachGrowthContext(s, t, p)?.w?.[pick[1]]?.up).filter(Boolean);
  if (!g.length) return '';
  const a = g.reduce((x, y) => x + y, 0) / g.length;
  return `성장 배율 평균 ×${a.toFixed(2)}`;
}
function staffView(s) {
  const t = userTeam(s);
  const rows = ROLE_KEYS.map(role => {
    const x = t.club.staff.find(q => q.role === role);
    const p = x && s.people[x.id];
    const top = p ? Object.entries(ROLE_DEFS[role].w || MANAGER_ABILITIES).slice(0, 3).map(([k]) => `${(COACH_ABILITIES[k] || MANAGER_ABILITIES[k] || k).replace(' 지도', '')} ${role === 'manager' ? p.m[k] : p.c[k]}`).join(' · ') : '';
    return [esc(ROLE_DEFS[role].label), p ? `${esc(p.name)} <small class="muted">${p.age}세${p.player ? ' · 선수 출신' : ''}${x.interim ? ' · 대행' : ''}</small>` : '<span class="neg">공석</span>', x ? x.rating : '-', esc(top), x ? money(x.salary) : '-', x ? `${x.startYear}~${x.endYear}` : '-', growthNote(s, t, role),
      `<button class="btn small ghost" data-market="${role}">후보 보기</button> ${x ? `<button class="btn small ghost" data-fire="${role}">해임</button>` : ''}`];
  });
  return `<div class="card"><h2>코칭스태프</h2>
    ${table(['직책', '이름', '직책 능력', '주요 능력', '연봉', '계약', '선수 성장 효과', ''], rows)}
    <p class="muted small">타격코치(1군)는 타자 컨택·장타·선구안 성장, 투수코치는 구위·변화구·제구 성장과 구종 발전(새 구종 습득·보조 구종 위력), 수비·배터리 코치는 수비·포수 성장, 2군 코치는 2군·육성 선수 성장을 맡습니다. 효과는 젊을수록, 훈련 프로그램이 코치 분야와 맞을수록 커지고, 잠재력 여유와 출전 시간이 없으면 거의 없습니다. 해임하면 남은 계약 연봉을 보상금으로 냅니다.</p></div>
  ${resultBox()}${ui.market ? marketBlock(s, t, ui.market) : ''}`;
}
function marketBlock(s, t, role) {
  const off = s.phase === 'offseason';
  const list = marketFor(s, t, role, { limit: 12, includeEmployed: off });
  const rows = list.map(c => [esc(c.name), c.age, c.rating, role === 'manager' ? styleLabel(c.style) : '', c.reputation, money(c.salary), `${c.startYear}~${c.endYear}`,
    c.employed ? `<span class="muted small">${esc(s.teams.find(x => x.id === c.teamId)?.short || '')} ${esc(ROLE_DEFS[c.curRole]?.label || '')}</span>` : 'FA',
    `<button class="btn small" data-hire="${role}|${esc(c.id)}">${c.employed ? '영입 제안' : '선임'}</button>`]);
  return `<div class="card"><h3>${esc(ROLE_DEFS[role].label)} 후보</h3>${rows.length ? table(['이름', '나이', '직책 능력', '성향', '명성', '요구 연봉', '계약', '소속', ''], rows) : '<p class="muted">후보가 없습니다.</p>'}
    <p class="muted small">${off ? '다른 구단 지도자는 승격(코치 → 수석·감독)이거나 현재 연봉의 125% 이상을 줄 때만 옵니다.' : '시즌 중에는 FA 지도자만 영입할 수 있습니다(다른 구단 지도자 영입은 오프시즌).'} 코칭스태프 예산 안에서만 선임됩니다.</p></div>`;
}

// ---------------- 3. 전술 ----------------
const GROUPS = [['공격', ['approach', 'steal', 'hitAndRun', 'bunt', 'running', 'pinchHit', 'platoon', 'greenLight']], ['수비', ['infield', 'outfield', 'shift', 'buntDefense', 'holdRunners', 'defSub', 'ibb']], ['투수 운용', ['hook', 'pitchCap', 'bullpenEarly', 'lefty', 'closer', 'maxConsecutive', 'longRelief', 'tto']]];
function field(k, v) {
  if (TACTIC_OPTIONS[k]) return sel(k, Object.entries(TACTIC_OPTIONS[k]), v, 'class="tac"');
  const [lo, hi] = TACTIC_RANGES[k] || [0, 100];
  if (hi - lo === 1) return sel(k, [[0, '사용 안 함'], [1, '사용']], v, 'class="tac"');
  return `<input class="tac" name="${k}" type="number" min="${lo}" max="${hi}" step="1" value="${v}">`;
}
function tacticsView(s) {
  const t = userTeam(s);
  const tc = normalizeTactics(t.tactics);
  const M = managerContext(s, t);
  const blocks = GROUPS.map(([g, keys]) => `<div class="card"><h3>${g}</h3>${table(['항목', '설정', '실제 적용(감독 성향 포함)'], keys.map(k => [esc(TACTIC_LABELS[k]), field(k, tc[k]), esc(typeof eff(M, k) === 'number' ? Math.round(eff(M, k)) : TACTIC_OPTIONS[k]?.[eff(M, k)] ?? eff(M, k))]))}</div>`).join('');
  const custom = (t.customTactics || []).map(c => `<button class="btn small ghost" data-preset="custom:${esc(c.name)}">${esc(c.name)}</button><button class="btn small ghost" data-delcustom="${esc(c.name)}" title="삭제">✕</button>`).join(' ');
  return `<div class="card"><h2>팀 전술 ${tc.name ? `<small class="muted">${esc(tc.name)}</small>` : tc.preset ? `<small class="muted">${esc(TACTIC_PRESETS[tc.preset]?.label)}</small>` : ''}</h2>
    <div class="row">프리셋: ${Object.entries(TACTIC_PRESETS).map(([k, v]) => `<button class="btn small" data-preset="${k}">${esc(v.label)}</button>`).join(' ')}</div>
    <div class="row">사용자 전술: ${custom || '<span class="muted small">없음</span>'}</div>
    <p class="muted small">숫자 항목은 0~100(50 = 리그 평균 빈도). 모든 값은 경기 엔진의 실제 판단(도루 시도 기준, 번트·히트앤드런 빈도, 수비 위치·시프트 타구 처리, 투수 교체 시점·불펜 보직, 연투 한도)에 쓰입니다. 어떤 전술도 항상 유리하지 않습니다 — 예) 도루는 주자 능력이 낮으면 아웃이 늘고, 시프트는 밀어치는 타자에게 손해, 전진 수비는 땅볼 아웃 대신 안타가 늘어납니다.</p></div>
  <form id="tacForm"><div class="grid2">${blocks}</div>
  <div class="card"><div class="row"><button class="btn small primary" data-act="saveTac">전술 적용</button> <label>사용자 전술로 저장 <input name="customName" placeholder="이름" maxlength="20"></label> <button class="btn small" data-act="saveCustom">저장</button></div></div></form>
  ${resultBox()}`;
}

// ---------------- 4. 라인업 · 투수 보직 · 출전 시간 ----------------
function lineupEditor(s, t, hand, hitters) {
  const cur = t.lineups?.[hand] || autoLineup(s, t.id, hand);
  const opts = [['', '-'], ...hitters.map(p => [p.id, `${p.name} (${p.pos}${p.squad !== '1군' ? ' · 2군' : ''}${p.injury ? ' · 부상' : ''})`])];
  const rows = Array.from({ length: 9 }, (_, i) => [i + 1, sel(`id${i}`, opts, cur[i]?.id), sel(`pos${i}`, LINEUP_POS.map(x => [x, x]), cur[i]?.pos)]);
  return `<div class="card"><h3>상대 선발 ${hand === 'R' ? '우완' : '좌완'}용 수동 라인업 ${t.lineups?.[hand] ? '' : '<small class="muted">(미저장 — 감독 AI 라인업 표시 중)</small>'}</h3>
    <form class="lineupForm" data-hand="${hand}">${table(['타순', '선수', '수비'], rows)}
    <div class="row"><button class="btn small primary">저장</button> <button class="btn small ghost" data-autofill="${hand}">감독 AI 라인업으로 채우기</button></div></form></div>`;
}
function lineupView(s) {
  const t = userTeam(s);
  const all = t.roster.map(id => P(s, id)).filter(p => p && !p.retired);
  const hitters = all.filter(p => !p.isPitcher && p.squad === '1군').sort((a, b) => b.ovr - a.ovr);
  const pit = all.filter(p => p.isPitcher && p.squad === '1군').sort((a, b) => b.ovr - a.ovr);
  const d = t.depth || buildDepth(t, s.players);
  const M = managerContext(s, t);
  const prev = autoLineup(s, t.id, 'R');
  const popts = [['', '자동'], ...pit.map(p => [p.id, `${p.name} (${p.pos}·${p.throws === 'L' ? '좌' : '우'})`])];
  const roleSel = (name, val) => sel(name, popts, val);
  const R = t.roles || {};
  const rot = Array.from({ length: 5 }, (_, i) => roleSel(`rot${i}`, R.rotation?.[i] ?? '')).join(' ');
  const dn = s.dayNo || 0;
  const usage = pit.map(p => { const u = recentUsage(p, dn); return [playerLink(p), esc(p.pos), d.rotation.includes(p.id) ? '선발' : p.id === d.closer ? '마무리' : d.setup.includes(p.id) ? '필승조' : (d.long || []).includes(p.id) ? '롱릴리프' : (d.lefty || []).includes(p.id) ? '좌완 원포인트' : '불펜', Math.round(p.fatigue || 0), u.consecutive, u.last3, u.daysSinceStart >= 99 ? '-' : u.daysSinceStart, playOf(s, p).gs, playOf(s, p).relief]; });
  const ptime = hitters.map(p => { const pl = playOf(s, p); return [playerLink(p), esc(p.pos), pl.gs, pl.ph, pl.pr, pl.ds, pl.rest, pl.bench, Math.round(p.fatigue || 0), p.rel != null ? Math.round(p.rel) : '-']; });
  const startOpts = [['', '로테이션 순서'], ...pit.filter(p => d.rotation.includes(p.id) || p.pos === 'SP').map(p => [p.id, `${p.name} (휴식 ${recentUsage(p, dn).daysSinceStart >= 99 ? '충분' : recentUsage(p, dn).daysSinceStart + '일'})`])];
  return `<div class="card"><h2>라인업 방식: ${t.lineupMode === 'manual' ? '수동(저장 라인업)' : '감독 AI 자동'}</h2>
    <div class="row"><button class="btn small ${t.lineupMode !== 'manual' ? 'primary' : ''}" data-lmode="auto">감독 AI 자동</button> <button class="btn small ${t.lineupMode === 'manual' ? 'primary' : ''}" data-lmode="manual">수동 라인업 사용</button></div>
    <p class="muted small">자동: 감독이 성적·최근 컨디션(form)·피로·부상·좌우 플래툰·수비 적합도·휴식 필요·경기 중요도와 성향(베테랑·유망주·스타 선호)을 보고 매 경기 짭니다. 수동: 상대 선발이 우완/좌완일 때 저장한 라인업을 쓰고, 부상·2군 강등 선수 자리만 감독이 같은 포지션으로 채웁니다.${t.lineupNotes?.length ? ` 최근 대체: ${esc(t.lineupNotes.join(', '))}` : ''}</p>
    <h3>오늘 감독 AI 라인업 미리보기(상대 우완)</h3>${table(['타순', '선수', '수비', '감독 판단 근거'], prev.map((l, i) => { const p = P(s, l.id); return [i + 1, playerLink(p), esc(l.pos), `타격 ${Math.round(p.bat.contact)}/${Math.round(p.bat.power)} · 최근 ${(p.form || 0) >= 0 ? '+' : ''}${(p.form || 0).toFixed(2)} · 피로 ${Math.round(p.fatigue || 0)}${p.field.positions[l.pos] ? '' : ' · 비주 포지션'}`]; }))}
    <p class="muted small">감독 ${esc(M.name)}(${styleLabel(M.style)}) · 플래툰 비중 ${Math.round(eff(M, 'platoon'))}</p></div>
  ${resultBox()}
  <div class="grid2">${lineupEditor(s, t, 'R', hitters)}${lineupEditor(s, t, 'L', hitters)}</div>
  <div class="card"><h3>투수 보직 ${t.roles ? '<small class="muted">(직접 지정)</small>' : '<small class="muted">(감독 AI 자동)</small>'}</h3>
    <form id="rolesForm"><p>선발 로테이션: ${rot}</p>
    <p>마무리: ${roleSel('closer', R.closer ?? '')} 필승조: ${[0, 1, 2].map(i => roleSel(`setup${i}`, R.setup?.[i] ?? '')).join(' ')}</p>
    <p>롱릴리프: ${[0, 1].map(i => roleSel(`long${i}`, R.long?.[i] ?? '')).join(' ')} 좌완 원포인트: ${[0, 1].map(i => roleSel(`lefty${i}`, R.lefty?.[i] ?? '')).join(' ')}</p>
    <div class="row"><button class="btn small primary">보직 저장</button> <button class="btn small ghost" data-act="autoRoles">감독 AI에게 맡기기</button></div></form>
    <form id="nextForm" class="form"><label>다음 경기 선발 ${sel('pid', startOpts, d.nextStarter || '')}</label><button class="btn small">지정</button></form>
    <p class="muted small">현재: 로테이션 ${d.rotation.map(id => nm(s, id)).join(' → ')} · 마무리 ${nm(s, d.closer)} · 필승조 ${d.setup.map(id => nm(s, id)).join(', ') || '-'} · 롱 ${(d.long || []).map(id => nm(s, id)).join(', ') || '-'} · 좌완 ${(d.lefty || []).map(id => nm(s, id)).join(', ') || '-'} · 연투 한도 ${eff(M, 'maxConsecutive')}일</p></div>
  <div class="card"><h3>투수 사용 현황</h3>${table(['투수', '포지션', '보직', '피로', '연속 등판', '3일 투구 수', '선발 후 휴식', '선발', '구원'], usage)}</div>
  <div class="card"><h3>야수 출전 시간 (${s.year})</h3>${table(['선수', '포지션', '선발', '대타', '대주자', '대수비', '결장', '연속 벤치', '피로', '감독과의 관계'], ptime)}</div>`;
}

// ---------------- 5. 경기 작전 ----------------
const PLAY = [['swing', '강공'], ['bunt', '희생번트'], ['buntHit', '기습번트'], ['steal', '도루'], ['doubleSteal', '더블 스틸'], ['hnr', '히트앤드런'], ['rnh', '런앤히트']];
function liveView(s) {
  const L = s.live;
  const today = userGameToday(s);
  if (!L) {
    if (!today) return `<div class="card"><h2>경기 작전</h2><p class="muted">오늘은 우리 구단 경기가 없습니다(${s.phase === 'regular' ? '휴식일' : s.phase === 'postseason' ? '포스트시즌 미진출 또는 탈락' : '시즌이 아닙니다'}).</p></div>`;
    const opp = s.teams.find(x => x.id === (today.game.home === s.userTeamId ? today.game.away : today.game.home));
    return `<div class="card"><h2>오늘 경기: ${today.game.home === s.userTeamId ? 'vs' : '@'} ${esc(opp.name)}</h2>
      <p>직접 지휘하면 우리 타석·수비 차례마다 경기가 멈추고, 감독 AI의 판단 근거를 보면서 작전·대타·대주자·투수 교체·대수비·수비 위치를 지시할 수 있습니다. 지시하지 않은 상황은 감독 AI가 평소처럼 판단합니다. 결과는 그대로 시즌 기록에 들어갑니다.</p>
      <div class="row"><button class="btn small primary" data-live="every">모든 타석 지휘</button> <button class="btn small" data-live="key">주요 상황만 지휘</button></div>
      <p class="muted small">주요 상황 = 주자가 있을 때, 7회 이후 3점 차 이내, 투구 수가 한도에 가까울 때, 6회 이후 이닝 시작. 경기를 시작하면 선발·라인업이 확정됩니다. 하루 진행을 누르면 남은 부분은 감독 AI가 마칩니다.</p></div>${resultBox()}`;
  }
  if (L.box) return `<div class="card"><h2>경기 종료</h2><p>${esc(L.box.away.teamId)} ${L.box.away.runs} : ${L.box.home.runs} ${esc(L.box.home.teamId)} — 지시 ${Object.keys(L.orders).length}회. '하루 진행'을 누르면 결과가 기록됩니다.</p></div>`;
  const x = L.situation;
  if (!x) return `<div class="card"><p>상황을 불러오는 중입니다.</p><button class="btn small" data-live-run>계속</button></div>`;
  const base = i => (x.bases[i] ? `<b>${esc(x.bases[i].name)}</b> <small>(주력 ${x.bases[i].speed})</small>` : '—');
  const line = (i, id) => `<tr><td>${esc(id)}</td>${x.line[i].map(v => `<td>${v}</td>`).join('')}<td><b>${x.score[i]}</b></td></tr>`;
  const head = `<div class="card"><h2>${x.inning}회${x.top ? '초' : '말'} · ${x.outs}아웃 · ${x.mine === 'bat' ? '우리 공격' : '우리 수비'}</h2>
    <table class="tbl"><tbody>${line(0, L.away)}${line(1, L.home)}</tbody></table>
    <p>1루 ${base(0)} · 2루 ${base(1)} · 3루 ${base(2)}</p>
    <p>타자: <b>${esc(x.batter.name)}</b> (${x.batter.order}번 · ${x.batter.bats === 'L' ? '좌타' : x.batter.bats === 'S' ? '양타' : '우타'} · 상대 투수 상대 타격 가치 ${x.batter.value}) · 투수: <b>${esc(x.pitcher.name)}</b> (${x.pitcher.throws === 'L' ? '좌완' : '우완'} · 투구 수 ${x.pitcher.pitches} · 감독이 보는 한도 ${x.pitcher.limit} · ${x.pitcher.runs}실점)</p>
    <h3>감독 AI 판단</h3><ul class="list">${x.advice.map(a => `<li>${esc(a.text)}</li>`).join('')}</ul></div>`;
  let form;
  if (x.mine === 'bat') {
    const ph = [['', '그대로'], ...x.me.bench.map(b => [b.id, `${b.name} (${b.bats === 'L' ? '좌' : b.bats === 'S' ? '양' : '우'}·${b.pos}·타격 가치 ${b.value})`])];
    const pr = [['', '그대로'], ...x.me.bench.map(b => [b.id, `${b.name} (주력 ${b.speed})`])];
    form = `<form id="batOrder"><p>작전: ${sel('play', PLAY, 'swing')} 주루: ${sel('run', [['', '감독 판단'], ['aggressive', '적극 추가 진루'], ['hold', '안전 주루']], '')}</p>
      <p>대타: ${sel('ph', ph, '')}</p>${[0, 1, 2].filter(i => x.bases[i]).map(i => `<p>${i + 1}루 대주자: ${sel(`pr${i + 1}`, pr, '')}</p>`).join('')}
      <div class="row"><button class="btn small primary">지시</button> <button class="btn small" data-auto1>이번 타석은 감독 AI</button></div></form>`;
  } else {
    const rel = [['', '그대로'], ...x.relievers.map(r => [r.id, `${r.name} (${r.throws === 'L' ? '좌' : '우'}${r.role ? '·' + r.role : ''} · 피로 ${r.fatigue})`])];
    const lu = x.me.lineup.filter(l => l.pos !== 'DH');
    const ds = [['', '-'], ...x.me.bench.map(b => [b.id, `${b.name} (${b.positions.join('/')})`])];
    form = `<form id="fieldOrder"><p>투수 교체: ${sel('pitcher', rel, '')} <label><input type="checkbox" name="ibb"> 고의4구</label></p>
      <p>내야: ${sel('infield', [['', '감독 판단'], ['normal', '정상'], ['in', '전진'], ['dp', '병살 대비']], '')} 외야: ${sel('outfield', [['', '감독 판단'], ['normal', '정상'], ['deep', '후진'], ['shallow', '전진']], '')} 시프트: ${sel('shift', [['', '감독 판단'], ['true', '사용'], ['false', '안 함']], '')}</p>
      <p>대수비: ${sel('dpos', [['', '-'], ...lu.map(l => [l.pos, `${l.pos} ${l.name}`])], '')} ← ${sel('did', ds, '')}</p>
      <p>수비 위치 맞바꾸기: ${sel('swapA', [['', '-'], ...lu.map(l => [l.pos, `${l.pos} ${l.name}`])], '')} ↔ ${sel('swapB', [['', '-'], ...lu.map(l => [l.pos, `${l.pos} ${l.name}`])], '')}</p>
      <div class="row"><button class="btn small primary">지시</button> <button class="btn small" data-auto1>이번 타석은 감독 AI</button></div></form>`;
  }
  return `${head}<div class="card"><h3>지시</h3>${form}
    <div class="row"><button class="btn small ghost" data-mode="every">모든 타석에서 멈춤</button> <button class="btn small ghost" data-mode="key">주요 상황만</button> <button class="btn small ghost" data-autoall>남은 경기 감독 AI에게</button>${Object.keys(L.orders).length ? '' : ' <button class="btn small ghost" data-livecancel>지휘 취소</button>'}</div>
    <p class="muted small">교체된 선수는 다시 나올 수 없습니다. 쓸 수 없는 지시(예: 포지션을 못 맡는 대수비, 연투 한도에 걸린 투수)는 무시됩니다.</p></div>
  ${resultBox()}<div class="card"><h3>최근 경기 기록</h3><ul class="list">${x.log.slice().reverse().map(l => `<li>${esc(typeof l === 'string' ? l : l.text || '')}</li>`).join('')}</ul></div>`;
}

// ---------------- 6. 선수단 분위기 ----------------
function clubhouseView(s) {
  const t = userTeam(s);
  const ch = t.clubhouse || {};
  const ps = t.roster.map(id => P(s, id)).filter(p => p && !p.retired);
  const low = ps.filter(p => p.rel != null).sort((a, b) => a.rel - b.rel).slice(0, 12).map(p => { const pl = playOf(s, p); return [playerLink(p), esc(p.personality || '-'), esc(p.squad), Math.round(p.rel), p.morale ?? '-', pl.gs, pl.bench, p.rel < 28 ? '<span class="neg">불만 표출</span>' : p.rel < 40 ? '불만 조짐' : '', `<button class="btn small ghost" data-talk="${esc(p.id)}">면담</button>`]; });
  const news = (s.news || []).filter(n => n.teamId === t.id && /^\[(선수단|구단주|감독)/.test(n.text)).slice(0, 10).map(n => [esc(n.date), esc(n.text)]);
  return `<div class="card"><h2>선수단 분위기</h2><div class="kpis">
    <div class="kpi"><span>팀 사기</span><b>${Math.round(ch.morale ?? 0)}</b><small>성적·연승연패·감독 리더십</small></div>
    <div class="kpi"><span>결속력</span><b>${Math.round(ch.cohesion ?? 0)}</b><small>리더형·까다로운 선수 구성</small></div>
    <div class="kpi"><span>감독 신뢰도</span><b>${Math.round(ch.mgrTrust ?? 0)}</b><small>1군 선수와 감독의 관계 평균</small></div>
    <div class="kpi"><span>코칭스태프 신뢰도</span><b>${Math.round(ch.staffTrust ?? 0)}</b><small>코치 선수 관리 능력</small></div>
    <div class="kpi"><span>경쟁 분위기</span><b>${Math.round(ch.competition ?? 0)}</b><small>주전·백업 기량 차</small></div></div>
    <div class="row"><button class="btn small" data-act="meeting">선수단 미팅(14일에 한 번)</button></div>
    <p class="muted small">관계는 출전 기회·역할 기대·연속 벤치·계약 마지막 해·감독 성향·선수 성격으로 변합니다. 경기력 영향은 선수 사기를 통해서만, 타자 능력치 ±1.2·투수 ±0.8 상당 이하로 제한됩니다.</p></div>
  ${resultBox()}
  <div class="card"><h3>관계가 낮은 선수</h3>${table(['선수', '성격', '군', '관계', '사기', '선발', '연속 벤치', '상태', ''], low)}</div>
  <div class="card"><h3>최근 소식</h3>${news.length ? table(['날짜', '내용'], news) : '<p class="muted">없음</p>'}</div>`;
}

const VIEWS = { mgr: mgrView, staff: staffView, tactics: tacticsView, lineup: lineupView, live: liveView, clubhouse: clubhouseView };

export function render(s, view, params) {
  const sub = VIEWS[params[0]] ? params[0] : 'mgr';
  const route = params.join('/');
  if (ui.route !== route) { ui.route = route; ui.result = null; if (sub !== 'staff') ui.market = null; }
  const t = userTeam(s);
  if (!s.people || !t.club) return '<div class="card error">이 세이브에는 감독·코치 데이터가 없습니다. 저장 후 다시 불러오면 자동으로 변환됩니다.</div>';
  return `<nav class="subnav" aria-label="감독·전술 화면">${tabs(sub)}</nav>${VIEWS[sub](s)}`;
}

function run(fn, ok) {
  act(st => {
    try { const out = fn(st); ui.result = ok ? { ok: true, title: ok(out), lines: [] } : null; }
    catch (e) { ui.result = { ok: false, title: e.message, lines: [] }; }
  });
}
const liveMsg = r => (r.done ? `경기 종료: ${r.box.away.runs} : ${r.box.home.runs}` : null);

export function bind(root, s) {
  const on = (sel2, ev, fn) => root.querySelectorAll(sel2).forEach(el => el.addEventListener(ev, e => { e.preventDefault(); fn(el, e); }));
  const me = s.userTeamId;
  // 감독·코치
  on('[data-market]', 'click', el => { ui.market = el.dataset.market; ui.result = null; act(() => null); });
  on('[data-hire]', 'click', el => { const [role, id] = el.dataset.hire.split('|'); run(st => hirePerson(st, me, role, id), x => `${ROLE_DEFS[role].label} ${x.name} 선임 (${x.startYear}~${x.endYear}, 연봉 ${money(x.salary)})`); });
  on('[data-fire]', 'click', el => { const role = el.dataset.fire; run(st => firePerson(st, me, role), sev => `${ROLE_DEFS[role].label} 해임${sev ? ` — 잔여 연봉 보상 ${money(sev)}` : ''}${role === 'manager' ? ' · 수석코치가 감독 대행' : ''}`); });
  // 전술
  on('[data-preset]', 'click', el => run(st => setTacticPreset(st, me, el.dataset.preset), () => '전술을 적용했습니다. 다음 경기부터 반영됩니다.'));
  on('[data-delcustom]', 'click', el => run(st => deleteCustomTactic(st, me, el.dataset.delcustom), () => '사용자 전술을 삭제했습니다.'));
  const readTac = () => Object.fromEntries([...root.querySelectorAll('.tac')].map(i => [i.name, typeof TACTIC_DEFAULT[i.name] === 'number' ? Number(i.value) : i.value]));
  on('[data-act="saveTac"]', 'click', () => run(st => setTactics(st, me, readTac()), () => '전술을 적용했습니다. 다음 경기부터 반영됩니다.'));
  on('[data-act="saveCustom"]', 'click', () => { const name = root.querySelector('[name="customName"]').value; run(st => { setTactics(st, me, readTac()); return saveCustomTactic(st, me, name); }, x => `사용자 전술 '${x.name}' 저장`); });
  // 라인업·보직
  on('[data-lmode]', 'click', el => run(st => setLineupMode(st, me, el.dataset.lmode), () => '라인업 방식을 바꿨습니다.'));
  on('.lineupForm', 'submit', f => {
    const fd = new FormData(f);
    const lu = Array.from({ length: 9 }, (_, i) => ({ id: fd.get(`id${i}`), pos: fd.get(`pos${i}`) }));
    run(st => setManualLineup(st, me, f.dataset.hand, lu), () => `${f.dataset.hand === 'R' ? '우완' : '좌완'} 상대 라인업을 저장했습니다. 수동 라인업 사용을 켜면 경기에 쓰입니다.`);
  });
  on('[data-autofill]', 'click', el => run(st => setManualLineup(st, me, el.dataset.autofill, autoLineup(st, me, el.dataset.autofill)), () => '감독 AI 라인업으로 채워 저장했습니다.'));
  on('#rolesForm', 'submit', f => {
    const fd = new FormData(f);
    const g = (k, n) => Array.from({ length: n }, (_, i) => fd.get(`${k}${i}`)).filter(Boolean);
    run(st => setPitchingRoles(st, me, { rotation: g('rot', 5), closer: fd.get('closer') || null, setup: g('setup', 3), long: g('long', 2), lefty: g('lefty', 2) }), () => '투수 보직을 저장했습니다. 비운 자리는 감독 AI가 채웁니다.');
  });
  on('[data-act="autoRoles"]', 'click', () => run(st => setPitchingRoles(st, me, null), () => '투수 보직을 감독 AI에게 맡겼습니다.'));
  on('#nextForm', 'submit', f => { const pid = new FormData(f).get('pid'); if (pid) run(st => setNextStarter(st, me, pid), id => `다음 경기 선발: ${s.players[id].name}`); });
  // 경기 작전
  on('[data-live]', 'click', el => run(st => liveMsg(liveStart(st, { mode: el.dataset.live })), m => m || '경기를 시작했습니다.'));
  on('[data-live-run]', 'click', () => run(st => null));
  on('#batOrder', 'submit', f => {
    const fd = new FormData(f);
    const o = { play: fd.get('play') || 'swing', run: fd.get('run') || undefined, ph: fd.get('ph') || undefined, pr: [1, 2, 3].map(b => ({ base: b, id: fd.get(`pr${b}`) })).filter(x => x.id) };
    run(st => liveMsg(liveOrder(st, o)), m => m || '지시했습니다.');
  });
  on('#fieldOrder', 'submit', f => {
    const fd = new FormData(f);
    const align = {}; for (const k of ['infield', 'outfield', 'shift']) if (fd.get(k)) align[k] = fd.get(k);
    const o = { pitcher: fd.get('pitcher') || undefined, ibb: !!fd.get('ibb'), align: Object.keys(align).length ? align : undefined, defsub: fd.get('dpos') && fd.get('did') ? [{ pos: fd.get('dpos'), id: fd.get('did') }] : undefined, swap: fd.get('swapA') && fd.get('swapB') && fd.get('swapA') !== fd.get('swapB') ? [[fd.get('swapA'), fd.get('swapB')]] : undefined };
    run(st => liveMsg(liveOrder(st, o)), m => m || '지시했습니다.');
  });
  on('[data-auto1]', 'click', () => run(st => liveMsg(liveOrder(st, { auto: true })), m => m || '이번 타석은 감독 AI가 판단했습니다.'));
  on('[data-mode]', 'click', el => act(st => { if (st.live) st.live.mode = el.dataset.mode; ui.result = { ok: true, title: el.dataset.mode === 'every' ? '모든 타석에서 멈춥니다.' : '주요 상황에서만 멈춥니다.' }; }));
  on('[data-autoall]', 'click', () => run(st => liveMsg(liveAuto(st, 'none')), m => m));
  on('[data-livecancel]', 'click', () => run(st => liveCancel(st), () => '지휘를 취소했습니다(경기는 하루 진행 때 감독 AI가 치릅니다).'));
  // 분위기
  on('[data-act="meeting"]', 'click', () => run(st => teamMeeting(st, me), g => `선수단 미팅 — 팀 사기 ${g >= 0 ? '+' : ''}${g}`));
  on('[data-talk]', 'click', el => run(st => playerTalk(st, me, el.dataset.talk), g => `면담 — ${s.players[el.dataset.talk].name} 관계 +${g}`));
  if (ui.result?.ok) toast(ui.result.title);
}
export { fiscalYear, roleRating, personOf };
