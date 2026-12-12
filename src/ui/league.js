// 리그 순위 · 포스트시즌 대진 · 개인 기록 순위 · 리그 평균
import { esc, teamChip, playerLink, table } from './dom.js';
import { getTeam } from '../core/game-state.js';
import { standings, leaders } from '../core/season.js';
import { leagueTotals } from '../core/league-report.js';
import { fmt3, fmt2, avg, obp, slg, ops, era, whip, ipString } from '../core/stats.js';

function bracket(s) {
  const ps = s.postseason;
  if (!ps) return '';
  return `<section class="card"><h3>포스트시즌 대진</h3><div class="bracket">${ps.series.map((se, i) => `
    <div class="series ${i === ps.round && !ps.champion ? 'live' : ''}">
      <h4>${esc(se.name)} <small>${se.need === 2 ? '4위 1승 어드밴티지' : `${se.need * 2 - 1}전 ${se.need}선승`}</small></h4>
      <div>${teamChip(getTeam(s, se.high))} <b>${se.highWins}</b></div>
      <div>${se.low ? teamChip(getTeam(s, se.low)) : '<span class="muted">대기</span>'} <b>${se.lowWins}</b></div>
    </div>`).join('')}</div>
    ${ps.champion ? `<p class="champ">🏆 ${s.year} 우승: ${teamChip(getTeam(s, ps.champion), false)}</p>` : ''}</section>`;
}

function standingsView(s) {
  const rows = standings(s).map(r => [r.rank, teamChip(r.team, false), r.g, r.w, r.l, r.t, fmt3(r.pct), r.gb || '-', r.rs, r.ra, `${r.rs - r.ra >= 0 ? '+' : ''}${r.rs - r.ra}`,
    r.streak > 0 ? `${r.streak}연승` : r.streak < 0 ? `${-r.streak}연패` : '-', `${r.last10.filter(x => x === 'W').length}-${r.last10.filter(x => x === 'L').length}-${r.last10.filter(x => x === 'T').length}`]);
  return `${bracket(s)}<section class="card"><h2>${s.year} 정규시즌 순위</h2>
    ${table(['순위', '팀', '경기', '승', '패', '무', '승률', '게임차', '득점', '실점', '득실', '연속', '최근10'], rows, 'num-tbl')}
    <p class="muted small">승률 = 승 ÷ (승 + 패), 무승부 제외 (KBO 방식). 정규시즌 연장은 11회까지. 1~5위가 포스트시즌에 진출합니다.</p></section>`;
}

const CATS = [
  ['avg', '타율', e => fmt3(avg(e.bat))], ['hr', '홈런', e => e.bat.hr], ['rbi', '타점', e => e.bat.rbi], ['h', '안타', e => e.bat.h],
  ['r', '득점', e => e.bat.r], ['sb', '도루', e => e.bat.sb], ['obp', '출루율', e => fmt3(obp(e.bat))], ['slg', '장타율', e => fmt3(slg(e.bat))], ['ops', 'OPS', e => fmt3(ops(e.bat))],
  ['era', '평균자책', e => fmt2(era(e.pit))], ['w', '승리', e => e.pit.w], ['so', '탈삼진', e => e.pit.so], ['sv', '세이브', e => e.pit.sv], ['hld', '홀드', e => e.pit.hld]
];

function statsView(s) {
  const L = leaders(s);
  const lt = leagueTotals(s);
  const box = ([k, label, f]) => `<div class="leader"><h4>${label}</h4><ol>${L[k].slice(0, 5).map(e => `<li>${playerLink(s.players[e.id])} ${teamChip(getTeam(s, e.teamId))} <b>${f(e)}</b></li>`).join('') || '<li class="muted">-</li>'}</ol></div>`;
  const teamRows = s.teams.map(t => {
    const b = { ab: 0, h: 0, d2: 0, d3: 0, hr: 0, bb: 0, hbp: 0, sf: 0, so: 0, sb: 0 }, p = { outs: 0, er: 0, h: 0, bb: 0, so: 0 };
    for (const x of Object.values(s.seasonStats)) if (x.teamId === t.id) { for (const k in b) b[k] += x.bat[k]; for (const k in p) p[k] += x.pit[k]; }
    return [teamChip(t, false), fmt3(avg(b)), fmt3(obp(b)), fmt3(slg(b)), b.hr, b.sb, fmt2(era(p)), fmt2(whip(p)), p.so];
  });
  return `<section class="card"><h2>개인 기록 순위</h2>
    <p class="muted small">타율·출루율·장타율·OPS는 규정타석(팀 경기 × 3.1), 평균자책은 규정이닝(팀 경기 × 1) 이상.</p>
    <div class="leaders">${CATS.map(box).join('')}</div></section>
  <section class="card"><h3>팀 기록</h3>${table(['팀', '타율', '출루율', '장타율', '홈런', '도루', 'ERA', 'WHIP', '탈삼진'], teamRows, 'num-tbl')}</section>
  <section class="card"><h3>리그 평균</h3>
    <div class="kpis">
      <div class="kpi"><span>팀당 득점</span><b>${lt.runsPerTeamGame.toFixed(2)}</b></div>
      <div class="kpi"><span>타율</span><b>${fmt3(lt.avg)}</b><small>OPS ${fmt3(lt.obp + lt.slg)}</small></div>
      <div class="kpi"><span>ERA</span><b>${fmt2(lt.era)}</b><small>WHIP ${fmt2(lt.whip)}</small></div>
      <div class="kpi"><span>삼진율</span><b>${(lt.kPct * 100).toFixed(1)}%</b><small>볼넷 ${(lt.bbPct * 100).toFixed(1)}%</small></div>
      <div class="kpi"><span>팀당 홈런</span><b>${lt.hrPerTeamGame.toFixed(2)}</b></div>
      <div class="kpi"><span>도루 성공률</span><b>${(lt.sbPct * 100).toFixed(0)}%</b><small>실책 ${lt.errPerTeamGame.toFixed(2)}/경기</small></div>
    </div></section>`;
}

export function render(s, view) {
  return view === 'stats' ? statsView(s) : standingsView(s);
}
export { ipString };
