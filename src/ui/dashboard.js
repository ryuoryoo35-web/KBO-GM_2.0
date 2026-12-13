// 메인 대시보드: 진행 버튼, 다음 경기, 팀 지표, 순위 요약, 최근 경기, 뉴스
import { esc, teamChip, playerLink, toast } from './dom.js';
import { userTeam, getTeam } from '../core/game-state.js';
import { standings, nextUserGame } from '../core/season.js';
import { dateLabel } from '../core/calendar.js';
import { store, advance, advanceToEnd, nextSeason, advanceOffseason } from './store.js';
import { teamStats } from '../core/season.js';
import { fmt3, fmt2, avg, era, ops } from '../core/stats.js';
import { emptyBatStats, emptyPitStats } from '../engines/player.js';
import { addInto } from '../core/stats.js';
import { daysLeft } from '../engines/injury.js';
import { isDraftDue } from '../engines/draft.js';
import { userFinishDraftAuto } from '../core/youth.js';
import { ruleValue } from '../data/league-rules.js';
import { act as actRun } from './store.js';

function draftBanner(s) {
  if (s.phase !== 'regular' || !isDraftDue(s)) return '';
  const live = s.draft.status === 'live';
  return `<div class="card"><b>${s.draft.year} 신인 드래프트 일자입니다.</b> ${live ? '드래프트가 진행 중입니다.' : '드래프트를 마쳐야 경기를 진행할 수 있습니다.'}
    <div class="actions" style="margin-top:6px"><a class="btn primary" href="#/draft/${live ? 'live' : 'main'}">드래프트 화면으로</a><button class="btn ghost" data-act="autoDraft">AI에게 위임하고 자동 진행</button></div></div>`;
}

function controls(s) {
  if (s.phase === 'regular') {
    const left = s.schedule.length - s.dayIndex;
    return `${draftBanner(s)}<div class="actions">
      <button class="btn primary" data-act="day">다음 경기일 진행</button>
      <button class="btn" data-act="week">7일 진행</button>
      <button class="btn" data-act="month">30일 진행</button>
      <button class="btn ghost" data-act="end">정규시즌 끝까지 (${left}일)</button>
    </div>`;
  }
  if (s.phase === 'postseason') {
    return `<div class="actions"><button class="btn primary" data-act="day">포스트시즌 다음 경기</button><button class="btn ghost" data-act="end">우승팀 결정까지</button></div>`;
  }
  const off = s.offseason, m = s.market;
  if (off && !off.done) {
    const pend = (m.renewals || []).filter(id => m.negotiations[id]?.status === 'open').length;
    const props = (m.proposals || []).filter(x => x.status === 'open').length;
    return `<div class="actions">
      <button class="btn primary" data-act="off1">오프시즌 1일 진행</button>
      <button class="btn" data-act="off7">7일 진행</button>
      <button class="btn ghost" data-act="offEnd">시장 마감까지</button>
      <a class="btn" href="#/front/fa">FA 시장</a><a class="btn" href="#/front/contracts">계약 현황</a>
    </div>
    <p class="small">이적 시장 ${m.day}/${off.days}일차 · 남은 FA ${m.fa.length}명 · 외국인 후보 ${m.foreignPool.filter(id => !s.players[id]?.teamId).length}명 · 연봉 협상 대기 <b>${pend}명</b>${props ? ` · <a href="#/front/trade">트레이드 제안 ${props}건</a>` : ''}</p>
    <p class="muted small">시장이 마감될 때까지 연봉 협상을 끝내지 못한 선수는 연봉 조정(구단·선수 제시액의 중간값, 게임 규칙)으로 계약됩니다. 외국인 재계약을 결정하지 않으면 계약이 종료됩니다.</p>`;
  }
  return `<div class="actions"><button class="btn primary" data-act="next">${s.year + 1} 시즌 시작</button><a class="btn" href="#/front/log">이번 오프시즌 이적 기록</a></div>
    <p class="muted small">다음 시즌으로 넘어가면 새 일정·드래프트 준비(얼리 드래프트 신청 등)가 반영됩니다. 성장·노화·은퇴, 신인 입단, 이적 시장은 오프시즌에 이미 처리되었습니다.${s.teams.find(t => t.id === s.userTeamId).roster.length > ruleValue(s.rules.rosterMax) ? ` <b class="neg">소속선수가 보유 한도(${ruleValue(s.rules.rosterMax)}명)를 넘습니다. 시즌 시작 전에 정리하지 않으면 가치가 낮은 선수부터 자동으로 웨이버 공시됩니다.</b>` : ''}</p>`;
}

function teamSummary(s, t) {
  // 시즌 중 이적한 선수의 기록은 구단별 구간으로 나누어 합산 (teamStats)
  const ts = teamStats(s)[t.id];
  const bat = ts.bat, pit = ts.pit;
  const rows = standings(s);
  const me = rows.find(r => r.team.id === t.id);
  const g = t.record.w + t.record.l + t.record.t;
  return `<div class="kpis">
    <div class="kpi"><span>순위</span><b>${me.rank}위</b><small>${me.gb ? `${me.gb} 게임차` : '선두'}</small></div>
    <div class="kpi"><span>승률</span><b>${fmt3(me.pct)}</b><small>${t.record.w}-${t.record.l}-${t.record.t}</small></div>
    <div class="kpi"><span>득실</span><b class="${t.record.rs - t.record.ra >= 0 ? 'pos' : 'neg'}">${t.record.rs - t.record.ra >= 0 ? '+' : ''}${t.record.rs - t.record.ra}</b><small>${t.record.rs}득 ${t.record.ra}실</small></div>
    <div class="kpi"><span>팀 타율</span><b>${fmt3(avg(bat))}</b><small>OPS ${fmt3(ops(bat))}</small></div>
    <div class="kpi"><span>팀 ERA</span><b>${g ? fmt2(era(pit)) : '-'}</b><small>${pit.so}탈삼진</small></div>
    <div class="kpi"><span>연속</span><b>${t.record.streak > 0 ? `${t.record.streak}연승` : t.record.streak < 0 ? `${-t.record.streak}연패` : '-'}</b><small>최근10 ${t.record.last10.filter(x => x === 'W').length}승</small></div>
  </div>`;
}

function nextGameCard(s, t) {
  if (s.phase === 'postseason') {
    const ps = s.postseason;
    const cur = ps.series[ps.round];
    const inIt = cur.high === t.id || cur.low === t.id;
    return `<div class="card"><h3>포스트시즌 · ${esc(cur.name)}</h3>
      <p>${teamChip(getTeam(s, cur.high))} ${cur.highWins} : ${cur.lowWins} ${cur.low ? teamChip(getTeam(s, cur.low)) : '미정'}</p>
      <p class="muted">${inIt ? '우리 팀이 출전 중입니다.' : s.postseason.seeds.includes(t.id) ? '시리즈 결과를 기다립니다.' : '우리 팀은 포스트시즌에 진출하지 못했습니다.'}</p>
      <a href="#/standings" class="btn small">대진표 보기</a></div>`;
  }
  if (s.phase === 'offseason') {
    const h = s.history.seasons[s.history.seasons.length - 1];
    return `<div class="card"><h3>${h.year} 시즌 종료</h3><p>우승: ${teamChip(getTeam(s, h.champion), false)}</p>
      <p>MVP: ${playerLink(s.players[h.awards.mvp])} · 신인왕: ${playerLink(s.players[h.awards.roy])}</p><a href="#/history" class="btn small">시즌 결산 보기</a></div>`;
  }
  const g = nextUserGame(s);
  if (!g) return '';
  const home = g.home === t.id;
  const opp = getTeam(s, home ? g.away : g.home);
  return `<div class="card"><h3>다음 경기</h3>
    <p class="big">${dateLabel(g.date)} · ${home ? '홈' : '원정'} vs ${teamChip(opp, false)}</p>
    <p class="muted">상대 전적 ${headToHead(s, t.id, opp.id)}</p></div>`;
}

function headToHead(s, a, b) {
  let w = 0, l = 0, d = 0;
  for (const g of Object.values(s.results)) {
    if (!((g.home === a && g.away === b) || (g.home === b && g.away === a))) continue;
    const my = g.home === a ? g.hs : g.as, op = g.home === a ? g.as : g.hs;
    if (my > op) w++; else if (my < op) l++; else d++;
  }
  return `${w}승 ${l}패 ${d}무`;
}

function recentGames(s, t) {
  const list = Object.values(s.results).filter(g => g.home === t.id || g.away === t.id).slice(-6).reverse();
  if (!list.length) return '<p class="muted">아직 경기가 없습니다.</p>';
  return `<ul class="list">${list.map(g => {
    const home = g.home === t.id;
    const my = home ? g.hs : g.as, op = home ? g.as : g.hs;
    const res = my > op ? '<b class="pos">승</b>' : my < op ? '<b class="neg">패</b>' : '<b>무</b>';
    return `<li><a href="#/game/${esc(g.id)}">${res} ${my}:${op} ${home ? 'vs' : '@'} ${teamChip(getTeam(s, home ? g.away : g.home))} <small class="muted">${dateLabel(g.date)}</small></a></li>`;
  }).join('')}</ul>`;
}

function miniStandings(s, t) {
  return `<table class="tbl compact"><thead><tr><th>#</th><th>팀</th><th>승</th><th>패</th><th>무</th><th>승률</th><th>차</th></tr></thead><tbody>
    ${standings(s).map(r => `<tr class="${r.team.id === t.id ? 'me' : ''}"><td>${r.rank}</td><td>${teamChip(r.team)}</td><td>${r.w}</td><td>${r.l}</td><td>${r.t}</td><td>${fmt3(r.pct)}</td><td>${r.gb || '-'}</td></tr>`).join('')}
  </tbody></table>`;
}

export function render(s) {
  const t = userTeam(s);
  const news = s.news.slice(0, 12);
  const injured = t.roster.map(id => s.players[id]).filter(p => p.injury);
  return `
  <section class="card">${controls(s)}<div id="progress" class="muted small"></div></section>
  ${teamSummary(s, t)}
  <div class="grid2">
    ${nextGameCard(s, t)}
    <div class="card"><h3>최근 경기</h3>${recentGames(s, t)}</div>
  </div>
  <div class="grid2">
    <div class="card"><h3>리그 순위</h3>${miniStandings(s, t)}</div>
    <div class="card"><h3>뉴스</h3><ul class="list news">${news.map(n => `<li><small class="muted">${esc(n.date ? (/^\d{4}-\d{2}-\d{2}$/.test(n.date) ? dateLabel(n.date) : n.date) : '')}</small> ${esc(n.text)}</li>`).join('') || '<li class="muted">소식 없음</li>'}</ul>
      ${injured.length ? `<h4>부상자</h4><ul class="list">${injured.map(p => `<li>${playerLink(p)} · ${esc(p.injury.name)} (${esc(p.injury.phase || "치료")}, ${daysLeft(p.injury)}일)</li>`).join('')}</ul>` : ''}
    </div>
  </div>`;
}

export function bind(root, s) {
  root.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', async () => {
    const act = b.dataset.act;
    root.querySelectorAll('[data-act]').forEach(x => (x.disabled = true));
    const prog = root.querySelector('#progress');
    const onProgress = (i, n) => { if (prog) prog.textContent = `진행 중… ${i}/${n}`; };
    try {
      if (act === 'day') {
        const before = s.phase;
        const res = await advance(1);
        const mine = res[0]?.results?.find(g => g.home === s.userTeamId || g.away === s.userTeamId);
        if (mine) toast(`경기 종료 — ${getTeam(s, mine.away).short} ${mine.as} : ${mine.hs} ${getTeam(s, mine.home).short}`);
        else if (before === 'postseason' && res[0]) toast(res[0].msg);
      } else if (act === 'week') await advance(7, { onProgress });
      else if (act === 'month') await advance(30, { onProgress });
      else if (act === 'end') await advanceToEnd({ onProgress });
      else if (act === 'next') { nextSeason(); toast(`${store.state.year} 시즌을 시작합니다.`); }
      else if (act === 'off1') advanceOffseason(1);
      else if (act === 'off7') advanceOffseason(7);
      else if (act === 'offEnd') { advanceOffseason(Infinity); toast('이적 시장이 마감되었습니다.'); }
      if (store.notice === 'draft') { store.notice = null; toast('신인 드래프트 일자입니다. 드래프트를 진행하세요.', 4000); }
    } catch (e) { console.error(e); toast(`오류: ${e.message}`, 5000); root.querySelectorAll('[data-act]').forEach(x => (x.disabled = false)); }
  }));
}
