// 전력 분석: 팀 타격·투구·수비 비교, 선수 기록 전체(정렬), 상대 팀 분석, 그래프
// 모든 숫자는 저장된 시즌 기록(state.seasonStats · team.record · state.results · 구단 장부)에서 계산한다.
// WAR·QS 등 엔진이 기록하지 않는 지표는 만들지 않는다.
import { esc, teamChip, teamLink, playerLink, table, sortTable, applySort, empty, money } from './dom.js';
import { cStandings, cTeamStats, cached } from './cache.js';
import { lineChart, barChart, hbars } from './charts.js';
import { headToHead } from './dashboard.js';
import { getTeam, userTeam } from '../core/game-state.js';
import { mainPosition } from '../core/season.js';
import { leagueTotals } from '../core/league-report.js';
import { dateLabel, monthOf } from '../core/calendar.js';
import { fmt3, fmt2, avg, obp, slg, ops, era, whip, ipString, winPct } from '../core/stats.js';
import { refresh } from './store.js';
import { POS_KO, defenseAt } from '../engines/player.js';
import { profitOf } from '../engines/finance.js';
import { financeSummary } from '../engines/contracts.js';

const ui = { sort: {}, pkind: 'bat', pteam: 'all', pmin: 'qual', page: 0 };
const TABS = [['batting', '팀 타격'], ['pitching', '팀 투구'], ['fielding', '수비'], ['players', '선수 기록'], ['opponent', '상대 분석'], ['charts', '그래프']];
const tabs = sub => `<nav class="tabs subnav" aria-label="전력 분석 화면">${TABS.map(([k, l]) => `<a href="#/analysis/${k}" class="${k === sub ? 'on' : ''}" ${k === sub ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;

/** 팀 지표 표: 각 지표에 리그 순위(작을수록 좋은 지표는 오름차순) */
function rankOf(TS, s, key, f, asc = false) {
  const vals = s.teams.map(t => ({ id: t.id, v: f(TS[t.id]) })).filter(x => Number.isFinite(x.v));
  vals.sort((a, b) => (asc ? a.v - b.v : b.v - a.v));
  const out = {};
  vals.forEach((x, i) => (out[x.id] = i + 1));
  return out;
}
function teamMetricTable(s, metrics, sortKey) {
  const TS = cTeamStats(s);
  const ranks = metrics.map(m => rankOf(TS, s, m.key, m.f, m.asc));
  const cols = [{ key: 'team', label: '팀', sort: 'text' }, ...metrics.map((m, i) => ({ key: m.key, label: m.label, sort: 'num', opt: m.opt }))];
  const rows = s.teams.map(t => {
    const o = TS[t.id];
    const cells = { team: teamLink(t, false) }, sort = { team: t.name };
    metrics.forEach((m, i) => { const v = m.f(o); cells[m.key] = Number.isFinite(v) ? `${m.fmt(v)} <small class="muted">${ranks[i][t.id] ?? ''}위</small>` : '-'; sort[m.key] = Number.isFinite(v) ? v : null; });
    return { cells, sort, me: t.id === s.userTeamId };
  });
  // 리그 평균 행
  const avgRow = { cells: { team: '<b>리그 평균</b>' }, sort: {} };
  metrics.forEach(m => { const vs = s.teams.map(t => m.f(TS[t.id])).filter(Number.isFinite); avgRow.cells[m.key] = vs.length ? `<b>${m.fmt(vs.reduce((a, b) => a + b, 0) / vs.length)}</b>` : '-'; });
  const sorted = applySort(rows, ui.sort[sortKey] || null);
  return sortTable(cols, [...sorted, avgRow], ui.sort[sortKey] || null, 'num-tbl') + '<p class="muted small">숫자 옆은 10개 구단 중 순위입니다. 머리글을 눌러 정렬합니다.</p>';
}
const per = (n, g) => (g ? n / g : NaN);
const BAT_M = [
  { key: 'g', label: '경기', f: o => o.g, fmt: v => v },
  { key: 'rpg', label: '경기당 득점', f: o => per(o.runs, o.g), fmt: v => v.toFixed(2) },
  { key: 'avg', label: '타율', f: o => (o.bat.ab ? o.avg : NaN), fmt: fmt3 },
  { key: 'obp', label: '출루율', f: o => (o.bat.pa ? o.obp : NaN), fmt: fmt3 },
  { key: 'slg', label: '장타율', f: o => (o.bat.ab ? o.slg : NaN), fmt: fmt3 },
  { key: 'ops', label: 'OPS', f: o => (o.bat.ab ? o.ops : NaN), fmt: fmt3 },
  { key: 'hr', label: '홈런', f: o => o.bat.hr, fmt: v => v },
  { key: 'sb', label: '도루', f: o => o.bat.sb, fmt: v => v, opt: true },
  { key: 'sbp', label: '도루 성공률', f: o => (o.bat.sb + o.bat.cs ? o.bat.sb / (o.bat.sb + o.bat.cs) : NaN), fmt: v => `${Math.round(v * 100)}%`, opt: true },
  { key: 'bbp', label: '볼넷%', f: o => (o.bat.pa ? o.bat.bb / o.bat.pa : NaN), fmt: v => `${(v * 100).toFixed(1)}`, opt: true },
  { key: 'kp', label: '삼진%', f: o => (o.bat.pa ? o.bat.so / o.bat.pa : NaN), fmt: v => `${(v * 100).toFixed(1)}`, asc: true, opt: true },
  { key: 'lob', label: '경기당 잔루', f: o => per(o.lob, o.g), fmt: v => v.toFixed(1), asc: true, opt: true }
];
const PIT_M = [
  { key: 'rapg', label: '경기당 실점', f: o => per(o.ra, o.g), fmt: v => v.toFixed(2), asc: true },
  { key: 'era', label: 'ERA', f: o => (o.pit.outs ? o.era : NaN), fmt: fmt2, asc: true },
  { key: 'whip', label: 'WHIP', f: o => (o.pit.outs ? o.whip : NaN), fmt: fmt2, asc: true },
  { key: 'k9', label: '9이닝 탈삼진', f: o => (o.pit.outs ? (o.pit.so * 27) / o.pit.outs : NaN), fmt: v => v.toFixed(2) },
  { key: 'bb9', label: '9이닝 볼넷', f: o => (o.pit.outs ? (o.pit.bb * 27) / o.pit.outs : NaN), fmt: v => v.toFixed(2), asc: true },
  { key: 'hr9', label: '9이닝 피홈런', f: o => (o.pit.outs ? (o.pit.hr * 27) / o.pit.outs : NaN), fmt: v => v.toFixed(2), asc: true, opt: true },
  { key: 'so', label: '탈삼진', f: o => o.pit.so, fmt: v => v, opt: true },
  { key: 'sv', label: '세이브', f: o => o.pit.sv, fmt: v => v, opt: true },
  { key: 'hld', label: '홀드', f: o => o.pit.hld, fmt: v => v, opt: true },
  { key: 'bs', label: '블론', f: o => o.pit.bs, fmt: v => v, asc: true, opt: true },
  { key: 'cg', label: '완투', f: o => o.pit.cg, fmt: v => v, opt: true }
];

function battingView(s) {
  const lt = leagueTotals(s);
  return `<section class="card"><h2>팀 타격</h2>${teamMetricTable(s, BAT_M, 'bat')}</section>
    <section class="card"><h3>리그 타격 환경</h3><div class="kpis">
      <div class="kpi"><span>팀당 득점</span><b>${lt.runsPerTeamGame.toFixed(2)}</b></div>
      <div class="kpi"><span>리그 타율</span><b>${fmt3(lt.avg)}</b><small>OPS ${fmt3(lt.obp + lt.slg)}</small></div>
      <div class="kpi"><span>삼진율</span><b>${(lt.kPct * 100).toFixed(1)}%</b></div>
      <div class="kpi"><span>볼넷률</span><b>${(lt.bbPct * 100).toFixed(1)}%</b></div>
      <div class="kpi"><span>팀당 홈런</span><b>${lt.hrPerTeamGame.toFixed(2)}</b></div>
      <div class="kpi"><span>도루 성공률</span><b>${(lt.sbPct * 100).toFixed(0)}%</b></div></div></section>`;
}
function pitchingView(s) {
  const lt = leagueTotals(s);
  return `<section class="card"><h2>팀 투구</h2>${teamMetricTable(s, PIT_M, 'pit')}</section>
    <section class="card"><h3>리그 투수 환경</h3><div class="kpis">
      <div class="kpi"><span>리그 ERA</span><b>${fmt2(lt.era)}</b></div>
      <div class="kpi"><span>리그 WHIP</span><b>${fmt2(lt.whip)}</b></div></div>
      <p class="muted small">퀄리티 스타트(QS) 등 경기별 선발 세부 지표는 기록하지 않아 표시하지 않습니다.</p></section>`;
}

// ---------------- 수비 ----------------
function fieldingView(s) {
  const TS = cTeamStats(s);
  const teamRows = s.teams.map(t => { const o = TS[t.id]; return { cells: { team: teamLink(t, false), g: o.g, e: o.e, epg: o.g ? (o.e / o.g).toFixed(2) : '-', pb: o.bat.pb || 0 }, sort: { team: t.name, g: o.g, e: o.e, epg: o.g ? o.e / o.g : null, pb: o.bat.pb || 0 }, me: t.id === s.userTeamId }; });
  const tcols = [{ key: 'team', label: '팀', sort: 'text' }, { key: 'g', label: '경기', sort: 'num' }, { key: 'e', label: '실책', sort: 'num' }, { key: 'epg', label: '경기당 실책', sort: 'num' }, { key: 'pb', label: '포일', sort: 'num' }];
  const t = getTeam(s, ui.fteam) || userTeam(s);
  const rows = t.roster.map(id => s.players[id]).filter(p => p && !p.isPitcher && s.seasonStats[p.id]?.bat?.g).map(p => {
    const st = s.seasonStats[p.id].bat;
    const main = mainPosition(s.seasonStats[p.id]) || p.pos;
    const posG = Object.entries(s.seasonStats[p.id].posG || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${POS_KO[k] || k} ${v}`).join(', ');
    const d = main === 'DH' ? null : defenseAt(p, main);
    return { cells: { name: playerLink(p), main: esc(POS_KO[main] || main), posg: esc(posG || '-'), def: d == null ? '-' : Math.round(d), e: st.e || 0, pb: main === 'C' ? st.pb || 0 : '-' }, sort: { name: p.name, main, posg: 0, def: d ?? -1, e: st.e || 0, pb: st.pb || 0 } };
  });
  const pcols = [{ key: 'name', label: '선수', sort: 'text' }, { key: 'main', label: '주 포지션', sort: 'text' }, { key: 'posg', label: '포지션별 선발 출장', opt: true }, { key: 'def', label: '수비 능력', sort: 'num' }, { key: 'e', label: '실책', sort: 'num' }, { key: 'pb', label: '포일', sort: 'num' }];
  return `<section class="card"><h2>팀 수비</h2>${sortTable(tcols, applySort(teamRows, ui.sort.fteam || null), ui.sort.fteam || null, 'num-tbl')}</section>
    <section class="card"><div class="row between wrap"><h3>선수 수비 기록</h3>
      <label class="field inline"><span>구단</span><select id="fTeam">${s.teams.map(x => `<option value="${esc(x.id)}" ${x.id === t.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label></div>
      ${rows.length ? sortTable(pcols, applySort(rows, ui.sort.fpl || null), ui.sort.fpl || null, 'num-tbl') : empty('올 시즌 출장 기록이 없습니다.')}
      <p class="muted small">경기 엔진이 기록하는 수비 지표는 실책·포일·포지션별 출장 수입니다. 수비 능력은 해당 포지션 수비 능력치(스카우팅 등급이 아닌 실제 능력치)입니다. 자살·보살·수비율·DRS 등은 기록하지 않아 표시하지 않습니다.</p></section>`;
}

// ---------------- 선수 기록(리그 전체, 정렬) ----------------
const BAT_COLS = [
  ['name', '선수', 'text'], ['team', '팀', 'text'], ['pos', '포지션', 'text'], ['g', '경기'], ['pa', '타석'], ['avg', '타율'], ['obp', '출루율', 0, 1], ['slg', '장타율', 0, 1], ['ops', 'OPS'],
  ['h', '안타', 0, 1], ['hr', '홈런'], ['rbi', '타점'], ['r', '득점', 0, 1], ['sb', '도루', 0, 1], ['bb', '볼넷', 0, 1], ['so', '삼진', 0, 1]
];
const PIT_COLS = [
  ['name', '선수', 'text'], ['team', '팀', 'text'], ['role', '보직', 'text'], ['g', '경기'], ['ip', '이닝'], ['era', 'ERA'], ['whip', 'WHIP', 0, 1], ['w', '승'], ['l', '패', 0, 1],
  ['sv', '세이브'], ['hld', '홀드', 0, 1], ['so', '탈삼진'], ['bb', '볼넷', 0, 1], ['k9', '9이닝 K', 0, 1]
];
function playersView(s) {
  const L = cStandings(s);
  const teamG = Math.max(1, ...L.map(r => r.g));
  const kind = ui.pkind;
  const entries = Object.entries(s.seasonStats).filter(([id]) => s.players[id]);
  const inTeam = p => ui.pteam === 'all' || p.teamId === ui.pteam;
  let rows;
  if (kind === 'bat') {
    rows = entries.filter(([id, x]) => x.bat.pa > 0 && !s.players[id].isPitcher && inTeam(s.players[id]) && (ui.pmin !== 'qual' || x.bat.pa >= teamG * 3.1)).map(([id, x]) => {
      const p = s.players[id], b = x.bat, t = getTeam(s, p.teamId);
      const v = { name: p.name, team: t?.short || 'FA', pos: mainPosition(x) || p.pos, g: b.g, pa: b.pa, avg: avg(b), obp: obp(b), slg: slg(b), ops: ops(b), h: b.h, hr: b.hr, rbi: b.rbi, r: b.r, sb: b.sb, bb: b.bb, so: b.so };
      return { cells: { ...v, name: playerLink(p), team: t ? teamChip(t) : 'FA', pos: esc(POS_KO[v.pos] || v.pos), avg: fmt3(v.avg), obp: fmt3(v.obp), slg: fmt3(v.slg), ops: fmt3(v.ops) }, sort: v, me: p.teamId === s.userTeamId };
    });
  } else {
    rows = entries.filter(([id, x]) => x.pit.bf > 0 && inTeam(s.players[id]) && (ui.pmin !== 'qual' || x.pit.outs >= teamG * 3)).map(([id, x]) => {
      const p = s.players[id], q = x.pit, t = getTeam(s, p.teamId);
      const v = { name: p.name, team: t?.short || 'FA', role: q.gs >= q.g / 2 ? '선발' : '구원', g: q.g, ip: q.outs, era: era(q), whip: whip(q), w: q.w, l: q.l, sv: q.sv, hld: q.hld, so: q.so, bb: q.bb, k9: q.outs ? (q.so * 27) / q.outs : 0 };
      return { cells: { ...v, name: playerLink(p), team: t ? teamChip(t) : 'FA', ip: ipString(q.outs), era: fmt2(v.era), whip: fmt2(v.whip), k9: v.k9.toFixed(2) }, sort: v, me: p.teamId === s.userTeamId };
    });
  }
  const defSort = kind === 'bat' ? { key: 'ops', dir: -1 } : { key: ui.pmin === 'qual' ? 'era' : 'ip', dir: ui.pmin === 'qual' ? 1 : -1 };
  const sort = ui.sort[`pl-${kind}`] || defSort;
  const sorted = applySort(rows, sort);
  const PAGE = 50, pages = Math.max(1, Math.ceil(sorted.length / PAGE));
  const page = Math.min(ui.page, pages - 1);
  const cols = (kind === 'bat' ? BAT_COLS : PIT_COLS).map(([key, label, t, opt]) => ({ key, label, sort: t === 'text' ? 'text' : 'num', opt: !!opt }));
  return `<section class="card"><h2>선수 기록</h2>
    <form class="filters" id="plForm" onsubmit="return false">
      <div class="seg" role="group" aria-label="구분"><button type="button" class="${kind === 'bat' ? 'on' : ''}" data-pkind="bat" aria-pressed="${kind === 'bat'}">타자</button><button type="button" class="${kind === 'pit' ? 'on' : ''}" data-pkind="pit" aria-pressed="${kind === 'pit'}">투수</button></div>
      <label class="field"><span>구단</span><select name="team"><option value="all">전체</option>${s.teams.map(t => `<option value="${esc(t.id)}" ${ui.pteam === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
      <label class="field"><span>기준</span><select name="min"><option value="qual" ${ui.pmin === 'qual' ? 'selected' : ''}>${kind === 'bat' ? '규정타석' : '규정이닝'} 이상</option><option value="all" ${ui.pmin === 'all' ? 'selected' : ''}>전체</option></select></label>
    </form>
    <p class="muted small">${sorted.length}명 · ${kind === 'bat' ? `규정타석 ${Math.ceil(teamG * 3.1)}` : `규정이닝 ${teamG}`} (팀 최다 ${teamG}경기 기준)</p>
    ${sorted.length ? sortTable(cols, sorted.slice(page * PAGE, page * PAGE + PAGE), sort, 'num-tbl') : empty('조건에 맞는 선수가 없습니다.', '<p>기준을 "전체"로 바꾸거나 시즌을 더 진행하세요.</p>')}
    ${pages > 1 ? `<div class="row gap-sm" style="margin-top:8px"><button class="btn small" data-page="-1" ${page === 0 ? 'disabled' : ''}>이전</button><span class="muted small">${page + 1} / ${pages}</span><button class="btn small" data-page="1" ${page >= pages - 1 ? 'disabled' : ''}>다음</button></div>` : ''}
    <p class="muted small">WAR 등 엔진이 계산하지 않는 종합 지표는 표시하지 않습니다.</p></section>`;
}

// ---------------- 상대 분석 ----------------
function opponentView(s, params) {
  const me = userTeam(s);
  const opp = getTeam(s, params[1]) && params[1] !== me.id ? getTeam(s, params[1]) : s.teams.find(t => t.id !== me.id);
  const TS = cTeamStats(s);
  const games = Object.values(s.results).filter(g => (g.home === me.id && g.away === opp.id) || (g.home === opp.id && g.away === me.id));
  const rows = games.slice().reverse().map(g => { const home = g.home === me.id; const my = home ? g.hs : g.as, op = home ? g.as : g.hs; return [dateLabel(g.date), home ? '홈' : '원정', `<a href="#/game/${esc(g.id)}"><b class="${my > op ? 'pos' : my < op ? 'neg' : ''}">${my > op ? '승' : my < op ? '패' : '무'}</b> ${my}:${op}</a>`]; });
  const rs = games.reduce((a, g) => a + (g.home === me.id ? g.hs : g.as), 0), ra = games.reduce((a, g) => a + (g.home === me.id ? g.as : g.hs), 0);
  const cmp = [['경기당 득점', o => per(o.runs, o.g), v => v.toFixed(2)], ['경기당 실점', o => per(o.ra, o.g), v => v.toFixed(2)], ['타율', o => (o.bat.ab ? o.avg : NaN), fmt3], ['OPS', o => (o.bat.ab ? o.ops : NaN), fmt3], ['홈런', o => o.bat.hr, v => v], ['ERA', o => (o.pit.outs ? o.era : NaN), fmt2], ['WHIP', o => (o.pit.outs ? o.whip : NaN), fmt2], ['실책', o => o.e, v => v]];
  const f = (fn, fm, o) => { const v = fn(o); return Number.isFinite(v) ? fm(v) : '-'; };
  const top = (t, pit) => t.roster.map(id => s.players[id]).filter(p => p && p.squad === '1군' && (pit ? p.isPitcher && s.seasonStats[p.id]?.pit?.outs >= 15 : !p.isPitcher && s.seasonStats[p.id]?.bat?.pa >= 20))
    .sort((a, b) => (pit ? era(s.seasonStats[a.id].pit) - era(s.seasonStats[b.id].pit) : ops(s.seasonStats[b.id].bat) - ops(s.seasonStats[a.id].bat))).slice(0, 5);
  const st = cStandings(s).find(r => r.team.id === opp.id);
  return `<section class="card"><div class="row between wrap"><h2>상대 분석: ${teamLink(opp, false)}</h2>
      <label class="field inline"><span>상대</span><select id="oppSel">${s.teams.filter(t => t.id !== me.id).map(t => `<option value="${esc(t.id)}" ${t.id === opp.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label></div>
    <div class="kpis">
      <div class="kpi"><span>상대 순위</span><b>${st ? `${st.rank}위` : '-'}</b><small>${st ? `${st.w}승 ${st.l}패 ${st.t}무` : ''}</small></div>
      <div class="kpi"><span>맞대결</span><b>${headToHead(s, me.id, opp.id)}</b><small>득실 ${rs}:${ra}</small></div></div></section>
  <div class="grid2">
    <section class="card"><h3>팀 기록 비교</h3>${table(['', teamChip(me), teamChip(opp)], cmp.map(([l, fn, fm]) => [l, f(fn, fm, TS[me.id]), f(fn, fm, TS[opp.id])]), 'compact num-tbl')}</section>
    <section class="card"><h3>맞대결 결과</h3>${rows.length ? table(['날짜', '구분', '결과'], rows, 'compact') : empty('올 시즌 맞대결이 없습니다.')}</section>
    <section class="card"><h3>${teamChip(opp)} 주요 타자 (OPS)</h3>${top(opp, false).map(p => `<div>${playerLink(p)} <small class="muted">OPS ${fmt3(ops(s.seasonStats[p.id].bat))} · ${s.seasonStats[p.id].bat.hr}홈런 · ${p.bats === 'L' ? '좌타' : p.bats === 'S' ? '양타' : '우타'}</small></div>`).join('') || '<p class="muted">기록 부족(20타석 이상)</p>'}</section>
    <section class="card"><h3>${teamChip(opp)} 주요 투수 (ERA)</h3>${top(opp, true).map(p => `<div>${playerLink(p)} <small class="muted">ERA ${fmt2(era(s.seasonStats[p.id].pit))} · ${ipString(s.seasonStats[p.id].pit.outs)}이닝 · ${p.throws === 'L' ? '좌투' : '우투'}</small></div>`).join('') || '<p class="muted">기록 부족(5이닝 이상)</p>'}</section>
  </div>`;
}

// ---------------- 그래프 ----------------
/** 경기일별 순위 변화: 결과를 일정 순서대로 다시 누적(저장 값은 바꾸지 않음) */
export function rankHistory(s) {
  return cached(s, 'rankHistory', () => {
    const rec = Object.fromEntries(s.teams.map(t => [t.id, { w: 0, l: 0, t: 0, rs: 0, ra: 0 }]));
    const labels = [], series = Object.fromEntries(s.teams.map(t => [t.id, []]));
    for (const day of s.schedule) {
      let any = false;
      for (const g of day.games) {
        const r = s.results[g.id];
        if (!r) continue;
        any = true;
        const H = rec[g.home], A = rec[g.away];
        if (!H || !A) continue;
        H.rs += r.hs; H.ra += r.as; A.rs += r.as; A.ra += r.hs;
        if (r.hs > r.as) { H.w++; A.l++; } else if (r.hs < r.as) { A.w++; H.l++; } else { H.t++; A.t++; }
      }
      if (!any) continue;
      const order = s.teams.map(t => t.id).sort((a, b) => winPct(rec[b].w, rec[b].l) - winPct(rec[a].w, rec[a].l) || (rec[b].rs - rec[b].ra) - (rec[a].rs - rec[a].ra) || rec[b].w - rec[a].w);
      labels.push(dateLabel(day.date).replace(/\s*\(.+\)$/, ''));
      order.forEach((id, i) => series[id].push(i + 1));
    }
    return { labels, series };
  });
}
function monthly(s, teamId) {
  const by = {};
  for (const day of s.schedule) for (const g of day.games) {
    const r = s.results[g.id];
    if (!r || (g.home !== teamId && g.away !== teamId)) continue;
    const m = monthOf(day.date), x = (by[m] ||= { w: 0, l: 0, rs: 0, ra: 0 });
    const my = g.home === teamId ? r.hs : r.as, op = g.home === teamId ? r.as : r.hs;
    x.rs += my; x.ra += op; if (my > op) x.w++; else if (my < op) x.l++;
  }
  return Object.entries(by).sort((a, b) => a[0] - b[0]);
}
function chartsView(s) {
  const me = userTeam(s);
  const cmpId = getTeam(s, ui.cteam) && ui.cteam !== me.id ? ui.cteam : null;
  const RH = rankHistory(s);
  const rankSeries = [{ name: me.short, values: RH.series[me.id] || [] }, ...(cmpId ? [{ name: getTeam(s, cmpId).short, values: RH.series[cmpId] }] : [])];
  const M = monthly(s, me.id);
  const TS = cTeamStats(s);
  const opsBars = s.teams.map(t => ({ label: t.short, value: TS[t.id].bat.ab ? Math.round(TS[t.id].ops * 1000) / 1000 : 0, series: t.id === me.id ? 1 : 0 }));
  const eraBars = s.teams.map(t => ({ label: t.short, value: TS[t.id].pit.outs ? Math.round(TS[t.id].era * 100) / 100 : 0, series: t.id === me.id ? 1 : 0 }));
  const diff = s.teams.map(t => ({ label: t.short, value: t.record.rs - t.record.ra }));
  // 선수단 나이 분포(1군+2군, 은퇴 제외)
  const ages = {};
  for (const id of me.roster) { const p = s.players[id]; if (!p || p.retired) continue; const k = p.age <= 22 ? '22세 이하' : p.age <= 25 ? '23~25세' : p.age <= 28 ? '26~28세' : p.age <= 31 ? '29~31세' : p.age <= 34 ? '32~34세' : '35세 이상'; ages[k] = (ages[k] || 0) + 1; }
  const AGE_ORDER = ['22세 이하', '23~25세', '26~28세', '29~31세', '32~34세', '35세 이상'];
  const payroll = cached(s, 'payrolls', () => s.teams.map(t => ({ t, fs: financeSummary(s, t.id) })));
  const books = Object.keys(me.club?.books || {}).sort();
  const fin = books.map(y => ({ y, ...profitOf(me, Number(y)) }));
  const cmpSel = `<label class="field inline"><span>비교 구단</span><select id="cmpTeam"><option value="">없음</option>${s.teams.filter(t => t.id !== me.id).map(t => `<option value="${esc(t.id)}" ${t.id === cmpId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>`;
  return `<div class="dash">
    <section class="panel span12"><header><h3>순위 변화</h3>${cmpSel}</header><div class="pbody">${RH.labels.length ? lineChart(rankSeries, { labels: RH.labels, invert: true, min: 1, max: 10, step: 3, fmt: v => `${Math.round(v)}위`, title: '경기일별 순위' }) : empty('아직 경기가 없습니다.')}</div></section>
    <section class="panel span6"><header><h3>월별 성적</h3></header><div class="pbody">${M.length ? lineChart([{ name: '승률', values: M.map(([, x]) => (x.w + x.l ? x.w / (x.w + x.l) : null)) }], { labels: M.map(([m]) => `${m}월`), fmt: v => fmt3(v), ref: { value: 0.5, label: '5할' }, min: 0, max: 1 }) : empty('아직 경기가 없습니다.')}
      ${M.length ? table(['월', '승', '패', '득점', '실점'], M.map(([m, x]) => [`${m}월`, x.w, x.l, x.rs, x.ra]), 'compact num-tbl') : ''}</div></section>
    <section class="panel span6"><header><h3>구단별 득실차</h3></header><div class="pbody">${barChart(diff, { signed: true, title: '득실차', fmt: v => (v > 0 ? `+${v}` : String(v)) })}</div></section>
    <section class="panel span6"><header><h3>팀 OPS</h3></header><div class="pbody">${barChart(opsBars, { fmt: v => fmt3(v), title: '팀 OPS' })}</div></section>
    <section class="panel span6"><header><h3>팀 ERA</h3><small class="muted">낮을수록 좋음</small></header><div class="pbody">${barChart(eraBars, { fmt: v => fmt2(v), title: '팀 ERA' })}</div></section>
    <section class="panel span6"><header><h3>우리 선수단 나이 분포</h3></header><div class="pbody">${hbars(AGE_ORDER.map(k => ({ label: k, value: ages[k] || 0 })), { fmt: v => `${v}명` })}</div></section>
    <section class="panel span6"><header><h3>구단별 연봉 총액</h3><a class="more" href="#/front/finance">연봉·예산</a></header><div class="pbody">${hbars(payroll.slice().sort((a, b) => b.fs.payroll - a.fs.payroll).map(x => ({ label: teamChip(x.t), value: x.fs.payroll, alt: x.t.id !== me.id })), { fmt: money })}</div></section>
    <section class="panel span12"><header><h3>우리 구단 연도별 수입·지출</h3><a class="more" href="#/club/ledger">장부</a></header><div class="pbody">${fin.length ? lineChart([{ name: '수입', values: fin.map(x => x.income) }, { name: '지출', values: fin.map(x => x.expense) }, { name: '손익', values: fin.map(x => x.net) }], { labels: fin.map(x => `${x.y}`), fmt: money, title: '연도별 수입·지출' }) : empty('재정 장부 기록이 없습니다.')}<p class="muted small">진행 중인 회계 연도는 지금까지 반영된 금액입니다.</p></div></section>
  </div>`;
}

const VIEWS = { batting: battingView, pitching: pitchingView, fielding: fieldingView, players: playersView, opponent: opponentView, charts: chartsView };
export function render(s, view, params) {
  const sub = VIEWS[params[0]] ? params[0] : 'batting';
  return `${tabs(sub)}${VIEWS[sub](s, params)}`;
}

export function bind(root, s, view, params) {
  const sub = VIEWS[params[0]] ? params[0] : 'batting';
  const rer = refresh;
  const on = (sel, ev, fn) => root.querySelectorAll(sel).forEach(el => el.addEventListener(ev, e => fn(el, e)));
  const sortKey = sub === 'batting' ? 'bat' : sub === 'pitching' ? 'pit' : sub === 'players' ? `pl-${ui.pkind}` : null;
  on('[data-sort]', 'click', el => {
    const key = el.dataset.sort;
    let k = sortKey;
    if (sub === 'fielding') k = el.closest('section').querySelector('#fTeam') ? 'fpl' : 'fteam';
    if (!k) return;
    const cur = ui.sort[k];
    ui.sort[k] = { key, dir: cur && cur.key === key ? -cur.dir : (key === 'name' || key === 'team' ? 1 : -1) };
    rer();
  });
  on('#fTeam', 'change', el => { ui.fteam = el.value; rer(); });
  on('[data-pkind]', 'click', el => { ui.pkind = el.dataset.pkind; ui.page = 0; rer(); });
  on('#plForm select', 'change', el => { if (el.name === 'team') ui.pteam = el.value; else ui.pmin = el.value; ui.page = 0; rer(); });
  on('[data-page]', 'click', el => { ui.page = Math.max(0, ui.page + Number(el.dataset.page)); rer(); });
  on('#oppSel', 'change', el => { location.hash = `#/analysis/opponent/${el.value}`; });
  on('#cmpTeam', 'change', el => { ui.cteam = el.value; rer(); });
}
