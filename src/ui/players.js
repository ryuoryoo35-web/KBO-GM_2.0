// 선수단 › 선수 검색(리그 전체) · 선수 비교(2~4명) · 부상·재활 · 뎁스 차트
import { esc, teamChip, playerLink, r, table, money, sortTable, applySort, potEval, empty, ratingCls, toast } from './dom.js';
import { getTeam, userTeam } from '../core/game-state.js';
import { POS_KO, FIELD_POSITIONS, defenseAt, growthStage } from '../engines/player.js';
import { daysLeft } from '../engines/injury.js';
import { contractOf, yearsLeft } from '../engines/contracts.js';
import { avg, obp, slg, ops, era, whip, ipString, fmt3, fmt2 } from '../core/stats.js';
import { filterPlayers, filterForm, bindFilter, playerRows, sortSelect, bindSort, cardList, roleOf } from './roster.js';
import { hand, careerSum, seasonOf, recentLine } from './pstats.js';
import { prefs, setPref } from './prefs.js';
import { refresh } from './store.js';

// ---------------- 선수 검색 ----------------
const sui = { q: '', pos: 'all', age: 'all', sal: 'all', yrs: 'all', ovr: 0, kind: 'all', team: 'all', page: 0, sort: { key: 'ovr', dir: -1 } };
const PAGE = 60;
const SCOLS = [
  { key: 'name', label: '이름', sort: 'text', cls: 'l' }, { key: 'team', label: '구단', sort: 'text' }, { key: 'pos', label: '포지션', sort: 'text' }, { key: 'age', label: '나이', sort: 'num' },
  { key: 'ovr', label: 'OVR', sort: 'num' }, { key: 'pot', label: '잠재력 평가', sort: 'num' }, { key: 'key', label: '주요 능력', opt: true, cls: 'l' }, { key: 'season', label: '시즌 성적', opt: true, cls: 'l' },
  { key: 'salary', label: '연봉', sort: 'num' }, { key: 'years', label: '계약', sort: 'num', opt: true }, { key: 'cond', label: '컨디션·부상', sort: 'num', opt: true }
];
function searchView(s) {
  const pool = Object.values(s.players).filter(p => !p.retired && (p.teamId || s.phase === 'offseason'));
  const base = sui.team === 'all' ? pool : sui.team === 'fa' ? pool.filter(p => !p.teamId) : pool.filter(p => p.teamId === sui.team);
  const list = filterPlayers(s, base, sui);
  const rows = applySort(playerRows(s, null, list), sui.sort);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  sui.page = Math.min(sui.page, pages - 1);
  const shown = rows.slice(sui.page * PAGE, (sui.page + 1) * PAGE);
  const teamSel = `<label class="field"><span>구단</span><select name="team">${[['all', '전체 구단'], ...s.teams.map(t => [t.id, t.name]), ...(s.phase === 'offseason' ? [['fa', '무소속(FA·자유계약)']] : [])].map(([k, l]) => `<option value="${esc(k)}" ${sui.team === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const pager = pages > 1 ? `<div class="actions" role="navigation" aria-label="페이지"><button class="btn small" data-page="${sui.page - 1}" ${sui.page === 0 ? 'disabled' : ''}>이전</button><span class="small">${sui.page + 1} / ${pages} 페이지</span><button class="btn small" data-page="${sui.page + 1}" ${sui.page >= pages - 1 ? 'disabled' : ''}>다음</button></div>` : '';
  return `<section class="card">${filterForm(sui, teamSel + sortSelect(sui.sort))}<p class="muted xs">리그 전체 ${pool.length}명 중 <b>${rows.length}명</b>. 한 페이지에 ${PAGE}명씩 보여 줍니다.</p></section>
    <section class="card">${rows.length ? `<div class="hide-m">${sortTable(SCOLS, shown, sui.sort)}</div>${cardList(shown)}${pager}` : empty('검색 결과가 없습니다.', '<p class="small">이름 철자나 필터를 확인하세요.</p>')}</section>`;
}

// ---------------- 선수 비교 ----------------
const cui = { q: '' };
function compareView(s) {
  const ids = prefs().compare.filter(id => s.players[id]);
  const ps = ids.map(id => s.players[id]);
  const found = cui.q ? Object.values(s.players).filter(p => !p.retired && p.name.includes(cui.q) && !ids.includes(p.id)).slice(0, 12) : [];
  const picker = `<form class="filters" id="cmpSearch" role="search"><label class="field"><span>선수 추가 (이름)</span><input type="search" name="q" value="${esc(cui.q)}" placeholder="이름 입력 후 검색"></label><button class="btn" type="submit">찾기</button></form>
    ${cui.q ? (found.length ? `<ul class="list">${found.map(p => `<li class="row between"><span>${playerLink(p)} ${teamChip(getTeam(s, p.teamId))} ${esc(POS_KO[p.pos])} · ${p.age}세 · OVR ${p.ovr}</span><button class="btn small" data-add="${esc(p.id)}" ${ids.length >= 4 ? 'disabled' : ''}>추가</button></li>`).join('')}</ul>` : '<p class="muted small">검색 결과가 없습니다.</p>') : ''}`;
  if (ps.length < 2) {
    return `<section class="card"><p>비교할 선수를 2~4명 고르세요. 선수 화면의 <b>비교 목록에 추가</b> 버튼이나 아래 검색으로 추가할 수 있습니다.</p>${picker}
      ${ps.length ? `<p>현재 목록: ${ps.map(p => `${playerLink(p)} <button class="link" data-del="${esc(p.id)}" aria-label="${esc(p.name)} 빼기">빼기</button>`).join(', ')}</p>` : ''}</section>`;
  }
  const best = (vals, low = false) => { const nums = vals.map(v => (typeof v === 'number' && Number.isFinite(v) ? v : null)); const ok = nums.filter(v => v != null); if (ok.length < 2) return nums.map(() => false); const b = low ? Math.min(...ok) : Math.max(...ok); return nums.map(v => v === b && ok.filter(x => x === b).length < ok.length); };
  const row = (label, f, { fmt = v => v, low = false, raw = false } = {}) => {
    const vals = ps.map(f);
    const hi = raw ? ps.map(() => false) : best(vals, low);
    return `<tr><th scope="row" class="l">${label}</th>${vals.map((v, i) => `<td class="cmp-col">${hi[i] ? `<b class="pos">${fmt(v)}</b>` : fmt(v)}</td>`).join('')}</tr>`;
  };
  const sec = title => `<tr><th colspan="${ps.length + 1}" class="l" style="background:var(--surface3)">${title}</th></tr>`;
  const anyHit = ps.some(p => !p.isPitcher), anyPit = ps.some(p => p.isPitcher);
  const rt = (p, f) => (f(p) ?? null);
  const sn = p => seasonOf(s, p);
  const cs = p => careerSum(p, s);
  const body = [
    sec('기본'),
    row('구단', p => (p.teamId ? teamChip(getTeam(s, p.teamId)) : '무소속'), { raw: true }),
    row('포지션', p => esc(POS_KO[p.pos]), { raw: true }), row('투타', p => hand(p), { raw: true }),
    row('나이', p => p.age, { low: true }), row('성장 단계', p => esc(growthStage(p.age)), { raw: true }),
    row('OVR', p => p.ovr, { fmt: v => `<span class="${ratingCls(v)}">${v}</span>` }),
    row('잠재력 평가(추정)', p => potEval(s, p)?.est ?? null, { fmt: v => (v == null ? '-' : `${v}`) }),
    row('연봉', p => p.salary, { fmt: v => money(v), low: true }),
    row('잔여 계약', p => { const c = contractOf(s, p); return c?.status === 'active' ? yearsLeft(s, c) : 0; }, { fmt: v => `${v}년`, raw: true }),
    ...(anyHit ? [sec('타자 능력'), ...[['컨택', 'contact'], ['파워', 'power'], ['갭 파워', 'gap'], ['선구안', 'eye'], ['삼진 억제', 'avoidK'], ['주력', 'speed'], ['도루', 'steal']].map(([l, k]) => row(l, p => (p.isPitcher ? null : p.bat[k]), { fmt: v => (v == null ? '-' : r(v)) })),
      ...[['수비 범위', 'range'], ['포구', 'glove'], ['송구', 'arm']].map(([l, k]) => row(l, p => (p.isPitcher ? null : p.field[k]), { fmt: v => (v == null ? '-' : r(v)) }))] : []),
    ...(anyPit ? [sec('투수 능력'), row('구속(km/h)', p => (p.isPitcher ? p.pitch.velocity : null), { fmt: v => (v == null ? '-' : v) }),
      ...[['구위', 'stuff'], ['무브먼트', 'movement'], ['제구', 'control'], ['체력', 'stamina'], ['위기관리', 'clutch']].map(([l, k]) => row(l, p => (p.isPitcher ? p.pitch[k] : null), { fmt: v => (v == null ? '-' : r(v)) })),
      row('구종', p => (p.isPitcher ? p.pitch.pitches.map(x => esc(x.name)).join(', ') : '-'), { raw: true })] : []),
    sec('포지션 적합도'),
    ...(anyHit ? FIELD_POSITIONS.map(pos => row(POS_KO[pos], p => (p.isPitcher || !p.field.positions[pos] ? null : Math.round(defenseAt(p, pos))), { fmt: v => (v == null ? '-' : r(v)) })) : []),
    ...(anyPit ? [['선발', 'aptSP'], ['중계', 'aptRP'], ['마무리', 'aptCL']].map(([l, k]) => row(`${l} 적성`, p => (p.isPitcher ? p.pitch[k] : null), { fmt: v => (v == null ? '-' : r(v)) })) : []),
    sec(`${s.year} 시즌 성적`),
    ...(anyHit ? [row('타율', p => (sn(p)?.bat?.ab ? avg(sn(p).bat) : null), { fmt: v => (v == null ? '-' : fmt3(v)) }), row('OPS', p => (sn(p)?.bat?.pa ? ops(sn(p).bat) : null), { fmt: v => (v == null ? '-' : fmt3(v)) }), row('홈런', p => sn(p)?.bat?.hr ?? null, { fmt: v => v ?? '-' }), row('타점', p => sn(p)?.bat?.rbi ?? null, { fmt: v => v ?? '-' })] : []),
    ...(anyPit ? [row('평균자책', p => (sn(p)?.pit?.outs ? era(sn(p).pit) : null), { fmt: v => (v == null ? '-' : fmt2(v)), low: true }), row('이닝', p => sn(p)?.pit?.outs ?? null, { fmt: v => (v == null ? '-' : ipString(v)) }), row('승', p => sn(p)?.pit?.w ?? null, { fmt: v => v ?? '-' }), row('탈삼진', p => sn(p)?.pit?.so ?? null, { fmt: v => v ?? '-' })] : []),
    row('최근 10경기', p => recentLine(s, p).text, { raw: true }),
    sec('통산 성적 (1군, 게임 시작 이후)'),
    ...(anyHit ? [row('경기', p => (p.isPitcher ? null : cs(p).bat.g), { fmt: v => v ?? '-' }), row('타율', p => (!p.isPitcher && cs(p).bat.ab ? avg(cs(p).bat) : null), { fmt: v => (v == null ? '-' : fmt3(v)) }), row('OPS', p => (!p.isPitcher && cs(p).bat.pa ? ops(cs(p).bat) : null), { fmt: v => (v == null ? '-' : fmt3(v)) }), row('홈런', p => (p.isPitcher ? null : cs(p).bat.hr), { fmt: v => v ?? '-' }), row('안타', p => (p.isPitcher ? null : cs(p).bat.h), { fmt: v => v ?? '-' })] : []),
    ...(anyPit ? [row('이닝', p => (p.isPitcher ? cs(p).pit.outs : null), { fmt: v => (v == null ? '-' : ipString(v)) }), row('평균자책', p => (p.isPitcher && cs(p).pit.outs ? era(cs(p).pit) : null), { fmt: v => (v == null ? '-' : fmt2(v)), low: true }), row('승', p => (p.isPitcher ? cs(p).pit.w : null), { fmt: v => v ?? '-' }), row('세이브', p => (p.isPitcher ? cs(p).pit.sv : null), { fmt: v => v ?? '-' })] : [])
  ].join('');
  return `<section class="card"><div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col" class="l">항목</th>${ps.map(p => `<th scope="col">${playerLink(p)}<br><button class="link xs" data-del="${esc(p.id)}" aria-label="${esc(p.name)} 비교에서 빼기">빼기</button></th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>
    <p class="muted xs">초록 굵은 값이 비교 대상 중 가장 좋은 값입니다(나이·연봉·평균자책은 낮을수록). 잠재력은 스카우트 추정치입니다.</p></section>
    <section class="card">${picker}</section>`;
}

// ---------------- 부상·재활 ----------------
function injuriesView(s) {
  const t = userTeam(s);
  const all = [...t.roster, ...(t.devRoster || [])].map(id => s.players[id]).filter(Boolean);
  const inj = all.filter(p => p.injury).sort((a, b) => daysLeft(b.injury) - daysLeft(a.injury));
  const recentRet = all.filter(p => !p.injury && p.reinjury && (s.dayNo ?? 0) <= p.reinjury.until);
  const season = all.flatMap(p => (p.injuryHistory || []).filter(h => h.year === s.year).map(h => ({ p, h })));
  const league = s.teams.map(x => [teamChip(x), x.roster.filter(id => s.players[id]?.injury).length]);
  return `<section class="card"><h2>부상 선수 (${inj.length})</h2>${inj.length ? table(['선수', '포지션', '부상', '부위', '단계', '남은 기간', '1·2군'], inj.map(p => [playerLink(p), esc(roleOf(t, p)), esc(p.injury.name), esc(p.injury.part || '-'), esc(p.injury.phase || '치료'), `<b>${daysLeft(p.injury)}일</b>`, esc(p.squad || '-')])) : empty('부상 선수가 없습니다.')}
    <p class="muted small">재활 단계 선수는 2군 경기에 나서며 회복합니다. 복귀 직후에는 같은 부위 재발 위험이 있습니다. 1군 등록·말소는 <a href="#/dev/farm">등록·말소</a>에서 합니다.</p></section>
    <div class="grid2"><section class="card"><h3>복귀 직후 관리 대상 (${recentRet.length})</h3>${recentRet.length ? table(['선수', '부위', '재발 위험 기간'], recentRet.map(p => [playerLink(p), esc(p.reinjury.part), `${Math.max(0, p.reinjury.until - (s.dayNo ?? 0))}일 남음`])) : empty('없습니다.')}</section>
    <section class="card"><h3>리그 구단별 부상자</h3>${table(['구단', '부상자'], league)}</section></div>
    <section class="card"><h3>${s.year} 시즌 우리 구단 부상 기록 (${season.length})</h3>${season.length ? table(['선수', '부상', '부위', '결장 예상'], season.map(x => [playerLink(x.p), esc(x.h.name), esc(x.h.part || '-'), `${x.h.days}일`])) : empty('올 시즌 부상 기록이 없습니다.')}</section>`;
}

// ---------------- 뎁스 차트 ----------------
function depthView(s, params) {
  const t = getTeam(s, params[0]) || userTeam(s);
  const ps = [...t.roster].map(id => s.players[id]).filter(Boolean);
  const hitters = ps.filter(p => !p.isPitcher);
  const tag = p => `${p.squad !== '1군' ? ' <small class="tag">2군</small>' : ''}${p.injury ? ' <small class="tag neg">부상</small>' : ''}`;
  const posCard = pos => {
    const list = hitters.filter(p => p.field.positions[pos]).map(p => ({ p, d: Math.round(defenseAt(p, pos)) })).sort((a, b) => (b.p.ovr + b.d) - (a.p.ovr + a.d)).slice(0, 5);
    return `<div class="rblock"><h4>${esc(POS_KO[pos])}</h4>${list.length ? `<ol style="margin:0;padding-left:18px">${list.map(x => `<li>${playerLink(x.p)}${tag(x.p)} <small class="muted">OVR ${x.p.ovr} · 수비 ${x.d}</small></li>`).join('')}</ol>` : '<p class="muted small">해당 포지션 선수 없음</p>'}</div>`;
  };
  const dh = hitters.slice().sort((a, b) => (b.bat.contact + b.bat.power + b.bat.eye) - (a.bat.contact + a.bat.power + a.bat.eye)).slice(0, 5);
  const d = t.depth || {};
  const P = id => s.players[id];
  const plist = ids => (ids || []).map(P).filter(Boolean).map(p => `<li>${playerLink(p)}${tag(p)} <small class="muted">OVR ${p.ovr} · 피로 ${Math.round(p.fatigue || 0)}</small></li>`).join('') || '<li class="muted">없음</li>';
  return `<section class="card"><div class="row between wrap"><p class="muted small">포지션별 상위 5명(능력 + 해당 포지션 수비력 순). 투수진은 감독 AI 또는 직접 지정한 실제 보직입니다.</p>
    <label class="field"><span>구단</span><select id="depthTeam">${s.teams.map(x => `<option value="${esc(x.id)}" ${x.id === t.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label></div></section>
    <section class="card"><h3>야수</h3><div class="rgrid">${FIELD_POSITIONS.map(posCard).join('')}<div class="rblock"><h4>지명타자(타격 순)</h4><ol style="margin:0;padding-left:18px">${dh.map(p => `<li>${playerLink(p)}${tag(p)} <small class="muted">OVR ${p.ovr}</small></li>`).join('')}</ol></div></div></section>
    <section class="card"><h3>투수진</h3><div class="rgrid">
      <div class="rblock"><h4>선발 로테이션</h4><ol style="margin:0;padding-left:18px">${plist(d.rotation)}</ol></div>
      <div class="rblock"><h4>마무리 · 셋업</h4><ul class="list">${plist([d.closer, ...(d.setup || [])].filter(Boolean))}</ul></div>
      <div class="rblock"><h4>불펜</h4><ul class="list">${plist((d.bullpen || []).filter(id => id !== d.closer && !(d.setup || []).includes(id)))}</ul></div>
      <div class="rblock"><h4>롱릴리프 · 좌완</h4><ul class="list">${plist([...(d.long || []), ...(d.lefty || [])].filter((v, i, a) => a.indexOf(v) === i))}</ul></div>
    </div>${t.id === s.userTeamId ? '<p class="actions"><a class="btn" href="#/manager/lineup">라인업·보직 설정</a></p>' : ''}</section>`;
}

export function render(s, view, params) {
  if (view === 'compare') return compareView(s);
  if (view === 'injuries') return injuriesView(s);
  if (view === 'depth') return depthView(s, params);
  return searchView(s);
}

export function bind(root, s, view) {
  if (view === 'search') {
    bindFilter(root, sui, () => { sui.page = 0; refresh(); });
    bindSort(root, sui.sort, refresh);
    root.querySelectorAll('[data-page]').forEach(b => b.addEventListener('click', () => { sui.page = Number(b.dataset.page); refresh(); window.scrollTo(0, 0); }));
  }
  if (view === 'compare') {
    root.querySelector('#cmpSearch')?.addEventListener('submit', e => { e.preventDefault(); cui.q = String(new FormData(e.target).get('q') || '').trim(); refresh(); });
    root.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => { const l = prefs().compare.filter(id => s.players[id]); if (l.length >= 4) { toast('비교는 최대 4명까지입니다.'); return; } setPref('compare', [...l, b.dataset.add]); refresh(); }));
    root.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => { setPref('compare', prefs().compare.filter(id => id !== b.dataset.del)); refresh(); }));
  }
  if (view === 'depth') root.querySelector('#depthTeam')?.addEventListener('change', e => { location.hash = `#/depth/${e.target.value}`; });
}
