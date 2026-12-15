// 구단 목록 · 구단 정보(다른 구단 포함). 저장된 성적·연봉·감독·우승 기록만 보여준다.
import { esc, teamChip, teamLink, playerLink, table, money, empty } from './dom.js';
import { cStandings, cTeamStats, cached } from './cache.js';
import { potCell } from './dom.js';
import { getTeam } from '../core/game-state.js';
import { fmt3, fmt2, avg, ops, era, ipString } from '../core/stats.js';
import { managerOf } from '../core/coaching.js';
import { teamTitleCounts } from '../core/league-history.js';
import { financeSummary } from '../engines/contracts.js';
import { POS_KO } from '../engines/player.js';
import { getStadium } from '../data/stadiums.js';
import { OWNER_TYPES } from '../data/finance-rules.js';

const titles = s => cached(s, 'titleCounts', () => teamTitleCounts(s));
const fin = (s, id) => cached(s, `fs-${id}`, () => financeSummary(s, id));

function listView(s) {
  const st = cStandings(s);
  const c = titles(s);
  const rows = st.map(r => {
    const t = r.team, m = managerOf(s, t), f = fin(s, t.id);
    const n = t.roster.filter(id => s.players[id] && !s.players[id].retired).length;
    return [r.rank, teamLink(t, false), `${r.w}승 ${r.l}패 ${r.t}무`, fmt3(r.pct), m ? esc(m.name) : '<span class="muted">공석</span>', money(f.payroll), n, `${c[t.id]?.ks ?? 0}회`, t.club ? `${Math.round(t.club.popularity)}` : '-'];
  });
  return `<section class="card"><h2>구단 목록</h2>
    ${table(['순위', '구단', '성적', '승률', '감독', '연봉 총액', '보유 선수', '한국시리즈 우승', '인기도'], rows)}
    <p class="muted small">우승 횟수는 게임 시작 이후 기록입니다. 구단을 누르면 구단 정보로 이동합니다.</p></section>`;
}

function teamView(s, params) {
  const t = getTeam(s, params[0]);
  if (!t) return `<section class="card">${empty('구단을 찾을 수 없습니다.', '<p><a href="#/teams">구단 목록</a></p>')}</section>`;
  const r = cStandings(s).find(x => x.team.id === t.id);
  const o = cTeamStats(s)[t.id];
  const m = managerOf(s, t);
  const f = fin(s, t.id);
  const c = titles(s)[t.id] || { ks: 0, regular: 0, ksYears: [], regYears: [] };
  const stadium = getStadium(t.stadium);
  const mine = t.id === s.userTeamId;
  const players = t.roster.map(id => s.players[id]).filter(p => p && !p.retired);
  const first = players.filter(p => p.squad === '1군');
  const topHit = first.filter(p => !p.isPitcher && s.seasonStats[p.id]?.bat?.pa >= 20).sort((a, b) => ops(s.seasonStats[b.id].bat) - ops(s.seasonStats[a.id].bat)).slice(0, 5);
  const topPit = first.filter(p => p.isPitcher && s.seasonStats[p.id]?.pit?.outs >= 15).sort((a, b) => era(s.seasonStats[a.id].pit) - era(s.seasonStats[b.id].pit)).slice(0, 5);
  const best = players.slice().sort((a, b) => b.ovr - a.ovr).slice(0, 8);
  const recent = Object.values(s.results).filter(g => g.home === t.id || g.away === t.id).slice(-10).reverse();
  const past = (s.history?.seasons || []).slice(-10).reverse().map(h => { const i = h.standings.findIndex(x => x.teamId === t.id); const x = h.standings[i]; return x ? [h.year, `${i + 1}위`, `${x.w}승 ${x.l}패 ${x.t}무`, h.champion === t.id ? '<span class="tag hof">우승</span>' : (h.postseason || []).some(se => se.high === t.id || se.low === t.id) ? '포스트시즌' : '-'] : null; }).filter(Boolean);
  return `<section class="card">
    <div class="row between wrap"><h2>${teamChip(t, false)} ${mine ? '<span class="tag info">우리 구단</span>' : ''}</h2>
      <div class="row gap-sm"><a class="btn small" href="#/roster/${esc(t.id)}">선수단</a><a class="btn small" href="#/schedule/${esc(t.id)}">일정</a>${mine ? '' : `<a class="btn small" href="#/analysis/opponent/${esc(t.id)}">상대 분석</a>`}</div></div>
    <div class="kpis">
      <div class="kpi"><span>순위</span><b>${r ? `${r.rank}위` : '-'}</b><small>${r ? `${r.w}승 ${r.l}패 ${r.t}무 · ${fmt3(r.pct)}` : ''}</small></div>
      <div class="kpi"><span>득실</span><b>${t.record.rs - t.record.ra >= 0 ? '+' : ''}${t.record.rs - t.record.ra}</b><small>${t.record.rs}득점 ${t.record.ra}실점</small></div>
      <div class="kpi"><span>팀 타율 · OPS</span><b>${o.bat.ab ? fmt3(o.avg) : '-'}</b><small>OPS ${o.bat.ab ? fmt3(o.ops) : '-'}</small></div>
      <div class="kpi"><span>팀 ERA</span><b>${o.pit.outs ? fmt2(o.era) : '-'}</b><small>WHIP ${o.pit.outs ? fmt2(o.whip) : '-'}</small></div>
      <div class="kpi"><span>연봉 총액</span><b>${money(f.payroll)}</b><small>예산 ${money(f.budget)}</small></div>
      <div class="kpi"><span>우승</span><b>${c.ks}회</b><small>정규시즌 1위 ${c.regular}회</small></div>
    </div>
    <p class="muted small">감독 ${m ? `<b>${esc(m.name)}</b>` : '공석'} · 홈구장 ${esc(stadium.name)}${stadium.dome ? '(돔)' : ''} · 수용 ${stadium.capacity.toLocaleString()}명${t.club ? ` · 구단주 성향 ${esc(OWNER_TYPES[t.club.owner.type]?.label || t.club.owner.type)} · 인기도 ${Math.round(t.club.popularity)}` : ''}${c.ksYears.length ? ` · 우승 연도 ${c.ksYears.join(', ')}` : ''}</p>
  </section>
  <div class="grid2">
    <section class="card"><h3>주요 타자 (OPS)</h3>${topHit.length ? table(['선수', '포지션', '타율', 'OPS', '홈런'], topHit.map(p => { const b = s.seasonStats[p.id].bat; return [playerLink(p), esc(POS_KO[p.pos] || p.pos), fmt3(avg(b)), fmt3(ops(b)), b.hr]; }), 'compact num-tbl') : empty('기록 부족(20타석 이상)')}</section>
    <section class="card"><h3>주요 투수 (ERA)</h3>${topPit.length ? table(['선수', '이닝', 'ERA', '승-패', '세·홀'], topPit.map(p => { const q = s.seasonStats[p.id].pit; return [playerLink(p), ipString(q.outs), fmt2(era(q)), `${q.w}-${q.l}`, `${q.sv}·${q.hld}`]; }), 'compact num-tbl') : empty('기록 부족(5이닝 이상)')}</section>
    <section class="card"><h3>핵심 전력 (능력 상위)</h3>${table(['선수', '포지션', '나이', '능력', '잠재력(스카우트)'], best.map(p => [playerLink(p), esc(p.pos), p.age, Math.round(p.ovr), potCell(s, p)]), 'compact')}</section>
    <section class="card"><h3>최근 10경기</h3>${recent.length ? table(['날짜', '상대', '결과'], recent.map(g => { const home = g.home === t.id; const my = home ? g.hs : g.as, op = home ? g.as : g.hs; return [esc(g.date || ''), `${home ? 'vs' : '@'} ${teamChip(getTeam(s, home ? g.away : g.home))}`, `<a href="#/game/${esc(g.id)}"><b class="${my > op ? 'pos' : my < op ? 'neg' : ''}">${my > op ? '승' : my < op ? '패' : '무'}</b> ${my}:${op}</a>`]; }), 'compact') : empty('올 시즌 경기가 없습니다.')}</section>
  </div>
  <section class="card"><h3>최근 시즌 성적</h3>${past.length ? table(['연도', '순위', '성적', '포스트시즌'], past, 'compact') : empty('완료된 시즌이 없습니다.')}<p><a href="#/history/teams">구단별 우승 기록</a></p></section>`;
}

export function render(s, view, params) {
  return view === 'team' ? teamView(s, params) : listView(s);
}
