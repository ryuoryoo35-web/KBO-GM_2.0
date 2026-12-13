// 경기 일정 · 박스스코어 · 문자 중계(재생)
import { esc, teamChip, playerLink, table } from './dom.js';
import { getTeam } from '../core/game-state.js';
import { dateLabel, monthOf } from '../core/calendar.js';
import { ipString, fmt3, avg } from '../core/stats.js';
import { weatherText } from '../engines/match.js';
import { POS_KO } from '../engines/player.js';

function scheduleView(s, params) {
  const teamId = params[0] && getTeam(s, params[0]) ? params[0] : s.userTeamId;
  const months = [...new Set(s.schedule.map(d => monthOf(d.date)))];
  const curMonth = s.schedule[Math.min(s.dayIndex, s.schedule.length - 1)] ? monthOf(s.schedule[Math.min(s.dayIndex, s.schedule.length - 1)].date) : months[0];
  const month = Number(params[1]) || curMonth;
  const rows = [];
  for (const d of s.schedule) {
    if (monthOf(d.date) !== month) continue;
    const g = d.games.find(x => x.home === teamId || x.away === teamId);
    if (!g) continue;
    const home = g.home === teamId;
    const opp = getTeam(s, home ? g.away : g.home);
    const res = s.results[g.id];
    let cell = '<span class="muted">예정</span>';
    if (res) {
      const my = home ? res.hs : res.as, op = home ? res.as : res.hs;
      cell = `<a href="#/game/${esc(g.id)}">${my > op ? '<b class="pos">승</b>' : my < op ? '<b class="neg">패</b>' : '<b>무</b>'} ${my}:${op}${res.innings > 9 ? ` (${res.innings}회)` : ''}</a>`;
    }
    const wp = res ? [res.wp, res.lp, res.sv].map((id, i) => (id ? `${['승', '패', '세'][i]} ${playerLink(s.players[id])}` : '')).filter(Boolean).join(' · ') : '';
    rows.push([dateLabel(d.date), home ? '홈' : '원정', teamChip(opp, false), cell, wp]);
  }
  return `<section class="card">
    <div class="row between wrap"><h2>경기 일정</h2>
      <select id="schTeam">${s.teams.map(x => `<option value="${esc(x.id)}" ${x.id === teamId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
    <div class="tabs">${months.map(m => `<a href="#/schedule/${esc(teamId)}/${m}" class="${m === month ? 'on' : ''}">${m}월</a>`).join('')}</div>
    ${table(['날짜', '구분', '상대', '결과', '투수'], rows)}
  </section>
  ${s.postseason ? `<section class="card"><h3>포스트시즌 경기</h3>${table(['시리즈', '경기', '결과'], s.postseason.series.flatMap(se => se.games.map((g, i) => [esc(se.name), `${i + 1}차전`, `<a href="#/game/${esc(g.id)}">${teamChip(getTeam(s, g.away))} ${g.as} : ${g.hs} ${teamChip(getTeam(s, g.home))}</a>`])))}</section>` : ''}`;
}

function lineScore(s, box) {
  const n = Math.max(9, box.away.line.length, box.home.line.length);
  const cells = side => Array.from({ length: n }, (_, i) => (i < side.line.length ? side.line[i] : side === box.home && i === side.line.length && i < box.away.line.length ? 'X' : ''));
  const head = ['팀', ...Array.from({ length: n }, (_, i) => i + 1), 'R', 'H', 'E'];
  return table(head, [
    [teamChip(getTeam(s, box.away.teamId)), ...cells(box.away), `<b>${box.away.runs}</b>`, box.away.hits, box.away.errors],
    [teamChip(getTeam(s, box.home.teamId)), ...cells(box.home), `<b>${box.home.runs}</b>`, box.home.hits, box.home.errors]
  ], 'linescore num-tbl');
}

function batterTable(s, side) {
  const rows = side.batters.map(l => [l.ph || l.pr ? '' : l.order, (l.ph ? '<small class="muted">대타</small> ' : l.pr ? '<small class="muted">대주자</small> ' : '') + playerLink(s.players[l.id]), POS_KO[l.pos] || l.pos, l.pa, l.ab, l.r, l.h, l.d2, l.d3, l.hr, l.rbi, l.bb, l.so, l.sb, fmt3(avg(seasonOf(s, l.id)))]);
  const sum = k => side.batters.reduce((a, l) => a + l[k], 0);
  rows.push(['', `<b>합계</b> <span class="muted small">잔루 ${side.lob ?? '-'}</span>`, '', sum('pa'), sum('ab'), sum('r'), sum('h'), sum('d2'), sum('d3'), sum('hr'), sum('rbi'), sum('bb'), sum('so'), sum('sb'), '']);
  return table(['#', '타자', '포지션', '타석', '타수', '득점', '안타', '2루타', '3루타', '홈런', '타점', '볼넷', '삼진', '도루', '시즌타율'], rows, 'num-tbl');
}
const seasonOf = (s, id) => s.seasonStats[id]?.bat || { ab: 0, h: 0 };

function pitcherTable(s, side) {
  return table(['투수', '결과', '이닝', '타자', '투구', '피안타', '실점', '자책', '볼넷', '삼진', '피홈런', '폭투'],
    side.pitchers.map(p => [playerLink(s.players[p.id]), [p.w && '승', p.l && '패', p.sv && '세', p.hld && '홀', p.bs && '블론'].filter(Boolean).join(' '), ipString(p.outs), p.bf, p.pitches, p.h, p.r, p.er, p.bb, p.so, p.hr, p.wp || 0]), 'num-tbl');
}

const RES_KO = { kl: '루킹 삼진', ks: '헛스윙 삼진', bb: '볼넷', ibb: '고의4구', hbp: '사구', sh: '희생번트', sf: '희생플라이', fc: '야수선택', '1b': '안타', '2b': '2루타', '3b': '3루타', hr: '홈런', roe: '실책 출루', gidp: '병살타', go: '땅볼 아웃', fo: '뜬공 아웃', lo: '직선타 아웃', po: '내야 뜬공', interrupted: '타석 중 이닝 종료' };
const MID_KO = { SB: '도루', CS: '도루사', PK: '견제사', WP: '폭투', PB: '포일', OOB: '주루사', PR: '대주자' };
const HNR_KO = { advance: '히트앤런 진루', hit: '히트앤런 안타', doubled: '히트앤런 귀루 실패', ksCs: '히트앤런 삼진·도루사', cs: '히트앤런 도루사', sb: '히트앤런 주자 진루', foul: '히트앤런 파울', other: '히트앤런' };
const BB_KO = { gb: '땅볼', ld: '라인드라이브', fb: '뜬공', pu: '팝플라이' };
const basesTxt = b => { const on = [0, 1, 2].filter(i => b[i]).map(i => i + 1); return on.length === 3 ? '만루' : on.length ? on.join('·') + '루' : '-'; };

/** 타석별 기록 (투구 순서·타구 속도·발사각·비거리) — 내 팀 경기만 저장 */
function paLog(s, box) {
  if (!box.pas || !box.pas.length) return '';
  const name = id => esc(s.players[id]?.name || '?');
  const rows = box.pas.map(pa => [
    `${pa.inn}${pa.top ? '초' : '말'}`, name(pa.bat), name(pa.pit), `${pa.outs}아웃 ${basesTxt(pa.bases)}`,
    `<code>${esc(pa.seq || '')}</code>`,
    esc(RES_KO[pa.res] || pa.res) + (pa.hnr ? ` <span class="tag">${esc(HNR_KO[pa.hnr] || '히트앤런')}</span>` : '') + ((pa.mid || []).length ? ` <span class="muted small">(${pa.mid.map(m => MID_KO[m.type] || m.type).join(', ')})</span>` : ''),
    pa.bb ? `${BB_KO[pa.bb.type] || pa.bb.type} ${pa.bb.ev}km/h · ${pa.bb.la}° · ${pa.bb.dist ? pa.bb.dist + 'm' : '-'}` : '',
    `${pa.after.score[0]}:${pa.after.score[1]}`
  ]);
  return `<section class="card"><h3>타석별 기록</h3>
    <p class="muted small">투구: B 볼 · C 루킹 스트라이크 · S 헛스윙 · F 파울 · X 인플레이 · H 사구. 타구 정보는 타구 속도 · 발사각 · 비거리.</p>
    <details><summary>${box.pas.length}타석 펼치기</summary>${table(['이닝', '타자', '투수', '상황', '투구', '결과', '타구', '점수'], rows, 'num-tbl')}</details></section>`;
}

function gameView(s, params) {
  const box = s.boxes[params[0]];
  if (!box) return '<div class="card">경기 기록이 없습니다. (지난 시즌 경기 기록은 시즌 종료 후 정리됩니다)</div>';
  const away = getTeam(s, box.away.teamId), home = getTeam(s, box.home.teamId);
  const hasLog = box.log && box.log.length;
  return `<section class="card">
    <h2>${box.postseason ? `${esc(box.postseason)} ${box.gameNo}차전 · ` : ''}${teamChip(away, false)} ${box.away.runs} : ${box.home.runs} ${teamChip(home, false)}</h2>
    <p class="muted">${box.postseason ? '' : esc(dateLabel(box.date)) + ' · '}${esc(box.stadium)} · ${esc(weatherText(box.weather))}${box.tie ? ' · 무승부' : ''}${box.innings > 9 ? ` · 연장 ${box.innings}회` : ''}</p>
    ${lineScore(s, box)}
  </section>
  ${hasLog ? `<section class="card"><div class="row between wrap"><h3>문자 중계</h3>
      <div class="row"><button class="btn small" id="replayBtn">처음부터 재생</button><button class="btn small ghost" id="showAll">전체 보기</button></div></div>
      <div id="scoreboard" class="scoreboard"></div>
      <ol id="pbp" class="pbp">${box.log.map(e => `<li>${pbpLine(e)}</li>`).join('')}</ol>
      <p class="muted small">경기 중 작전 지시(대타·번트·투수 교체 직접 지휘)는 6단계(감독·전술)에서 추가됩니다.</p></section>` : ''}
  ${paLog(s, box)}
  <div class="grid2">
    <section class="card"><h3>${teamChip(away)} 타자</h3>${batterTable(s, box.away)}<h3>${teamChip(away)} 투수</h3>${pitcherTable(s, box.away)}</section>
    <section class="card"><h3>${teamChip(home)} 타자</h3>${batterTable(s, box.home)}<h3>${teamChip(home)} 투수</h3>${pitcherTable(s, box.home)}</section>
  </div>`;
}

const pbpLine = e => `<span class="inn">${e.inning}회${e.top ? '초' : '말'}</span> ${esc(e.text)} <span class="muted small">${e.score[0]}:${e.score[1]} · ${e.outs}아웃</span>`;
const basesSvg = mask => `<svg viewBox="0 0 48 34" class="bases" aria-label="주자">
  <rect x="30" y="14" width="10" height="10" transform="rotate(45 35 19)" class="${mask & 1 ? 'on' : ''}"/>
  <rect x="19" y="3" width="10" height="10" transform="rotate(45 24 8)" class="${mask & 2 ? 'on' : ''}"/>
  <rect x="8" y="14" width="10" height="10" transform="rotate(45 13 19)" class="${mask & 4 ? 'on' : ''}"/></svg>`;

export function render(s, view, params) {
  return view === 'game' ? gameView(s, params) : scheduleView(s, params);
}

export function bind(root, s, view, params) {
  const sel = root.querySelector('#schTeam');
  if (sel) sel.addEventListener('change', () => { location.hash = `#/schedule/${sel.value}`; });
  if (view !== 'game') return;
  const box = s.boxes[params[0]];
  const btn = root.querySelector('#replayBtn');
  if (!btn || !box) return;
  const list = root.querySelector('#pbp');
  const sb = root.querySelector('#scoreboard');
  const away = getTeam(s, box.away.teamId), home = getTeam(s, box.home.teamId);
  let timer = null;
  const show = i => {
    const e = box.log[i];
    list.innerHTML = box.log.slice(0, i + 1).map(x => `<li>${pbpLine(x)}</li>`).reverse().join('');
    sb.innerHTML = `<div class="sb-score">${teamChip(away)} <b>${e.score[0]}</b> : <b>${e.score[1]}</b> ${teamChip(home)}</div><div class="sb-state">${e.inning}회${e.top ? '초' : '말'} · ${e.outs}아웃 ${basesSvg(e.bases)}</div>`;
  };
  btn.addEventListener('click', () => {
    clearInterval(timer);
    let i = 0;
    show(0);
    timer = setInterval(() => { i += 1; if (i >= box.log.length || !document.body.contains(list)) { clearInterval(timer); return; } show(i); }, 450);
  });
  root.querySelector('#showAll').addEventListener('click', () => { clearInterval(timer); show(box.log.length - 1); });
}
