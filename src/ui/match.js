// 경기 화면: 일정 · 경기 결과(날짜별) · 경기 전 정보 · 경기 중계(투구·타석·이닝·끝까지 재생) · 박스스코어
// 모든 값은 저장된 경기 기록(state.boxes · state.results)과 기존 엔진 함수(선발 예상·라인업 미리보기)에서 읽는다.
// 중계는 경기 엔진이 남긴 타석 기록(box.pas: 투구 순서 seq · 주자 · 아웃 · 점수 · 타구)을 그대로 재생한다.
// 엔진은 투구별 구속을 만들지 않으므로 구속은 표시하지 않는다(미구현으로 보고).
import { esc, teamChip, teamLink, playerLink, table, empty } from './dom.js';
import { icon } from './icons.js';
import { prefs, setPref } from './prefs.js';
import { cStandings, cTeamStats } from './cache.js';
import { headToHead } from './dashboard.js';
import { hand } from './pstats.js';
import { getTeam, userTeam } from '../core/game-state.js';
import { dateLabel, monthOf } from '../core/calendar.js';
import { ipString, fmt3, fmt2, avg, ops, era } from '../core/stats.js';
import { nextUserGame } from '../core/season.js';
import { userGameToday } from '../core/live-game.js';
import { autoLineup } from '../core/manager-ops.js';
import { pickStarter, buildDepth } from '../engines/ai.js';
import { weatherText } from '../engines/match.js';
import { daysLeft } from '../engines/injury.js';
import { POS_KO } from '../engines/player.js';
import { getStadium } from '../data/stadiums.js';

const ui = { cast: {} };

// ---------------- 일정 ----------------
function scheduleView(s, params) {
  const teamId = params[0] && getTeam(s, params[0]) ? params[0] : s.userTeamId;
  const months = [...new Set(s.schedule.map(d => monthOf(d.date)))];
  const curDay = s.schedule[Math.min(s.dayIndex, s.schedule.length - 1)];
  const curMonth = curDay ? monthOf(curDay.date) : months[0];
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
    } else if (teamId === s.userTeamId && d === curDay) cell = '<a href="#/pregame">오늘 경기 · 경기 전 정보</a>';
    const wp = res ? [res.wp, res.lp, res.sv].map((id, i) => (id ? `${['승', '패', '세'][i]} ${playerLink(s.players[id])}` : '')).filter(Boolean).join(' · ') : '';
    rows.push([dateLabel(d.date), home ? '홈' : '원정', teamLink(opp, false), cell, wp]);
  }
  return `<section class="card">
    <div class="row between wrap"><h2>경기 일정</h2>
      <label class="field inline"><span>구단</span><select id="schTeam">${s.teams.map(x => `<option value="${esc(x.id)}" ${x.id === teamId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label></div>
    <nav class="tabs" aria-label="월 선택">${months.map(m => `<a href="#/schedule/${esc(teamId)}/${m}" class="${m === month ? 'on' : ''}" ${m === month ? 'aria-current="page"' : ''}>${m}월</a>`).join('')}</nav>
    ${rows.length ? table(['날짜', '구분', '상대', '결과', '투수'], rows) : empty('이 달에는 경기가 없습니다.')}
  </section>
  ${s.postseason ? `<section class="card"><h3>포스트시즌 경기</h3>${psGames(s)}</section>` : ''}`;
}
const psGames = s => {
  const rows = s.postseason.series.flatMap(se => se.games.map((g, i) => [esc(se.name), `${i + 1}차전`, `<a href="#/game/${esc(g.id)}">${teamChip(getTeam(s, g.away))} ${g.as} : ${g.hs} ${teamChip(getTeam(s, g.home))}</a>`]));
  return rows.length ? table(['시리즈', '경기', '결과'], rows) : empty('아직 치른 포스트시즌 경기가 없습니다.');
};

// ---------------- 경기 결과(날짜별, 리그 전체) ----------------
function resultsView(s, params) {
  const played = s.schedule.map((d, i) => ({ d, i })).filter(x => x.d.games.some(g => s.results[g.id]));
  if (!played.length && !s.postseason) return `<section class="card"><h2>경기 결과</h2>${empty('아직 치른 경기가 없습니다.', '<p>날짜를 진행하면 리그 전체 경기 결과가 여기에 쌓입니다.</p>')}</section>`;
  let k = played.findIndex(x => String(x.i) === params[0]);
  if (k < 0) k = played.length - 1;
  const cur = played[k];
  const card = g => {
    const r = s.results[g.id];
    const a = getTeam(s, g.away), h = getTeam(s, g.home);
    const mine = g.home === s.userTeamId || g.away === s.userTeamId;
    const pit = [r.wp, r.lp, r.sv].map((id, i) => (id ? `${['승', '패', '세'][i]} ${esc(s.players[id]?.name || '?')}` : '')).filter(Boolean).join(' · ');
    return `<a class="result-card plain ${mine ? 'me' : ''}" href="#/game/${esc(g.id)}">
      <div class="rc-line"><span>${teamChip(a, false)}</span><b class="${r.as > r.hs ? 'win' : ''}">${r.as}</b></div>
      <div class="rc-line"><span>${teamChip(h, false)}</span><b class="${r.hs > r.as ? 'win' : ''}">${r.hs}</b></div>
      <small class="muted">${r.innings > 9 ? `연장 ${r.innings}회 · ` : ''}${pit || '-'}</small></a>`;
  };
  const nav = cur ? `<div class="row between wrap">
      ${k > 0 ? `<a class="btn small" href="#/results/${played[k - 1].i}">${icon('chev', 'ico flip')} 이전 경기일</a>` : '<span></span>'}
      <label class="field inline"><span>날짜</span><select id="resDay">${played.map(x => `<option value="${x.i}" ${x === cur ? 'selected' : ''}>${esc(dateLabel(x.d.date))}</option>`).join('')}</select></label>
      ${k < played.length - 1 ? `<a class="btn small" href="#/results/${played[k + 1].i}">다음 경기일 ${icon('chev')}</a>` : '<span></span>'}</div>` : '';
  return `${cur ? `<section class="card"><h2>${esc(dateLabel(cur.d.date))} 경기 결과</h2>${nav}
    <div class="result-grid">${cur.d.games.filter(g => s.results[g.id]).map(card).join('')}</div>
    <p class="muted small">경기를 누르면 박스스코어로 이동합니다. 우리 팀 경기는 테두리로 표시합니다. 중계 기록(타석별)은 우리 팀 최근 30경기만 보관합니다.</p></section>` : ''}
  ${s.postseason ? `<section class="card"><h3>포스트시즌</h3>${psGames(s)}</section>` : ''}`;
}

// ---------------- 경기 전 정보 ----------------
/** 다음 우리 경기: 정규시즌은 일정, 포스트시즌은 현재 시리즈 */
function upcoming(s) {
  const today = userGameToday(s);
  if (today) return { ...today.game, date: today.date, today: true, postseason: !!today.postseason };
  if (s.phase === 'regular') { const g = nextUserGame(s); return g ? { ...g, today: false } : null; }
  return null;
}
/** 선발 예상: 기존 pickStarter 를 복사본에 적용(실제 로테이션 순번은 바꾸지 않음) */
function probableStarter(s, t) {
  const depth = t.depth || buildDepth(t, s.players);
  const copy = { ...t, depth: { ...depth } };
  const id = pickStarter(copy, s.players, s.dayNo || 0);
  return id ? s.players[id] : null;
}
function teamForm(s, teamId, n = 10) {
  const list = Object.values(s.results).filter(g => g.home === teamId || g.away === teamId).slice(-n);
  let w = 0, l = 0, d = 0;
  for (const g of list) { const my = g.home === teamId ? g.hs : g.as, op = g.home === teamId ? g.as : g.hs; if (my > op) w++; else if (my < op) l++; else d++; }
  return { w, l, d, n: list.length };
}
function keyPlayers(s, t) {
  const roster = t.roster.map(id => s.players[id]).filter(p => p && p.squad === '1군');
  const hit = roster.filter(p => !p.isPitcher && (s.seasonStats[p.id]?.bat?.pa || 0) >= 30).sort((a, b) => ops(s.seasonStats[b.id].bat) - ops(s.seasonStats[a.id].bat)).slice(0, 3);
  const rel = roster.filter(p => p.isPitcher && (s.seasonStats[p.id]?.pit?.outs || 0) >= 30 && p.id !== t.depth?.rotation?.[0]).sort((a, b) => era(s.seasonStats[a.id].pit) - era(s.seasonStats[b.id].pit)).slice(0, 2);
  return { hit, rel };
}
const spLine = (s, p) => {
  if (!p) return '<span class="muted">미정</span>';
  const q = s.seasonStats[p.id]?.pit;
  return `${playerLink(p)} <small class="muted">${p.throws === 'L' ? '좌투' : '우투'}</small><div class="small muted">${q && q.outs ? `${q.w}승 ${q.l}패 · ERA ${fmt2(era(q))} · ${ipString(q.outs)}이닝` : '올 시즌 기록 없음'} · 피로 ${Math.round(p.fatigue || 0)}</div>`;
};

function pregameView(s) {
  const g = upcoming(s);
  if (!g) {
    const why = s.phase === 'postseason' ? (s.postseason?.champion ? '포스트시즌이 끝났습니다.' : '우리 팀은 현재 포스트시즌 시리즈에 나서지 않습니다.') : s.phase === 'regular' ? '남은 정규시즌 경기가 없습니다.' : '오프시즌에는 경기가 없습니다.';
    return `<section class="card"><h2>경기 전 정보</h2>${empty('예정된 우리 팀 경기가 없습니다.', `<p>${esc(why)}</p><p><a href="#/schedule">경기 일정</a> · <a href="#/results">경기 결과</a></p>`)}</section>`;
  }
  const away = getTeam(s, g.away), home = getTeam(s, g.home);
  const me = userTeam(s);
  const opp = g.home === me.id ? away : home;
  const st = cStandings(s);
  const rowOf = t => st.find(r => r.team.id === t.id);
  const TS = cTeamStats(s);
  const spA = probableStarter(s, away), spH = probableStarter(s, home);
  const mySp = g.home === me.id ? spH : spA, oppSp = g.home === me.id ? spA : spH;
  const stadium = getStadium(home.stadium);
  const live = s.live && s.live.gameId === g.id;
  const cmp = [
    ['순위', t => `${rowOf(t)?.rank ?? '-'}위`],
    ['성적', t => { const r = rowOf(t); return r ? `${r.w}승 ${r.l}패 ${r.t}무 (${fmt3(r.pct)})` : '-'; }],
    ['최근 10경기', t => { const f = teamForm(s, t.id); return f.n ? `${f.w}승 ${f.l}패 ${f.d}무` : '-'; }],
    ['경기당 득점', t => (TS[t.id].g ? (TS[t.id].runs / TS[t.id].g).toFixed(2) : '-')],
    ['경기당 실점', t => (TS[t.id].g ? (TS[t.id].ra / TS[t.id].g).toFixed(2) : '-')],
    ['팀 타율 · OPS', t => (TS[t.id].bat.ab ? `${fmt3(TS[t.id].avg)} · ${fmt3(TS[t.id].ops)}` : '-')],
    ['팀 ERA · WHIP', t => (TS[t.id].pit.outs ? `${fmt2(TS[t.id].era)} · ${fmt2(TS[t.id].whip)}` : '-')],
    ['실책', t => TS[t.id].e]
  ];
  const lineupCard = (t, sp) => {
    const oppHand = sp?.throws || 'R';
    const lu = (s.live && s.live.gameId === g.id) ? null : autoLineup(s, t.id, oppHand);
    if (!lu) return '<p class="muted">직접 지휘 중인 경기입니다. 라인업은 경기 작전 화면에서 확인하세요.</p>';
    const manual = t.lineupMode === 'manual' && t.lineups?.[oppHand === 'L' ? 'L' : 'R']?.length === 9;
    return `<p class="muted small">${manual && t.id === me.id ? '저장한 수동 라인업이 우선 적용됩니다(아래는 감독 AI 기준 미리보기).' : `상대 선발 ${oppHand === 'L' ? '좌완' : '우완'} 기준 감독 AI 예상.`}</p>
      <ol class="lineup">${lu.map(l => { const p = s.players[l.id]; const b = s.seasonStats[l.id]?.bat; return `<li><span class="pos-tag">${esc(POS_KO[l.pos] || l.pos)}</span> ${playerLink(p)} <small class="muted">${hand(p)} · ${b && b.pa ? `타율 ${fmt3(avg(b))} OPS ${fmt3(ops(b))}` : '기록 없음'}</small></li>`; }).join('')}</ol>`;
  };
  const kp = t => { const k = keyPlayers(s, t); return `<ul class="list">${k.hit.map(p => `<li>${playerLink(p)} <small class="muted">OPS ${fmt3(ops(s.seasonStats[p.id].bat))} · ${s.seasonStats[p.id].bat.hr}홈런</small></li>`).join('')}${k.rel.map(p => `<li>${playerLink(p)} <small class="muted">ERA ${fmt2(era(s.seasonStats[p.id].pit))} · ${ipString(s.seasonStats[p.id].pit.outs)}이닝</small></li>`).join('') || ''}</ul>${!k.hit.length && !k.rel.length ? '<p class="muted small">기준(30타석·10이닝) 이상 기록한 선수가 아직 없습니다.</p>' : ''}`; };
  const injured = t => t.roster.map(id => s.players[id]).filter(p => p && p.injury);
  return `<section class="card pregame">
    <p class="muted">${g.postseason ? '포스트시즌' : esc(dateLabel(g.date))}${g.today ? ' · <b>오늘</b>' : ''} · ${esc(stadium.name)}${stadium.dome ? ' (돔)' : ''} · 파크팩터 득점 ${stadium.runs} / 홈런 ${stadium.hr}</p>
    <div class="gc-board">
      <div class="gc-team">${teamLink(away, false)}<small class="muted">원정</small></div>
      <div class="gc-mid"><div class="gc-inning">VS</div><small class="muted">상대 전적(${esc(me.short)} 기준) ${headToHead(s, me.id, opp.id)}</small></div>
      <div class="gc-team">${teamLink(home, false)}<small class="muted">홈</small></div>
    </div>
    <div class="row wrap gap-sm" style="margin-top:12px">
      ${g.today ? `<a class="btn primary" href="#/manager/live">${icon('play')} ${live ? '지휘 이어가기' : '직접 지휘(경기 작전)'}</a><button class="btn" data-adv="day">감독 AI에게 맡기고 하루 진행</button>` : `<button class="btn primary" data-adv="nextGame">${icon('ff')} 이 경기까지 진행</button>`}
      <a class="btn ghost" href="#/manager/lineup">라인업·보직 설정</a>
    </div>
    ${g.today ? '' : '<p class="muted small">직접 지휘는 경기 당일(이 경기가 오늘 경기일 때) 시작할 수 있습니다.</p>'}
  </section>
  <div class="dash">
    <section class="panel span6"><header><h3>예상 선발 투수</h3></header><div class="pbody">
      <div class="gc-matchup"><div><span>${esc(away.short)}</span>${spLine(s, spA)}</div><div><span>${esc(home.short)}</span>${spLine(s, spH)}</div></div>
      <p class="muted small">로테이션 순서·휴식일·피로로 계산한 예상입니다. 경기 당일 컨디션·부상에 따라 바뀔 수 있습니다.</p></div></section>
    <section class="panel span6"><header><h3>팀 비교</h3></header><div class="pbody">
      ${table(['', teamChip(away), teamChip(home)], cmp.map(([k, f]) => [k, f(away), f(home)]), 'compact')}</div></section>
    <section class="panel span6"><header><h3>${teamChip(me)} 예상 라인업</h3><a class="more" href="#/manager/lineup">수정</a></header><div class="pbody">${lineupCard(me, oppSp)}</div></section>
    <section class="panel span6"><header><h3>${teamChip(opp)} 예상 라인업</h3></header><div class="pbody">${lineupCard(opp, mySp)}</div></section>
    <section class="panel span6"><header><h3>주요 선수</h3></header><div class="pbody"><div class="grid2"><div><h4>${teamChip(away)}</h4>${kp(away)}</div><div><h4>${teamChip(home)}</h4>${kp(home)}</div></div></div></section>
    <section class="panel span6"><header><h3>부상자</h3><a class="more" href="#/injuries">부상자 명단</a></header><div class="pbody"><div class="grid2">${[away, home].map(t => `<div><h4>${teamChip(t)}</h4>${injured(t).map(p => `<div>${playerLink(p)} <small class="muted">${esc(p.injury.name || '부상')} · ${daysLeft(p.injury)}일</small></div>`).join('') || '<p class="muted small">없음</p>'}</div>`).join('')}</div></div></section>
  </div>`;
}

// ---------------- 박스스코어 ----------------
function lineScore(s, box, upto = null) {
  const lineA = upto ? upto.away : box.away.line, lineH = upto ? upto.home : box.home.line;
  const n = Math.max(9, box.away.line.length, box.home.line.length);
  const final = !upto;
  const cells = (line, isHome) => Array.from({ length: n }, (_, i) => (i < line.length ? line[i] : final && isHome && i === line.length && i < box.away.line.length ? 'X' : ''));
  const head = ['팀', ...Array.from({ length: n }, (_, i) => i + 1), 'R', 'H', 'E'];
  const sum = l => l.reduce((a, b) => a + (Number(b) || 0), 0);
  return table(head, [
    [teamChip(getTeam(s, box.away.teamId)), ...cells(lineA, false), `<b>${final ? box.away.runs : sum(lineA)}</b>`, final ? box.away.hits : upto.hA, final ? box.away.errors : '-'],
    [teamChip(getTeam(s, box.home.teamId)), ...cells(lineH, true), `<b>${final ? box.home.runs : sum(lineH)}</b>`, final ? box.home.hits : upto.hH, final ? box.home.errors : '-']
  ], 'linescore num-tbl');
}

function batterTable(s, side) {
  const rows = side.batters.map(l => [l.ph || l.pr ? '' : l.order, (l.ph ? '<small class="muted">대타</small> ' : l.pr ? '<small class="muted">대주자</small> ' : '') + playerLink(s.players[l.id]), POS_KO[l.pos] || l.pos, l.pa, l.ab, l.r, l.h, l.d2, l.d3, l.hr, l.rbi, l.bb, l.so, l.sb, fmt3(avg(seasonBat(s, l.id)))]);
  const sum = k => side.batters.reduce((a, l) => a + (l[k] || 0), 0);
  rows.push(['', `<b>합계</b> <span class="muted small">잔루 ${side.lob ?? '-'}</span>`, '', sum('pa'), sum('ab'), sum('r'), sum('h'), sum('d2'), sum('d3'), sum('hr'), sum('rbi'), sum('bb'), sum('so'), sum('sb'), '']);
  return table(['#', '타자', '포지션', '타석', '타수', '득점', '안타', '2루타', '3루타', '홈런', '타점', '볼넷', '삼진', '도루', '시즌타율'], rows, 'num-tbl');
}
const seasonBat = (s, id) => s.seasonStats[id]?.bat || { ab: 0, h: 0 };

function pitcherTable(s, side) {
  return table(['투수', '결과', '이닝', '타자', '투구', '피안타', '실점', '자책', '볼넷', '삼진', '피홈런', '폭투'],
    side.pitchers.map(p => [playerLink(s.players[p.id]), [p.w && '승', p.l && '패', p.sv && '세', p.hld && '홀', p.bs && '블론'].filter(Boolean).join(' '), ipString(p.outs), p.bf, p.pitches, p.h, p.r, p.er, p.bb, p.so, p.hr, p.wp || 0]), 'num-tbl');
}

const RES_KO = { kl: '루킹 삼진', ks: '헛스윙 삼진', bb: '볼넷', ibb: '고의4구', hbp: '사구', sh: '희생번트', sf: '희생플라이', fc: '야수선택', '1b': '안타', '2b': '2루타', '3b': '3루타', hr: '홈런', roe: '실책 출루', gidp: '병살타', go: '땅볼 아웃', fo: '뜬공 아웃', lo: '직선타 아웃', po: '내야 뜬공', interrupted: '타석 중 이닝 종료' };
const MID_KO = { SB: '도루', CS: '도루사', PK: '견제사', WP: '폭투', PB: '포일', OOB: '주루사', PR: '대주자' };
const HNR_KO = { advance: '히트앤런 진루', hit: '히트앤런 안타', doubled: '히트앤런 귀루 실패', ksCs: '히트앤런 삼진·도루사', cs: '히트앤런 도루사', sb: '히트앤런 주자 진루', foul: '히트앤런 파울', other: '히트앤런' };
const BB_KO = { gb: '땅볼', ld: '라인드라이브', fb: '뜬공', pu: '팝플라이' };
const PITCH_KO = { B: '볼', C: '스트라이크(루킹)', S: '헛스윙 스트라이크', F: '파울', X: '타격', H: '몸에 맞는 공' };
const SUB_KO = { PH: '대타', PR: '대주자', DEF: '대수비', POS: '수비 위치 변경' };
const HIT = new Set(['1b', '2b', '3b', 'hr']);
const NO_AB = new Set(['bb', 'ibb', 'hbp', 'sh', 'sf', 'interrupted']);
const basesTxt = b => { const on = [0, 1, 2].filter(i => b[i]).map(i => i + 1); return on.length === 3 ? '만루' : on.length ? on.join('·') + '루' : '주자 없음'; };
const pname = (s, id) => esc(s.players[id]?.name || '?');
const halfKo = (inn, top) => `${inn}회${top ? '초' : '말'}`;
const paText = (s, pa) => `${pname(s, pa.bat)} ${esc(RES_KO[pa.res] || pa.res)}${pa.bb && pa.bb.type ? ` <small class="muted">(${BB_KO[pa.bb.type] || pa.bb.type}${pa.bb.ev ? ` ${pa.bb.ev}km/h` : ''}${pa.bb.dist ? ` · ${pa.bb.dist}m` : ''})</small>` : ''}${pa.hnr ? ` <span class="tag">${esc(HNR_KO[pa.hnr] || '히트앤런')}</span>` : ''}${(pa.mid || []).length ? ` <small class="muted">· ${pa.mid.map(m => MID_KO[m.type] || m.type).join(', ')}</small>` : ''}`;
const runsOn = pa => (pa.after.score[0] - pa.score[0]) + (pa.after.score[1] - pa.score[1]);

/** 타석별 기록 표 */
function paLog(s, box) {
  if (!box.pas || !box.pas.length) return empty('타석별 기록이 없습니다.', '<p>타석별 기록은 우리 팀 최근 30경기만 보관합니다.</p>');
  const rows = box.pas.map(pa => [
    halfKo(pa.inn, pa.top), pname(s, pa.bat), pname(s, pa.pit), `${pa.outs}아웃 ${basesTxt(pa.bases)}`,
    `<code>${esc(pa.seq || '')}</code>`,
    esc(RES_KO[pa.res] || pa.res) + (pa.hnr ? ` <span class="tag">${esc(HNR_KO[pa.hnr] || '히트앤런')}</span>` : '') + ((pa.mid || []).length ? ` <span class="muted small">(${pa.mid.map(m => MID_KO[m.type] || m.type).join(', ')})</span>` : ''),
    pa.bb ? `${BB_KO[pa.bb.type] || pa.bb.type} ${pa.bb.ev}km/h · ${pa.bb.la}° · ${pa.bb.dist ? pa.bb.dist + 'm' : '-'}` : '',
    `${pa.after.score[0]}:${pa.after.score[1]}`
  ]);
  return `<p class="muted small">투구: B 볼 · C 루킹 스트라이크 · S 헛스윙 · F 파울 · X 인플레이 · H 사구. 타구는 타구 속도 · 발사각 · 비거리.</p>
    ${table(['이닝', '타자', '투수', '상황', '투구', '결과', '타구', '점수'], rows, 'num-tbl')}`;
}

/** 교체 기록: 투수 교체(타석 기록 또는 등판 순서) + 대타·대주자·대수비 */
function subsTable(s, box) {
  const rows = [];
  for (const [side, isTop] of [[box.away, false], [box.home, true]]) {
    // side 의 투수는 상대 공격 이닝(원정 투수 → 말, 홈 투수 → 초)에 던진다
    const t = getTeam(s, side.teamId);
    if (box.pas && box.pas.length) {
      let prev = null;
      for (const pa of box.pas) {
        if (pa.top !== isTop) continue;
        if (prev && pa.pit !== prev) rows.push({ k: pa.inn * 2 + (pa.top ? 0 : 1), cells: [halfKo(pa.inn, pa.top), teamChip(t), '투수 교체', pname(s, prev), pname(s, pa.pit), `${pa.outs}아웃 ${basesTxt(pa.bases)} · ${pa.score[0]}:${pa.score[1]}`] });
        prev = pa.pit;
      }
    } else {
      side.pitchers.slice(1).forEach((p, i) => rows.push({ k: 99 + i, cells: ['-', teamChip(t), '투수 교체', pname(s, side.pitchers[i].id), pname(s, p.id), `${i + 2}번째 투수`] }));
    }
    for (const x of [...(side.subs || []), ...(side.dsubs || [])]) {
      rows.push({ k: x.inn * 2 + (x.top ? 0 : 1), cells: [halfKo(x.inn, x.top), teamChip(t), SUB_KO[x.type] || x.type, x.out ? pname(s, x.out) : '-', `${pname(s, x.in)}${x.pos ? ` <small class="muted">${esc(POS_KO[x.pos] || x.pos)}</small>` : ''}`, x.swap ? `${pname(s, x.swap)} → ${esc(POS_KO[x.swapPos] || x.swapPos)}` : x.order ? `${x.order}번 타순` : ''] });
    }
  }
  rows.sort((a, b) => a.k - b.k);
  return rows.length ? table(['이닝', '팀', '구분', '나간 선수', '들어온 선수', '상황'], rows.map(r => r.cells)) : '<p class="muted">교체 기록이 없습니다.</p>';
}

function keyPlays(s, box) {
  if (!box.pas || !box.pas.length) return '';
  const list = box.pas.filter(pa => runsOn(pa) > 0);
  if (!list.length) return '<p class="muted">득점 장면이 없습니다.</p>';
  return `<ul class="feed">${list.map(pa => `<li class="lvl mid"><span class="muted small">${halfKo(pa.inn, pa.top)}</span> ${paText(s, pa)} <b>${runsOn(pa)}점</b> <small class="muted">→ ${pa.after.score[0]}:${pa.after.score[1]}</small></li>`).join('')}</ul>`;
}

// ---------------- 중계(재생) ----------------
/** 재생 위치 (i: 타석 순번, k: 이 타석에서 보여준 투구 수). k === seq 길이면 타석 결과까지 표시 */
const seqOf = pa => String(pa.seq || '');
function countAt(seq, k) {
  let b = 0, st = 0;
  for (const c of seq.slice(0, k)) { if (c === 'B') b++; else if (c === 'C' || c === 'S') st++; else if (c === 'F' && st < 2) st++; }
  return { b: Math.min(b, 3), s: Math.min(st, 2) };
}
function castState(s, box, i, k) {
  const pas = box.pas;
  const pa = pas[i];
  const seq = seqOf(pa);
  const done = k >= seq.length;
  const outs = done ? pa.after.outs : pa.outs;
  const bases = done ? pa.after.bases : pa.bases;
  const score = done ? pa.after.score : pa.score;
  // 투구 수: 이 투수의 이전 타석 투구 + 현재 타석 진행분 (타석 기록의 투구 순서로 계산)
  let pc = 0;
  for (let j = 0; j < i; j++) if (pas[j].pit === pa.pit) pc += seqOf(pas[j]).length;
  pc += Math.min(k, seq.length);
  // 오늘 타자 기록(이전 타석까지)
  let ab = 0, h = 0;
  for (let j = 0; j < i; j++) if (pas[j].bat === pa.bat) { if (!NO_AB.has(pas[j].res)) ab++; if (HIT.has(pas[j].res)) h++; }
  // 이닝별 점수(진행분)
  const lines = { away: [], home: [], hA: 0, hH: 0 };
  for (let j = 0; j <= i; j++) {
    const x = pas[j];
    if (j === i && !done) break;
    const key = x.top ? 'away' : 'home';
    const arr = lines[key];
    while (arr.length < x.inn) arr.push(0);
    arr[x.inn - 1] += x.top ? x.after.score[0] - x.score[0] : x.after.score[1] - x.score[1];
    if (HIT.has(x.res)) { if (x.top) lines.hA++; else lines.hH++; }
  }
  const cur = pa.top ? 'away' : 'home';
  while (lines[cur].length < pa.inn) lines[cur].push(0);
  return { pa, seq, done, outs, bases, score, pc, ab, h, lines, cnt: done ? countAt(seq, seq.length) : countAt(seq, k) };
}
function diamondSvg(bases, s) {
  const on = i => (bases && bases[i] ? 'on' : '');
  const nm = i => (bases && bases[i] ? `<title>${pname(s, bases[i])}</title>` : '');
  return `<svg class="diamond" viewBox="0 0 200 170" role="img" aria-label="주자 상황: ${esc(basesTxt(bases || []))}">
    <path class="field" d="M100 160 L180 80 L100 10 L20 80 Z"/>
    <rect class="base ${on(1)}" x="88" y="0" width="24" height="24" transform="rotate(45 100 12)">${nm(1)}</rect>
    <rect class="base ${on(0)}" x="166" y="68" width="24" height="24" transform="rotate(45 178 80)">${nm(0)}</rect>
    <rect class="base ${on(2)}" x="10" y="68" width="24" height="24" transform="rotate(45 22 80)">${nm(2)}</rect>
    <path class="plate" d="M90 150 L110 150 L110 158 L100 166 L90 158 Z"/>
    ${bases && bases[1] ? `<text x="100" y="44" text-anchor="middle">${pname(s, bases[1])}</text>` : ''}
    ${bases && bases[0] ? `<text x="166" y="112" text-anchor="middle">${pname(s, bases[0])}</text>` : ''}
    ${bases && bases[2] ? `<text x="34" y="112" text-anchor="middle">${pname(s, bases[2])}</text>` : ''}
  </svg>`;
}
const dots = (n, max, cls, label) => `<span>${label}</span><span class="dots ${cls}" aria-label="${label} ${n}">${Array.from({ length: max }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}</span>`;

function castHtml(s, box, i, k) {
  const x = castState(s, box, i, k);
  const away = getTeam(s, box.away.teamId), home = getTeam(s, box.home.teamId);
  const pa = x.pa;
  const bat = s.players[pa.bat], pit = s.players[pa.pit];
  const last = x.done ? `<b>${halfKo(pa.inn, pa.top)}</b> ${paText(s, pa)}${runsOn(pa) ? ` <b class="pos">${runsOn(pa)}점</b>` : ''}`
    : k > 0 ? `${k}구: ${esc(PITCH_KO[x.seq[k - 1]] || x.seq[k - 1])} <small class="muted">(${x.cnt.b}볼 ${x.cnt.s}스트라이크)</small>`
      : `${pname(s, pa.bat)} 타석 <small class="muted">${pa.outs}아웃 ${esc(basesTxt(pa.bases))}</small>`;
  const isLast = i === box.pas.length - 1 && x.done;
  const recent = [];
  for (let j = (x.done ? i : i - 1); j >= 0 && recent.length < 12; j--) recent.push(`<li><span class="muted small">${halfKo(box.pas[j].inn, box.pas[j].top)}</span> ${paText(s, box.pas[j])} <small class="muted">${box.pas[j].after.score[0]}:${box.pas[j].after.score[1]}</small></li>`);
  return `<div class="gamecast">
    <div>
      <div class="gc-board" aria-live="polite">
        <div class="gc-team">${teamChip(away)}<b>${x.score[0]}</b></div>
        <div class="gc-mid"><div class="gc-inning">${pa.inn}회 ${pa.top ? '초 ▲' : '말 ▼'}</div>
          <div class="gc-count">${dots(x.cnt.b, 3, 'b', 'B')}${dots(x.cnt.s, 2, 's', 'S')}${dots(x.outs, 3, 'o', 'O')}</div></div>
        <div class="gc-team">${teamChip(home)}<b>${x.score[1]}</b></div>
      </div>
      ${diamondSvg(x.bases, s)}
    </div>
    <div class="stack">
      <div class="gc-matchup">
        <div><span>타자</span>${playerLink(bat)} <small class="muted">${bat ? hand(bat) : ''}</small><div class="small">오늘 ${x.ab}타수 ${x.h}안타 · 시즌 ${fmt3(avg(seasonBat(s, pa.bat)))}</div></div>
        <div><span>투수</span>${playerLink(pit)} <small class="muted">${pit?.throws === 'L' ? '좌투' : '우투'}</small><div class="small">투구 수 ${x.pc} · 구속 기록 없음</div></div>
      </div>
      <div class="gc-last" role="status">${last}</div>
      <div class="small muted">이번 타석 투구: <code>${esc(x.seq.slice(0, k) || '-')}</code>${x.done ? '' : ` / 전체 ${x.seq.length}구`}</div>
      ${isLast ? `<div class="notice pos"><div><b>경기 종료</b> ${teamChip(away)} ${box.away.runs} : ${box.home.runs} ${teamChip(home)}</div></div>` : ''}
      <ol class="pbp">${recent.join('') || '<li class="muted">경기 시작 전</li>'}</ol>
    </div>
  </div>
  <div class="tbl-scroll">${lineScore(s, box, x.lines)}</div>`;
}

const SPEEDS = [[1100, '느림'], [600, '보통'], [350, '빠름'], [150, '매우 빠름']];
function castSection(s, box) {
  if (!box.pas || !box.pas.length) {
    if (box.log && box.log.length) return `<p class="muted small">이 경기는 타석 기록이 없어 문자 중계만 볼 수 있습니다.</p><ol class="pbp">${box.log.map(e => `<li><span class="muted small">${halfKo(e.inning, e.top)}</span> ${esc(e.text)} <small class="muted">${e.score[0]}:${e.score[1]} · ${e.outs}아웃</small></li>`).join('')}</ol>`;
    return empty('중계 기록이 없습니다.', '<p>중계(타석별) 기록은 우리 팀 최근 30경기만 보관합니다. 박스스코어는 시즌 내내 볼 수 있습니다.</p>');
  }
  const sp = prefs().replaySpeed;
  return `<div class="gc-controls" role="toolbar" aria-label="중계 진행">
      <button class="btn small" data-cast="restart" aria-label="처음으로">${icon('step', 'ico flip')} 처음</button>
      <button class="btn small" data-cast="pitch">투구 1개</button>
      <button class="btn small" data-cast="pa">다음 타석</button>
      <button class="btn small" data-cast="inning">이닝 끝까지</button>
      <button class="btn small" data-cast="end">경기 결과까지</button>
      <span class="spacer"></span>
      <button class="btn small primary" data-cast="play" id="castPlay">${icon('play')} 자동 재생</button>
      <label class="field inline"><span>재생 단위</span><select id="castUnit"><option value="pitch">투구</option><option value="pa">타석</option><option value="inning">이닝</option></select></label>
      <label class="field inline"><span>속도</span><select id="castSpeed">${SPEEDS.map(([v, l]) => `<option value="${v}" ${v === sp ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <div id="castView" style="margin-top:12px"></div>
    <p class="muted small">경기 엔진이 남긴 타석 기록(투구 순서·주자·아웃·점수·타구)을 재생합니다. 투구별 구속은 엔진에서 생성하지 않아 표시하지 않습니다. 경기 중 작전 지시는 경기 당일 <a href="#/manager/live">경기 작전</a>에서 할 수 있습니다.</p>`;
}

const GAME_TABS = [['cast', '중계'], ['box', '박스스코어'], ['plays', '득점·교체'], ['pas', '타석 기록']];
function gameView(s, params) {
  const box = s.boxes[params[0]];
  if (!box) return `<section class="card">${empty('경기 기록이 없습니다.', '<p>지난 시즌 경기 기록은 시즌 종료 후 정리됩니다. <a href="#/results">경기 결과</a>로 돌아가기</p>')}</section>`;
  const away = getTeam(s, box.away.teamId), home = getTeam(s, box.home.teamId);
  const hasPas = !!(box.pas && box.pas.length);
  const tab = GAME_TABS.some(t => t[0] === params[1]) ? params[1] : hasPas ? 'cast' : 'box';
  const body = tab === 'cast' ? castSection(s, box)
    : tab === 'plays' ? `<h3>득점 장면</h3>${keyPlays(s, box) || '<p class="muted">타석 기록이 없어 득점 장면을 구분할 수 없습니다.</p>'}<h3>교체 기록</h3>${subsTable(s, box)}`
      : tab === 'pas' ? paLog(s, box)
        : `<div class="grid2">
    <div><h3>${teamChip(away)} 타자</h3>${batterTable(s, box.away)}<h3>${teamChip(away)} 투수</h3>${pitcherTable(s, box.away)}</div>
    <div><h3>${teamChip(home)} 타자</h3>${batterTable(s, box.home)}<h3>${teamChip(home)} 투수</h3>${pitcherTable(s, box.home)}</div></div>`;
  const r = s.results[box.id];
  const pit = r ? [r.wp, r.lp, r.sv].map((id, i) => (id ? `${['승', '패', '세'][i]} ${playerLink(s.players[id])}` : '')).filter(Boolean).join(' · ') : '';
  return `<section class="card">
    <div class="gc-board">
      <div class="gc-team">${teamLink(away, false)}<b>${box.away.runs}</b></div>
      <div class="gc-mid"><div class="gc-inning">${box.tie ? '무승부' : '경기 종료'}</div><small class="muted">${box.innings > 9 ? `연장 ${box.innings}회` : '9회'}</small></div>
      <div class="gc-team">${teamLink(home, false)}<b>${box.home.runs}</b></div>
    </div>
    <p class="muted small" style="margin-top:8px">${box.postseason ? `${esc(box.postseason)} ${box.gameNo}차전 · ` : esc(dateLabel(box.date)) + ' · '}${esc(box.stadium)} · ${esc(weatherText(box.weather))}${pit ? ` · ${pit}` : ''}</p>
    <div class="tbl-scroll">${lineScore(s, box)}</div>
  </section>
  <section class="card">
    <nav class="tabs" aria-label="경기 기록 보기">${GAME_TABS.map(([k, l]) => `<a href="#/game/${esc(box.id)}/${k}" class="${k === tab ? 'on' : ''}" ${k === tab ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
    ${body}
  </section>`;
}

export function render(s, view, params) {
  if (view === 'game') return gameView(s, params);
  if (view === 'results') return resultsView(s, params);
  if (view === 'pregame') return pregameView(s);
  return scheduleView(s, params);
}

// ---------------- 동작 연결 ----------------
let timer = null;
function stopTimer() { if (timer) { clearTimeout(timer); timer = null; } }

/** 재생 위치 이동 (단위: pitch | pa | inning | end) */
export function stepCast(box, pos, unit) {
  const pas = box.pas;
  let { i, k } = pos;
  const len = j => seqOf(pas[j]).length;
  const atEnd = i === pas.length - 1 && k >= len(i);
  if (atEnd) return { i, k, end: true };
  if (unit === 'pitch') {
    if (k < len(i)) k += 1; else { i += 1; k = 0; }
  } else if (unit === 'pa') {
    if (k < len(i)) k = len(i); else { i += 1; k = len(i); }
  } else if (unit === 'inning') {
    if (k >= len(i) && i < pas.length - 1 && (pas[i + 1].inn !== pas[i].inn || pas[i + 1].top !== pas[i].top)) i += 1;
    while (i < pas.length - 1 && pas[i + 1].inn === pas[i].inn && pas[i + 1].top === pas[i].top) i += 1;
    k = len(i);
  } else { i = pas.length - 1; k = len(i); }
  return { i, k, end: i === pas.length - 1 && k >= len(i) };
}

export function bind(root, s, view, params) {
  stopTimer();
  const on = (sel, ev, fn) => root.querySelectorAll(sel).forEach(el => el.addEventListener(ev, () => fn(el)));
  on('#schTeam', 'change', el => { location.hash = `#/schedule/${el.value}`; });
  on('#resDay', 'change', el => { location.hash = `#/results/${el.value}`; });
  if (view !== 'game') return;
  const box = s.boxes[params[0]];
  const viewEl = root.querySelector('#castView');
  if (!box || !viewEl || !box.pas?.length) return;
  // 같은 경기로 돌아오면 이어서 본다(화면 상태, 저장 안 함)
  if (!ui.cast[box.id]) ui.cast = { [box.id]: { i: 0, k: 0 } };
  const pos = ui.cast[box.id];
  const paint = () => { viewEl.innerHTML = castHtml(s, box, pos.i, pos.k); };
  const playBtn = root.querySelector('#castPlay');
  const setPlaying = p => { playBtn.innerHTML = p ? `${icon('pause')} 일시 정지` : `${icon('play')} 자동 재생`; playBtn.setAttribute('aria-pressed', String(p)); };
  const unitSel = root.querySelector('#castUnit');
  const step = unit => { const n = stepCast(box, pos, unit); pos.i = n.i; pos.k = n.k; paint(); return n.end; };
  const tick = () => {
    if (!document.body.contains(viewEl)) { stopTimer(); return; }
    if (step(unitSel.value)) { stopTimer(); setPlaying(false); return; }
    timer = setTimeout(tick, prefs().replaySpeed);
  };
  on('[data-cast]', 'click', el => {
    const a = el.dataset.cast;
    if (a === 'play') {
      if (timer) { stopTimer(); setPlaying(false); return; }
      if (stepCast(box, pos, 'end').end && pos.i === box.pas.length - 1 && pos.k >= seqOf(box.pas[pos.i]).length) { pos.i = 0; pos.k = 0; paint(); }
      setPlaying(true);
      timer = setTimeout(tick, 60);
      return;
    }
    stopTimer(); setPlaying(false);
    if (a === 'restart') { pos.i = 0; pos.k = 0; paint(); return; }
    step(a);
  });
  on('#castSpeed', 'change', el => setPref('replaySpeed', Number(el.value)));
  paint();
}
