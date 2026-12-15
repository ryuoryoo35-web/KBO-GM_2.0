// 선수단(1군·2군·부상·전체: 검색·필터·정렬, PC 표 / 모바일 카드)과 선수 상세(10개 탭, 연도별 성적·성장 그래프)
import { careerBlock } from './amateur-career.js';
import { educationLabel } from '../engines/amateur.js';
import { esc, teamChip, playerLink, bar, r, table, money, sortTable, applySort, potCell, potEval, potSortValue, empty, ratingCls, toast } from './dom.js';
import { userTeam, getTeam } from '../core/game-state.js';
import { POS_KO, defenseAt, FIELD_POSITIONS, PITCH_KO, BAT_DIRECTIONS, growthStage } from '../engines/player.js';
import { daysLeft } from '../engines/injury.js';
import { pitchLimit } from '../engines/match.js';
import { avg, obp, slg, ops, era, whip, ipString, fmt3, fmt2 } from '../core/stats.js';
import { DEV_TYPES } from '../data/amateur.js';
import { contractOf, yearsLeft, salaryIn, contractYear, faEligible, faExpectedYear, faRequiredSeasons, CONTRACT_TYPES, CONTRACT_STATUS } from '../engines/contracts.js';
import { hand, batScore, pitScore, defScore, seasonLine, recentForm, recentLine, careerSum } from './pstats.js';
import { lineChart } from './charts.js';
import { prefs, setPref } from './prefs.js';
import { refresh } from './store.js';
import { TRAINING, INTENSITY } from '../engines/training.js';

const st = (s, id) => s.seasonStats[id];
const injTxt = inj => `${esc(inj.name)} · ${esc(inj.phase || '치료')} · ${daysLeft(inj)}일`;

export function roleOf(t, p) {
  if (!p.isPitcher) return POS_KO[p.pos];
  const d = t?.depth || {};
  if (d.closer === p.id) return '마무리';
  if ((d.setup || []).includes(p.id)) return '셋업';
  const i = (d.rotation || []).indexOf(p.id);
  if (i >= 0) return `선발${i + 1}`;
  return p.pos === 'SP' ? '선발(대기)' : '구원';
}

// ---------------- 선수단 목록 ----------------
const ui = { q: '', pos: 'all', age: 'all', sal: 'all', yrs: 'all', ovr: 0, kind: 'all', sort: { key: 'ovr', dir: -1 } };
const POS_FILTER = { all: '전체', P: '투수 전체', SP: '선발투수', RP: '구원투수', C: '포수', IF: '내야수', OF: '외야수', DH: '지명타자' };
const AGE_FILTER = { all: '전체', u23: '23세 이하', a24: '24~29세', a30: '30~34세', a35: '35세 이상' };
const SAL_FILTER = { all: '전체', lt1: '1억 미만', b1: '1억~5억', b5: '5억~10억', ge10: '10억 이상' };
const YRS_FILTER = { all: '전체', y1: '올해 만료(잔여 1년)', y2: '잔여 2~3년', y4: '잔여 4년 이상', none: '계약 없음' };
const KIND_FILTER = { all: '전체', dom: '국내', foreign: '외국인', dev: '육성 선수' };
const posMatch = (p, f) => f === 'all' || (f === 'P' ? p.isPitcher : f === 'SP' ? p.pos === 'SP' : f === 'RP' ? ['RP', 'CL'].includes(p.pos) : f === 'C' ? p.pos === 'C' : f === 'IF' ? ['1B', '2B', '3B', 'SS'].includes(p.pos) : f === 'OF' ? ['LF', 'CF', 'RF'].includes(p.pos) : p.pos === 'DH');
const ageMatch = (p, f) => f === 'all' || (f === 'u23' ? p.age <= 23 : f === 'a24' ? p.age >= 24 && p.age <= 29 : f === 'a30' ? p.age >= 30 && p.age <= 34 : p.age >= 35);
const salMatch = (p, f) => f === 'all' || (f === 'lt1' ? p.salary < 10000 : f === 'b1' ? p.salary >= 10000 && p.salary < 50000 : f === 'b5' ? p.salary >= 50000 && p.salary < 100000 : p.salary >= 100000);

/** 목록 필터(선수단·선수 검색 공용) */
export function filterPlayers(s, list, f) {
  return list.filter(p => posMatch(p, f.pos) && ageMatch(p, f.age) && salMatch(p, f.sal) && p.ovr >= (f.ovr || 0)
    && (f.kind === 'all' || (f.kind === 'foreign' ? p.foreign : f.kind === 'dev' ? p.devPlayer : !p.foreign))
    && (f.yrs === 'all' || (() => { const c = contractOf(s, p); const left = c?.status === 'active' ? yearsLeft(s, c) : 0; return f.yrs === 'none' ? !left : f.yrs === 'y1' ? left === 1 : f.yrs === 'y2' ? left >= 2 && left <= 3 : left >= 4; })())
    && (!f.q || p.name.includes(f.q)));
}
export function filterForm(f, extra = '') {
  const sel = (name, label, map) => `<label class="field"><span>${label}</span><select name="${name}">${Object.entries(map).map(([k, l]) => `<option value="${k}" ${String(f[name]) === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
  return `<form class="filters" id="pfilter" role="search" aria-label="선수 필터">
    <label class="field"><span>이름 검색</span><input type="search" name="q" value="${esc(f.q)}" placeholder="이름"></label>
    ${sel('pos', '포지션', POS_FILTER)}${sel('age', '나이', AGE_FILTER)}${sel('sal', '연봉', SAL_FILTER)}${sel('yrs', '계약 기간', YRS_FILTER)}${sel('kind', '선수 유형', KIND_FILTER)}
    <label class="field"><span>OVR 최소</span><select name="ovr">${[0, 40, 50, 55, 60, 65, 70, 75].map(v => `<option value="${v}" ${Number(f.ovr) === v ? 'selected' : ''}>${v ? `${v} 이상` : '전체'}</option>`).join('')}</select></label>
    ${extra}<button class="btn ghost" type="button" id="pfReset">필터 초기화</button></form>`;
}
export function bindFilter(root, f, onChange) {
  const form = root.querySelector('#pfilter');
  if (!form) return;
  const read = () => { const d = Object.fromEntries(new FormData(form)); Object.assign(f, d, { ovr: Number(d.ovr || 0) }); onChange(); };
  form.addEventListener('change', read);
  form.addEventListener('submit', e => { e.preventDefault(); read(); });
  let tm = null;
  form.querySelector('input[type="search"]')?.addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(read, 250); });
  root.querySelector('#pfReset')?.addEventListener('click', () => { Object.assign(f, { q: '', pos: 'all', age: 'all', sal: 'all', yrs: 'all', ovr: 0, kind: 'all' }); onChange(); });
}

/** 선수 행(선수단·검색 공용) */
export function playerRows(s, t, list) {
  const year = contractYear(s);
  return list.map(p => {
    const c = contractOf(s, p);
    const active = c?.status === 'active';
    const left = active ? yearsLeft(s, c) : 0;
    const rec = recentLine(s, p);
    const key = p.isPitcher
      ? `<span class="small">${p.pitch.velocity}km · 구위 ${r(p.pitch.stuff)} 제구 ${r(p.pitch.control)} 체력 ${r(p.pitch.stamina)}</span>`
      : `<span class="small">컨택 ${r(p.bat.contact)} 파워 ${r(p.bat.power)} 선구 ${r(p.bat.eye)} 주력 ${r(p.bat.speed)} 수비 ${r(defScore(p))}</span>`;
    const tm = getTeam(s, p.teamId);
    return {
      p,
      me: p.teamId === s.userTeamId && t?.id !== s.userTeamId,
      cells: {
        name: `${playerLink(p)}${p.foreign ? ' <small class="tag">외</small>' : ''}${p.devPlayer ? ' <small class="tag">육성</small>' : ''}${p.injury ? ' <small class="tag neg" title="부상">부상</small>' : ''}`,
        team: tm ? teamChip(tm) : '<span class="muted">무소속</span>',
        pos: esc(roleOf(tm, p)), age: p.age, hand: hand(p), ovr: `<b class="${ratingCls(p.ovr)}">${p.ovr}</b>`, pot: potCell(s, p), key,
        season: `<span class="small">${esc(seasonLine(s, p))}</span>`, recent: `<span class="small">${esc(rec.text)}</span>`,
        salary: money(active ? (salaryIn(c, year) || p.salary) : p.salary), years: active ? `${left}년 <small class="muted">~${c.endYear}</small>` : '<span class="muted">-</span>',
        cond: p.injury ? `<span class="neg">${injTxt(p.injury)}</span>` : `<span class="${(p.condition ?? 100) < 80 ? 'warn' : ''}">${Math.round(p.condition ?? 100)}</span> <small class="muted">피로 ${Math.round(p.fatigue || 0)}</small>`
      },
      sort: { name: p.name, team: tm?.short || '', pos: p.pos, age: p.age, ovr: p.ovr, pot: potSortValue(s, p), bat: batScore(p), pit: pitScore(p), def: defScore(p), recent: rec.value, salary: p.salary, years: left, cond: p.injury ? -1 : (p.condition ?? 100) }
    };
  });
}
const COLS = [
  { key: 'name', label: '이름', sort: 'text', cls: 'l' }, { key: 'pos', label: '포지션', sort: 'text' }, { key: 'age', label: '나이', sort: 'num' }, { key: 'hand', label: '투타', opt: true },
  { key: 'ovr', label: 'OVR', sort: 'num' }, { key: 'pot', label: '잠재력 평가', sort: 'num' }, { key: 'key', label: '주요 능력', opt: true, cls: 'l' },
  { key: 'season', label: '시즌 성적', opt: true, cls: 'l' }, { key: 'recent', label: '최근 10경기', sort: 'num', opt: true }, { key: 'salary', label: '연봉', sort: 'num' }, { key: 'years', label: '계약', sort: 'num', opt: true }, { key: 'cond', label: '컨디션·부상', sort: 'num', opt: true }
];
const SORT_KEYS = { ovr: 'OVR', bat: '타격 능력', pit: '투수 능력', def: '수비 능력', pot: '잠재력 평가', recent: '최근 성적', salary: '연봉', age: '나이' };
export function sortSelect(sort) {
  return `<label class="field"><span>정렬</span><select name="sortKey" id="sortKey">${Object.entries(SORT_KEYS).map(([k, l]) => `<option value="${k}" ${sort.key === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="field"><span>순서</span><select id="sortDir"><option value="-1" ${sort.dir < 0 ? 'selected' : ''}>높은 순</option><option value="1" ${sort.dir > 0 ? 'selected' : ''}>낮은 순</option></select></label>`;
}
export function bindSort(root, sort, onChange) {
  root.querySelector('#sortKey')?.addEventListener('change', e => { e.stopPropagation(); sort.key = e.target.value; onChange(); });
  root.querySelector('#sortDir')?.addEventListener('change', e => { e.stopPropagation(); sort.dir = Number(e.target.value); onChange(); });
  root.querySelectorAll('[data-sort]').forEach(b => b.addEventListener('click', () => { const k = b.dataset.sort; if (sort.key === k) sort.dir *= -1; else { sort.key = k; sort.dir = ['name', 'team', 'pos'].includes(k) ? 1 : -1; } onChange(); }));
}
export function cardList(rows) {
  return `<div class="pcards show-m">${rows.map(x => `<div class="pcard"><div><div class="pc-name">${x.cells.name}</div><div class="pc-meta">${x.cells.team ? `${x.cells.team} · ` : ''}${x.cells.pos} · ${x.cells.age}세 · ${x.cells.hand}</div></div>
    <div class="pc-ovr"><span class="${ratingCls(x.p.ovr)}">${x.p.ovr}</span><div class="xs muted">${x.cells.pot}</div></div>
    <div class="pc-line">${x.cells.season}</div><div class="pc-line">${x.cells.salary} · ${x.cells.years} · ${x.cells.cond}</div></div>`).join('')}</div>`;
}

function rosterView(s, params) {
  const teamId = params[0] && getTeam(s, params[0]) ? params[0] : s.userTeamId;
  const t = getTeam(s, teamId);
  const tab = ['1군', '2군', '부상', '전체'].includes(params[1]) ? params[1] : '1군';
  const all = [...t.roster, ...(t.devRoster || [])].map(id => s.players[id]).filter(Boolean);
  const counts = { '1군': all.filter(p => p.squad === '1군' && !p.injury).length, '2군': all.filter(p => p.squad !== '1군' && !p.injury).length, '부상': all.filter(p => p.injury).length, '전체': all.length };
  const base = tab === '전체' ? all : tab === '부상' ? all.filter(p => p.injury) : tab === '1군' ? all.filter(p => p.squad === '1군' && !p.injury) : all.filter(p => p.squad !== '1군' && !p.injury);
  const list = filterPlayers(s, base, ui);
  const rows = applySort(playerRows(s, t, list), ui.sort);
  const pit = rows.filter(x => x.p.isPitcher), hit = rows.filter(x => !x.p.isPitcher);
  const section = (title, arr) => arr.length ? `<h3>${title} <small class="muted">${arr.length}명</small></h3><div class="hide-m">${sortTable(COLS, arr, ui.sort, 'roster-tbl')}</div>${cardList(arr)}` : '';
  return `<section class="card">
    <div class="row between wrap"><div class="row wrap">${teamChip(t, false)} <span class="muted small">소속 ${t.roster.length}명${(t.devRoster || []).length ? ` · 육성 ${t.devRoster.length}명` : ''}</span></div>
      <label class="field"><span>구단</span><select id="teamSel">${s.teams.map(x => `<option value="${esc(x.id)}" ${x.id === t.id ? 'selected' : ''}>${esc(x.name)}${x.id === s.userTeamId ? ' (우리 구단)' : ''}</option>`).join('')}</select></label></div>
    <div class="tabs" role="tablist">${['1군', '2군', '부상', '전체'].map(k => `<a role="tab" aria-selected="${k === tab}" href="#/roster/${esc(t.id)}/${encodeURIComponent(k)}" class="${k === tab ? 'on' : ''}">${k} <small>${counts[k]}</small></a>`).join('')}</div>
    <div style="margin-top:10px">${filterForm(ui, sortSelect(ui.sort))}</div>
    <p class="muted xs">잠재력은 우리 구단 스카우트의 추정 등급(S·A·B·C·D)과 범위입니다. 우리 선수는 더 정확하고 다른 구단 선수는 오차가 큽니다. 머리글을 눌러도 정렬됩니다.</p>
  </section>
  ${rows.length ? `<section class="card">${section('투수', pit)}${section('야수', hit)}</section>` : `<section class="card">${empty('조건에 맞는 선수가 없습니다.', '<p class="small">필터를 바꾸거나 초기화하세요.</p>')}</section>`}
  ${t.id === s.userTeamId ? '<p class="muted xs">1군 등록·말소는 <a href="#/dev/farm">등록·말소</a>, 타순·보직은 <a href="#/manager/lineup">라인업 설정</a>에서 합니다.</p>' : ''}`;
}

// ---------------- 선수 상세 ----------------
const PTABS = [['info', '기본 정보'], ['ratings', '능력치'], ['season', '시즌 성적'], ['career', '통산 성적'], ['contract', '계약'], ['growth', '성장·훈련'], ['injury', '부상 이력'], ['amateur', '아마추어 경력'], ['teams', '소속 이력'], ['awards', '수상·기록']];

function careerRows(s, p) {
  const rows = (p.career || []).map(c => ({ ...c, cur: false }));
  const cur = st(s, p.id);
  if (cur && !rows.some(c => c.year === s.year)) rows.push({ year: s.year, teamId: cur.teamId, bat: cur.bat, pit: cur.pit, cur: true });
  return rows;
}
function careerTable(s, p, rows) {
  if (!rows.length) return empty('1군 기록이 없습니다.');
  const tot = careerSum(p, s);
  if (p.isPitcher) {
    const line = c => [c.pit.g, c.pit.gs, c.pit.w, c.pit.l, c.pit.sv, c.pit.hld, ipString(c.pit.outs), c.pit.h, c.pit.hr, c.pit.bb, c.pit.so, fmt2(era(c.pit)), fmt2(whip(c.pit))];
    return table(['연도', '팀', '경기', '선발', '승', '패', '세', '홀', '이닝', '피안타', '피홈런', '볼넷', '삼진', 'ERA', 'WHIP'],
      [...rows.map(c => [c.year + (c.cur ? '*' : ''), teamChip(getTeam(s, c.teamId)), ...line(c)]), ['<b>통산</b>', '', ...line({ pit: tot.pit }).map(v => `<b>${v}</b>`)]], 'num-tbl');
  }
  const line = c => [c.bat.g, c.bat.pa, c.bat.ab, c.bat.h, c.bat.d2, c.bat.d3, c.bat.hr, c.bat.rbi, c.bat.r, c.bat.sb, c.bat.bb, c.bat.so, fmt3(avg(c.bat)), fmt3(obp(c.bat)), fmt3(slg(c.bat)), fmt3(ops(c.bat))];
  return table(['연도', '팀', '경기', '타석', '타수', '안타', '2루타', '3루타', '홈런', '타점', '득점', '도루', '볼넷', '삼진', '타율', '출루율', '장타율', 'OPS'],
    [...rows.map(c => [c.year + (c.cur ? '*' : ''), teamChip(getTeam(s, c.teamId)), ...line(c)]), ['<b>통산</b>', '', ...line({ bat: tot.bat }).map(v => `<b>${v}</b>`)]], 'num-tbl');
}
function careerChart(s, p, rows) {
  if (rows.length < 1) return '';
  const years = [...new Set(rows.map(c => c.year))];
  const sum = (y, side) => rows.filter(c => c.year === y).reduce((a, c) => { for (const k of Object.keys(c[side] || {})) a[k] = (a[k] || 0) + c[side][k]; return a; }, {});
  if (p.isPitcher) {
    const e = years.map(y => { const x = sum(y, 'pit'); return x.outs ? Math.round(era(x) * 100) / 100 : null; });
    const ip = years.map(y => Math.round((sum(y, 'pit').outs || 0) / 3));
    return `<div class="grid2"><div><h4>연도별 평균자책</h4>${lineChart([{ name: 'ERA', values: e }], { labels: years, fmt: v => v.toFixed(2), invert: true, title: '연도별 평균자책' })}</div>
      <div><h4>연도별 이닝</h4>${lineChart([{ name: '이닝', values: ip }], { labels: years, fmt: v => String(Math.round(v)), title: '연도별 이닝' })}</div></div>`;
  }
  const o = years.map(y => { const x = sum(y, 'bat'); return x.pa ? Math.round(ops(x) * 1000) / 1000 : null; });
  const hr = years.map(y => sum(y, 'bat').hr || 0);
  return `<div class="grid2"><div><h4>연도별 OPS</h4>${lineChart([{ name: 'OPS', values: o }], { labels: years, fmt: v => v.toFixed(3), title: '연도별 OPS' })}</div>
    <div><h4>연도별 홈런</h4>${lineChart([{ name: '홈런', values: hr }], { labels: years, fmt: v => String(Math.round(v)), title: '연도별 홈런' })}</div></div>`;
}

function ratingsTab(s, p) {
  const block = (title, items) => `<div class="rblock"><h4>${title}</h4>${items.map(([k, v]) => `<div class="rrow"><span>${k}</span>${bar(v)}</div>`).join('')}</div>`;
  const blocks = [];
  if (p.isPitcher) {
    const t2 = p.pitch;
    blocks.push(`<div class="rblock"><h4>구속</h4><p style="margin:4px 0"><b style="font-size:1.4rem">${t2.velocity}</b> km/h <span class="muted small">직구 평균</span></p><p class="small muted">${t2.gbTend > 8 ? '땅볼형' : t2.gbTend < -8 ? '뜬공형' : '균형형'} · 한계 투구수 약 ${pitchLimit(p, p.pos === 'SP')}구</p></div>`);
    blocks.push(block('구위·제구', [['구위', t2.stuff], ['무브먼트', t2.movement], ['제구', t2.control], ['위기관리', t2.clutch]]));
    blocks.push(block('체력·운용', [['체력', t2.stamina], ['선발 적성', t2.aptSP], ['중계 적성', t2.aptRP], ['마무리 적성', t2.aptCL]]));
    blocks.push(block('상대·주자', [['좌타자 상대', t2.vsL], ['우타자 상대', t2.vsR], ['견제', t2.pickoff], ['주자 묶기', t2.hold]]));
  } else {
    blocks.push(block('타격', [['컨택', p.bat.contact], ['파워', p.bat.power], ['갭 파워', p.bat.gap], ['선구안', p.bat.eye], ['삼진 억제', p.bat.avoidK], ['좌투수 상대', p.bat.vsL], ['우투수 상대', p.bat.vsR]]));
    blocks.push(block('수비', [['수비 범위', p.field.range], ['포구', p.field.glove], ['송구', p.field.arm], ...(['SS', '2B'].includes(p.pos) || p.field.positions.SS || p.field.positions['2B'] ? [['병살 처리', p.field.dpTurn]] : []), ...(p.pos === 'C' ? [['프레이밍', p.field.framing]] : [])]));
    blocks.push(block('주루', [['주력', p.bat.speed], ['도루', p.bat.steal], ['주루 센스', p.bat.baserun]]));
    blocks.push(block('포지션별 수비력', FIELD_POSITIONS.filter(x => p.field.positions[x]).map(x => [POS_KO[x], defenseAt(p, x)])));
  }
  const pitches = p.isPitcher ? `<section class="card"><h3>구종</h3>${table(['구종', '구속(km/h)', '위력', '제구', '구사율'], p.pitch.pitches.map(x => [esc(x.name || PITCH_KO[x.type]), x.velo, r(x.power), r(x.control), `${Math.round(x.usage)}%`]), 'num-tbl')}</section>` : '';
  const subPos = (p.field.subPositions || []).filter(x => POS_KO[x]).map(x => POS_KO[x]).join(', ');
  return `<section class="card"><div class="rgrid">${blocks.join('')}</div>
    ${p.isPitcher ? '' : `<p class="muted small">타격 유형: ${esc(p.bat.style || '-')} · 타구 방향: ${esc(BAT_DIRECTIONS[p.bat.direction] || '-')}${subPos ? ` · 보조 포지션: ${esc(subPos)}` : ''}</p>`}
    <p class="muted xs">능력치 색: <span class="r-elite">80+</span> · <span class="r-hi">70+</span> · <span class="r-mid">55+</span> · <span class="r-lo">40+</span> · <span class="r-xlo">40 미만</span></p></section>${pitches}`;
}

function seasonTab(s, p) {
  const cur = st(s, p.id);
  const f = recentForm(s, p, 10);
  const lines = cur ? (p.isPitcher
    ? `<div class="stats">${[['경기', cur.pit.g], ['선발', cur.pit.gs], ['승-패', `${cur.pit.w}-${cur.pit.l}`], ['세이브', cur.pit.sv], ['홀드', cur.pit.hld], ['이닝', ipString(cur.pit.outs)], ['ERA', fmt2(era(cur.pit))], ['WHIP', fmt2(whip(cur.pit))], ['탈삼진', cur.pit.so], ['볼넷', cur.pit.bb], ['피안타', cur.pit.h], ['피홈런', cur.pit.hr]].map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`).join('')}</div>`
    : `<div class="stats">${[['경기', cur.bat.g], ['타석', cur.bat.pa], ['타율', fmt3(avg(cur.bat))], ['출루율', fmt3(obp(cur.bat))], ['장타율', fmt3(slg(cur.bat))], ['OPS', fmt3(ops(cur.bat))], ['안타', cur.bat.h], ['2루타', cur.bat.d2], ['3루타', cur.bat.d3], ['홈런', cur.bat.hr], ['타점', cur.bat.rbi], ['득점', cur.bat.r], ['볼넷', cur.bat.bb], ['삼진', cur.bat.so], ['도루', cur.bat.sb]].map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`).join('')}</div>`) : empty(`${s.year} 시즌 1군 기록이 없습니다.`);
  const games = f.games.length ? table(['날짜', '상대', '결과', '기록'], f.games.map(g => [esc(g.date || ''), `${g.home ? 'vs' : '@'} ${teamChip(getTeam(s, g.opp))}`, `<a href="#/game/${esc(g.id)}">${g.score}</a>`, esc(g.line)])) : '<p class="muted small">최근 경기 기록이 없습니다(박스스코어는 시즌 중에만 보관).</p>';
  const recent = f.g ? (p.isPitcher ? (f.pit.outs ? `최근 ${f.g}경기: ${ipString(f.pit.outs)}이닝 ERA ${fmt2(era(f.pit))} · ${f.pit.so}탈삼진` : '') : (f.bat.pa ? `최근 ${f.g}경기: 타율 ${fmt3(avg(f.bat))} · OPS ${fmt3(ops(f.bat))} · ${f.bat.hr}홈런 ${f.bat.rbi}타점` : '')) : '';
  const farm = s.farm?.stats?.[p.id];
  return `<section class="card"><h3>${s.year} 시즌 1군</h3>${lines}</section>
    <section class="card"><h3>최근 10경기</h3>${recent ? `<p><b>${esc(recent)}</b></p>` : ''}${games}</section>
    ${farm && !s.farm.closed ? `<section class="card"><h3>${s.farm.year} 2군</h3>${p.isPitcher && farm.pit ? `<p>${farm.pit.g}경기 ${ipString(farm.pit.outs)}이닝 ERA ${farm.pit.outs ? fmt2(farm.pit.er * 27 / farm.pit.outs) : '-'} · ${farm.pit.so}삼진</p>` : farm.bat ? `<p>${farm.bat.g}경기 타율 ${fmt3(farm.bat.h / Math.max(1, farm.bat.ab))} ${farm.bat.hr}홈런 ${farm.bat.rbi}타점</p>` : ''}</section>` : ''}`;
}

function contractTab(s, p) {
  const c = contractOf(s, p);
  const fa = p.foreign ? '외국인 선수(FA 해당 없음)' : faEligible(s, p) ? '<b>FA 자격 보유</b>' : `${faExpectedYear(s, p) ?? '-'}년 후 예상 (${p.faService ?? 0}/${faRequiredSeasons(s, p)}시즌)`;
  if (!c) return `<section class="card">${empty('계약 정보가 없습니다.')}<p>FA: ${fa}</p></section>`;
  const active = c.status === 'active';
  const years = Object.entries(c.salaryByYear || {});
  const opts = (c.options || []).map(o => `${esc({ pa: '타석', outs: '아웃카운트', g: '경기', postseason: '팀 포스트시즌 진출', award: '개인 수상' }[o.metric] || o.metric)} ${o.threshold ?? ''} 달성 시 ${money(o.amount)}`);
  const inc = (c.incentives || []).map(o => `${esc(o.label || o.metric || '')} ${money(o.amount || 0)}`);
  return `<section class="card"><h3>${active ? '현재 계약' : '마지막 계약'} <span class="tag">${esc(CONTRACT_TYPES[c.type] || c.type)}</span> <span class="tag ${active ? 'pos' : ''}">${esc(CONTRACT_STATUS[c.status] || c.status)}</span></h3>
    <div class="stats">
      <div class="stat"><span>계약 기간</span><b>${c.years}년</b><small>${c.startYear}~${c.endYear}</small></div>
      <div class="stat"><span>잔여 기간</span><b>${active ? `${yearsLeft(s, c)}년` : '-'}</b><small>종료 예정 ${c.endYear} 시즌 후</small></div>
      <div class="stat"><span>올해 연봉</span><b>${money(salaryIn(c, contractYear(s)) || p.salary)}</b></div>
      <div class="stat"><span>계약금</span><b>${money(c.signingBonus || 0)}</b></div>
      <div class="stat"><span>총액</span><b>${money(c.totalValue || 0)}</b></div>
      <div class="stat"><span>보장 금액</span><b>${c.guaranteed != null ? money(c.guaranteed) : '-'}</b></div>
    </div>
    ${years.length ? `<h4 style="margin-top:12px">연도별 연봉</h4>${table(years.map(([y]) => y), [years.map(([, v]) => money(v))], 'compact num-tbl')}` : ''}
    <p class="small"><b>옵션</b>: ${opts.length ? opts.join(' · ') : '없음'}</p><p class="small"><b>인센티브</b>: ${inc.length ? inc.join(' · ') : '없음'}</p>
    <p class="small"><b>FA</b>: ${fa}</p>
    <div class="actions"><a class="btn" href="#/front/contract/${esc(p.id)}">계약 상세·이력</a>${p.teamId === s.userTeamId ? '<a class="btn ghost" href="#/front/contracts">계약 관리</a>' : ''}</div></section>`;
}

function growthTab(s, p) {
  const own = p.teamId === s.userTeamId;
  const hist = p.devHistory || [];
  const chart = hist.length ? lineChart([{ name: 'OVR(시즌 후)', values: hist.map(h => h.ovr[1]) }], { labels: hist.map(h => `${h.year}`), fmt: v => String(Math.round(v)), title: '시즌별 OVR 변화' }) : empty('성장 기록이 아직 없습니다.', '<p class="small">시즌이 끝나면 성장·노화 결과가 기록됩니다.</p>');
  const rows = hist.slice().reverse().map(h => [h.year, h.age, `${h.ovr[0]} → ${h.ovr[1]}`, `<span class="${h.ovr[1] - h.ovr[0] > 0 ? 'pos' : h.ovr[1] - h.ovr[0] < 0 ? 'neg' : ''}">${h.ovr[1] - h.ovr[0] >= 0 ? '+' : ''}${h.ovr[1] - h.ovr[0]}</span>`, esc(h.eval || '-'), esc(TRAINING[h.training] || h.training || '-'), h.injuredDays ?? 0, h.playing != null ? `${Math.round(h.playing * 100)}%` : '-']);
  const e = potEval(s, p);
  return `<section class="card"><h3>성장 그래프</h3>${chart}</section>
    <section class="card"><h3>현재 상태</h3><div class="stats">
      <div class="stat"><span>성장 단계</span><b>${esc(growthStage(p.age))}</b><small>${p.age}세</small></div>
      <div class="stat"><span>잠재력 평가</span><b>${e ? `${e.grade} (${e.lo}~${e.hi})` : '-'}</b><small>스카우트 추정</small></div>
      <div class="stat"><span>성장 유형</span><b>${own ? esc(DEV_TYPES[p.devType]?.label || '-') : '비공개'}</b></div>
      <div class="stat"><span>훈련 프로그램</span><b>${own ? esc(TRAINING[p.training] || p.training || '균형') : '비공개'}</b><small>${own ? `강도 ${esc(INTENSITY[p.intensity]?.label || '보통')}` : ''}</small></div>
    </div>
    ${p.conversion ? `<p class="small">포지션 전환: ${esc(POS_KO[p.conversion.from])} → ${esc(POS_KO[p.conversion.to])} ${p.conversion.done ? (p.conversion.success ? '성공' : '실패/중단') : `진행 중 (${Math.floor(p.conversion.progress)}/${p.conversion.required}일)`}</p>` : ''}
    ${own ? '<div class="actions"><a class="btn" href="#/dev/training">훈련 관리</a><a class="btn ghost" href="#/dev/history/' + esc(p.id) + '">성장 이력 상세</a></div>' : ''}</section>
    ${rows.length ? `<section class="card"><h3>시즌별 성장 기록</h3>${table(['연도', '나이', 'OVR', '변화', '평가', '훈련', '부상일', '출전'], rows, 'num-tbl')}</section>` : ''}`;
}

function teamsTab(s, p) {
  const th = (p.teamHistory || []).slice().reverse();
  const contracts = (p.contractHistory || []).map(id => s.contracts?.[id]).filter(Boolean).reverse();
  return `<section class="card"><h3>소속 이력</h3>${th.length ? table(['연도', '경로', '이전', '이후'], th.map(h => [`${h.year}${h.date ? ` <small class="muted">${esc(h.date)}</small>` : ''}`, esc(h.how), h.from ? teamChip(getTeam(s, h.from)) : '-', h.to ? teamChip(getTeam(s, h.to)) : '<span class="muted">-</span>'])) : empty('소속 이력이 없습니다.')}</section>
    <section class="card"><h3>계약 이력</h3>${contracts.length ? table(['계약', '구단', '유형', '기간', '총액', '상태'], contracts.map(c => [esc(c.id), teamChip(getTeam(s, c.teamId)), esc(CONTRACT_TYPES[c.type] || c.type), `${c.startYear}~${c.endYear}`, money(c.totalValue || 0), esc(CONTRACT_STATUS[c.status] || c.status)])) : empty('계약 이력이 없습니다.')}</section>`;
}

function awardsTab(s, p, rows) {
  const aw = (p.awards || []).slice().reverse();
  const best = [];
  if (rows.length) {
    if (p.isPitcher) {
      const top = (f, l, fm = v => v) => { const c = rows.slice().sort((a, b) => f(b) - f(a))[0]; if (c && f(c) > 0) best.push([l, fm(f(c)), c.year]); };
      top(c => c.pit.w, '시즌 최다승'); top(c => c.pit.so, '시즌 최다 탈삼진'); top(c => c.pit.sv, '시즌 최다 세이브'); top(c => c.pit.outs, '시즌 최다 이닝', v => ipString(v));
    } else {
      const top = (f, l, fm = v => v) => { const c = rows.slice().sort((a, b) => f(b) - f(a))[0]; if (c && f(c) > 0) best.push([l, fm(f(c)), c.year]); };
      top(c => c.bat.hr, '시즌 최다 홈런'); top(c => c.bat.h, '시즌 최다 안타'); top(c => c.bat.rbi, '시즌 최다 타점'); top(c => c.bat.sb, '시즌 최다 도루');
      const q = rows.filter(c => c.bat.pa >= 400);
      if (q.length) { const c = q.sort((a, b) => avg(b.bat) - avg(a.bat))[0]; best.push(['시즌 최고 타율(400타석+)', fmt3(avg(c.bat)), c.year]); }
    }
  }
  return `<section class="card"><h3>수상</h3>${p.hof ? `<p><span class="tag hof">명예의 전당 ${p.hof.year}</span> 득표율 ${p.hof.pct}%</p>` : ''}${aw.length ? table(['연도', '수상'], aw.map(a => [a.year, esc(a.name)])) : empty('수상 경력이 없습니다.')}</section>
    <section class="card"><h3>시즌 최고 기록</h3>${best.length ? table(['부문', '기록', '연도'], best.map(([l, v, y]) => [l, `<b>${v}</b>`, y])) : empty('1군 기록이 없습니다.')}</section>`;
}

function infoTab(s, p, t) {
  const e = potEval(s, p);
  const c = contractOf(s, p);
  const facts = [
    ['포지션', esc(POS_KO[p.pos])], ['나이', `${p.age}세`], ['투타', hand(p)], ['국적', `${esc(p.nationality)}${p.foreign ? ' (외국인)' : ''}`],
    ['신체', `${p.heightCm}cm · ${p.weightKg}kg`], ['성격', esc(p.personality)], ['학력', p.foreign ? '-' : esc(educationLabel(p))], ['1군 경력', `${p.serviceYears}년`],
    ['연봉', money(p.salary)], ['계약', c?.status === 'active' ? `${c.startYear}~${c.endYear}` : '-'], ['부상 위험', p.injuryProne >= 65 ? '높음' : p.injuryProne <= 35 ? '낮음' : '보통'],
    ['잠재력 평가', e ? `${e.grade} · ${e.lo}~${e.hi}` : '-']
  ];
  const cond = p.retired ? '' : `<div class="stats" style="margin-top:10px">
    <div class="stat"><span>컨디션</span><b>${Math.round(p.condition ?? 100)}</b></div><div class="stat"><span>피로도</span><b class="${(p.fatigue || 0) > 40 ? 'neg' : ''}">${Math.round(p.fatigue || 0)}</b></div>
    <div class="stat"><span>사기</span><b>${Math.round(p.morale ?? 70)}</b></div><div class="stat"><span>감독과의 관계</span><b>${p.rel != null ? Math.round(p.rel) : '-'}</b></div></div>`;
  return `<section class="card"><dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>${cond}
    ${p.injury ? `<div class="notice neg" style="margin-top:10px"><div><b>부상</b> ${injTxt(p.injury)} 남음 (부위: ${esc(p.injury.part || '-')})</div></div>` : ''}
    ${p.reinjury && (s.dayNo ?? 0) <= p.reinjury.until ? `<p class="neg small">복귀 직후 — ${esc(p.reinjury.part)} 재발 위험 기간</p>` : ''}</section>
    <section class="card"><h3>올 시즌</h3><p>${esc(seasonLine(s, p))}</p><p class="small muted">최근 10경기: ${esc(recentLine(s, p).text)}</p></section>`;
}

function playerView(s, params) {
  const p = s.players[params[0]];
  if (!p) return `<div class="card">${empty('선수를 찾을 수 없습니다.', '<p class="small">은퇴·방출로 기록이 정리되었거나 잘못된 주소입니다. <a href="#/search">선수 검색</a>에서 찾아보세요.</p>')}</div>`;
  const t = getTeam(s, p.teamId);
  const tab = PTABS.some(([k]) => k === params[1]) ? params[1] : 'info';
  const rows = careerRows(s, p);
  const inCmp = prefs().compare.includes(p.id);
  const e = potEval(s, p);
  let body;
  switch (tab) {
    case 'ratings': body = ratingsTab(s, p); break;
    case 'season': body = seasonTab(s, p); break;
    case 'career': body = `<section class="card"><h3>연도별 성적 그래프</h3>${careerChart(s, p, rows)}</section><section class="card"><h3>시즌별 기록 (1군)</h3>${careerTable(s, p, rows)}<p class="muted xs">* 진행 중인 시즌</p></section>${farmCareer(s, p)}`; break;
    case 'contract': body = contractTab(s, p); break;
    case 'growth': body = growthTab(s, p); break;
    case 'injury': { const ih = p.injuryHistory || []; body = `<section class="card"><h3>부상 이력</h3>${ih.length ? table(['시즌', '부상', '부위', '결장 예상'], ih.map(h => [h.year ?? '-', esc(h.name), esc(h.part || '-'), `${h.days}일`])) : empty('부상 이력이 없습니다.')}<p class="muted small">부상 위험: ${p.injuryProne >= 65 ? '높음' : p.injuryProne <= 35 ? '낮음' : '보통'}${p.retired ? ' · 은퇴 선수는 최근 8건만 보관' : ''}</p></section>`; break; }
    case 'amateur': body = `<section class="card"><h3>입단</h3>${p.draft ? `<p>${p.draft.year} ${p.draft.round ? `신인 드래프트 ${p.draft.round}라운드 (전체 ${p.draft.no}순위) · 계약금 ${money(p.draft.bonus || 0)}` : '육성 선수 계약'}${p.amateur ? ` · 출신 ${esc(p.amateur.schoolName)}` : ''}</p>` : '<p class="muted">게임 시작 시 소속 선수(입단 기록 없음)</p>'}
      ${p.amateur ? careerBlock(p) : empty('아마추어 경력 기록이 없습니다.', '<p class="small">게임 시작 당시 선수와 외국인 선수는 아마추어 기록이 없습니다.</p>')}</section>`; break;
    case 'teams': body = teamsTab(s, p); break;
    case 'awards': body = awardsTab(s, p, rows); break;
    default: body = infoTab(s, p, t);
  }
  return `<section class="card player-head" style="--c1:${esc(t?.colors[0] || '#64748b')};--c2:${esc(t?.colors[1] || '#94a3b8')}">
    <div><h1>${esc(p.name)} ${p.retired ? '<span class="tag">은퇴</span>' : ''}${p.hof ? ` <span class="tag hof">명예의 전당 ${p.hof.year}</span>` : ''}${p.injury ? ' <span class="tag neg">부상</span>' : ''}</h1>
      <p>${t ? `<a class="plain" href="#/team/${esc(t.id)}">${teamChip(t, false)}</a>` : '<span class="muted">무소속</span>'} · ${esc(POS_KO[p.pos])} · ${p.age}세 · ${hand(p)}${p.squad && !p.retired ? ` · ${esc(p.squad)}` : ''}${p.retired ? ` · ${p.retiredYear ?? ''} 은퇴` : ''}</p>
      <div class="actions" style="margin-top:6px"><button class="btn small" id="cmpToggle" aria-pressed="${inCmp}">${inCmp ? '비교 목록에서 빼기' : '비교 목록에 추가'}</button>${prefs().compare.length ? `<a class="btn small ghost" href="#/compare">선수 비교 (${prefs().compare.length})</a>` : ''}</div></div>
    <div class="ovr-box"><span>OVR</span><b class="${ratingCls(p.ovr)}">${p.ovr}</b><span>잠재력</span><b class="${e ? ratingCls(e.est) : ''}" title="스카우트 추정">${e ? e.grade : '-'}</b>${e ? `<span></span><small class="muted">${e.lo}~${e.hi}</small>` : ''}</div>
  </section>
  <nav class="subnav" aria-label="선수 정보"><div class="tabs" role="tablist">${PTABS.map(([k, l]) => `<a role="tab" aria-selected="${k === tab}" href="#/player/${esc(p.id)}/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</div></nav>
  ${body}`;
}

function farmCareer(s, p) {
  const cur = s.farm?.stats?.[p.id];
  const rows = [...(p.farmCareer || []), ...(cur && !s.farm.closed ? [{ year: s.farm.year, teamId: cur.teamId, bat: cur.bat, pit: cur.pit, cur: true }] : [])];
  if (!rows.length) return '';
  return `<section class="card"><h3>2군 기록</h3>${p.isPitcher
    ? table(['연도', '팀', '경기', '선발', '승', '패', '이닝', 'ERA', '삼진', '볼넷'], rows.filter(x => x.pit).map(x => [x.year + (x.cur ? '*' : ''), teamChip(getTeam(s, x.teamId)), x.pit.g, x.pit.gs, x.pit.w, x.pit.l, ipString(x.pit.outs), x.pit.outs ? fmt2(x.pit.er * 27 / x.pit.outs) : '-', x.pit.so, x.pit.bb]), 'num-tbl')
    : table(['연도', '팀', '경기', '타석', '타율', '홈런', '타점', '볼넷', '삼진'], rows.filter(x => x.bat).map(x => [x.year + (x.cur ? '*' : ''), teamChip(getTeam(s, x.teamId)), x.bat.g, x.bat.pa, fmt3(x.bat.h / Math.max(1, x.bat.ab)), x.bat.hr, x.bat.rbi, x.bat.bb, x.bat.so]), 'num-tbl')}</section>`;
}

export function render(s, view, params) {
  return view === 'player' ? playerView(s, params) : rosterView(s, params);
}

export function bind(root, s, view, params) {
  const sel = root.querySelector('#teamSel');
  if (sel) sel.addEventListener('change', () => { location.hash = `#/roster/${sel.value}/1군`; });
  bindFilter(root, ui, refresh);
  bindSort(root, ui.sort, refresh);
  root.querySelector('#cmpToggle')?.addEventListener('click', () => {
    const id = params[0];
    const list = prefs().compare.slice();
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1); else { if (list.length >= 4) { toast('비교는 최대 4명까지입니다. 비교 화면에서 한 명을 빼세요.'); return; } list.push(id); }
    setPref('compare', list);
    toast(i >= 0 ? '비교 목록에서 뺐습니다.' : '비교 목록에 추가했습니다.');
    refresh();
  });
}
