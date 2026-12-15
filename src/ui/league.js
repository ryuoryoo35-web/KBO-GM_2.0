// 리그 순위 · 포스트시즌 대진 · 개인 기록 순위 · 리그 평균
import { esc, teamChip, teamLink, playerLink, table, empty } from './dom.js';
import { getTeam } from '../core/game-state.js';
import { valueScore, leagueContext } from '../core/season.js';
import { cStandings as standings, cLeaders as leaders, cTeamStats as teamStats, cached } from './cache.js';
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

function postseasonView(s) {
  const ps = s.postseason;
  if (!ps) {
    const last = (s.history?.seasons || []).at(-1);
    const st = standings(s);
    return `<section class="card"><h2>포스트시즌</h2>${empty(s.phase === 'regular' ? '정규시즌이 진행 중입니다.' : '포스트시즌 기록이 없습니다.', s.phase === 'regular' ? `<p>정규시즌 1~5위가 진출합니다. 현재 기준 진출권: ${st.slice(0, 5).map(r => teamChip(r.team)).join(' ')}</p>` : '')}</section>
      ${last?.postseason ? `<section class="card"><h3>${last.year} 포스트시즌 결과</h3>${table(['시리즈', '상위 시드', '하위 시드', '결과'], last.postseason.map(x => [esc(x.name), teamChip(getTeam(s, x.high)), x.low ? teamChip(getTeam(s, x.low)) : '-', `${x.highWins} : ${x.lowWins}`]))}${last.champion ? `<p>우승: ${teamLink(getTeam(s, last.champion), false)}</p>` : ''}<p><a href="#/history/yearly">연도별 기록실</a></p></section>` : ''}`;
  }
  const games = ps.series.map(se => `<section class="card"><h3>${esc(se.name)} <small class="muted">${teamChip(getTeam(s, se.high))} ${se.highWins} : ${se.lowWins} ${se.low ? teamChip(getTeam(s, se.low)) : '대기'}</small></h3>
    ${se.games.length ? table(['경기', '원정', '점수', '홈', ''], se.games.map((g, i) => [`${i + 1}차전`, teamChip(getTeam(s, g.away)), `${g.as} : ${g.hs}`, teamChip(getTeam(s, g.home)), `<a href="#/game/${esc(g.id)}">기록</a>`]), 'compact') : '<p class="muted">아직 경기가 없습니다.</p>'}</section>`).join('');
  return `${bracket(s)}${games}<p class="muted small">와일드카드 결정전은 4위가 1승을 안고 시작합니다. 상위 시드가 1·2·5(·6·7)차전 홈 경기를 치릅니다.</p>`;
}

/** 수상 경쟁(현재 기준): 시즌 종료 시 실제 시상과 같은 가치 점수(valueScore)로 정렬. 확정 수상이 아니다 */
function awardRace(s) {
  return cached(s, 'awardRace', () => {
    const lg = leagueContext(s);
    const ids = Object.keys(s.seasonStats).filter(id => s.players[id]);
    const scored = ids.map(id => ({ id, v: valueScore(s, id, lg) })).sort((a, b) => b.v - a.v);
    return { mvp: scored.slice(0, 5), roy: scored.filter(x => s.players[x.id].rookieYear === s.year).slice(0, 5) };
  });
}
function raceCard(s) {
  if (!Object.keys(s.seasonStats).length) return '';
  const R = awardRace(s);
  const line = x => { const p = s.players[x.id]; const st = s.seasonStats[x.id]; return `<li>${playerLink(p)} ${teamChip(getTeam(s, p.teamId))} <small class="muted">${p.isPitcher ? `${ipString(st.pit.outs)}이닝 ERA ${fmt2(era(st.pit))}` : `OPS ${fmt3(ops(st.bat))} · ${st.bat.hr}홈런`}</small></li>`; };
  return `<section class="card"><h3>수상 경쟁 (현재 기준)</h3><p class="muted small">시즌 종료 때 MVP·신인왕을 고르는 것과 같은 계산(리그 대비 득점 기여 추정)으로 지금 순위를 보여줍니다. 확정 결과가 아닙니다.</p>
    <div class="grid2"><div><h4>MVP</h4><ol>${R.mvp.map(line).join('') || '<li class="muted">-</li>'}</ol></div><div><h4>신인왕</h4><ol>${R.roy.map(line).join('') || '<li class="muted">신인 자격 선수 기록 없음</li>'}</ol></div></div></section>`;
}

function standingsView(s) {
  const rows = standings(s).map(r => [r.rank, teamLink(r.team, false), r.g, r.w, r.l, r.t, fmt3(r.pct), r.gb || '-', r.rs, r.ra, `${r.rs - r.ra >= 0 ? '+' : ''}${r.rs - r.ra}`,
    r.streak > 0 ? `${r.streak}연승` : r.streak < 0 ? `${-r.streak}연패` : '-', `${r.last10.filter(x => x === 'W').length}-${r.last10.filter(x => x === 'L').length}-${r.last10.filter(x => x === 'T').length}`]);
  return `${s.postseason ? bracket(s) : ''}<section class="card"><h2>${s.year} 정규시즌 순위</h2>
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
  const TS = teamStats(s);
  const teamRows = s.teams.map(t => {
    const o = TS[t.id];
    return [teamLink(t, false), o.g, fmt3(o.avg), fmt3(o.obp), fmt3(o.slg), fmt3(o.ops), o.bat.hr, o.bat.sb, o.g ? (o.lob / o.g).toFixed(1) : '-', o.e, fmt2(o.era), fmt2(o.whip), o.pit.so, o.pit.sv, o.pit.hld, o.pit.bs];
  });
  return `<section class="card"><h2>개인 기록 순위</h2>
    <p class="muted small">타율·출루율·장타율·OPS는 규정타석(팀 경기 × 3.1), 평균자책은 규정이닝(팀 경기 × 1) 이상.</p>
    <div class="leaders">${CATS.map(box).join('')}</div></section>
  ${raceCard(s)}
  <section class="card"><h3>팀 기록</h3>${table(['팀', '경기', '타율', '출루율', '장타율', 'OPS', '홈런', '도루', '경기당 잔루', '실책', 'ERA', 'WHIP', '탈삼진', '세이브', '홀드', '블론'], teamRows, 'num-tbl')}</section>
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
  return view === 'stats' ? statsView(s) : view === 'postseason' ? postseasonView(s) : standingsView(s);
}
export { ipString };
