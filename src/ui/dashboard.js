// 메인 대시보드: 구단 현황을 한눈에. 모든 패널은 실제 게임 데이터이며 상세 화면으로 이어진다. 패널은 접을 수 있다(화면 설정에 저장).
import { esc, teamChip, playerLink, money, panel, empty, table, r } from './dom.js';
import { userTeam, getTeam } from '../core/game-state.js';
import { nextUserGame } from '../core/season.js';
import { dateLabel } from '../core/calendar.js';
import { fmt3, fmt2, avg, era, ops, whip, ipString } from '../core/stats.js';
import { daysLeft } from '../engines/injury.js';
import { fiscalYear, profitOf } from '../engines/finance.js';
import { financeSummary } from '../engines/contracts.js';
import { OWNER_GOAL_KO, GM_STATUS_KO, OWNER_TYPES } from '../core/club.js';
import { POS_KO } from '../engines/player.js';
import { cStandings, cTeamStats } from './cache.js';
import { prefs, setPref } from './prefs.js';
import { classifyNews, standingAlerts, expiringContracts } from './notify.js';
import { financeWarnings, goalValue } from './club.js';
import { store } from './store.js';

const won = v => (v < 0 ? `<span class="neg">-${money(Math.abs(Math.round(v)))}</span>` : money(Math.round(v)));
const newsDate = d => esc(d ? (/^\d{4}-\d{2}-\d{2}$/.test(d) ? dateLabel(d).replace(/\s*\(.+\)$/, '') : d) : '');

/** 팀 지표의 리그 순위(1 = 가장 좋음) */
function rankOf(TS, teamId, f, lowerBetter = false) {
  const arr = Object.values(TS).map(o => ({ id: o.teamId, v: f(o) })).filter(x => Number.isFinite(x.v));
  arr.sort((a, b) => (lowerBetter ? a.v - b.v : b.v - a.v));
  const i = arr.findIndex(x => x.id === teamId);
  return i >= 0 ? i + 1 : null;
}
const rk = n => (n ? `<small class="muted">리그 ${n}위</small>` : '');

function kpis(s, t) {
  const me = cStandings(s).find(x => x.team.id === t.id);
  const TS = cTeamStats(s), o = TS[t.id];
  const rec = t.record, g = rec.w + rec.l + rec.t;
  const c = t.club;
  const l10 = rec.last10 || [];
  return `<div class="kpis">
    <a class="kpi" href="#/standings"><span>리그 순위</span><b>${g ? `${me.rank}위` : '-'}</b><small>${g ? (me.gb ? `1위와 ${me.gb}경기 차` : '선두') : '개막 전'}</small></a>
    <a class="kpi" href="#/schedule"><span>성적 · 승률</span><b>${rec.w}-${rec.l}-${rec.t}</b><small>승률 ${fmt3(me.pct)}</small></a>
    <a class="kpi" href="#/results"><span>최근 10경기</span><b>${l10.filter(x => x === 'W').length}승 ${l10.filter(x => x === 'L').length}패</b><small>${rec.streak > 0 ? `${rec.streak}연승 중` : rec.streak < 0 ? `${-rec.streak}연패 중` : '연속 기록 없음'}</small></a>
    <a class="kpi" href="#/analysis/batting"><span>팀 타율 · OPS</span><b>${g ? fmt3(avg(o.bat)) : '-'}</b><small>OPS ${g ? fmt3(ops(o.bat)) : '-'} ${g ? rk(rankOf(TS, t.id, x => ops(x.bat))) : ''}</small></a>
    <a class="kpi" href="#/analysis/pitching"><span>팀 평균자책</span><b>${g ? fmt2(era(o.pit)) : '-'}</b><small>WHIP ${g ? fmt2(whip(o.pit)) : '-'} ${g ? rk(rankOf(TS, t.id, x => era(x.pit), true)) : ''}</small></a>
    <a class="kpi" href="#/analysis/batting"><span>득실 차</span><b class="${rec.rs - rec.ra >= 0 ? 'pos' : 'neg'}">${rec.rs - rec.ra >= 0 ? '+' : ''}${rec.rs - rec.ra}</b><small>${rec.rs}득점 · ${rec.ra}실점</small></a>
    ${c ? `<a class="kpi" href="#/club/dash"><span>보유 자금</span><b>${won(c.cash)}</b><small>올해 손익 ${won(profitOf(t, fiscalYear(s)).net)}</small></a>
    <a class="kpi" href="#/club/owner"><span>팬 만족도</span><b>${Math.round(c.fanSatisfaction)}</b><small>인기도 ${Math.round(c.popularity)} · 구단주 신뢰 ${c.owner.trust}</small></a>` : ''}
  </div>`;
}

function alertsBox(s, t) {
  const list = standingAlerts(s, { financeWarnings }).filter(a => a.level === 'hi');
  if (!list.length) return '';
  return `<div class="notice warn" role="status"><div><b>확인이 필요한 일 ${list.length}건</b><ul class="list">${list.slice(0, 5).map(a => `<li><a href="${esc(a.link || '#/alerts')}">${esc(a.text)}</a></li>`).join('')}</ul></div><a class="btn small" href="#/alerts">알림 전체</a></div>`;
}

function nextGamePanel(s, t) {
  let body;
  if (s.phase === 'postseason') {
    const ps = s.postseason, cur = ps.series[ps.round];
    const inIt = cur && (cur.high === t.id || cur.low === t.id);
    body = ps.champion ? `<p>🏆 ${s.year} 우승: ${teamChip(getTeam(s, ps.champion), false)}</p>` : `<p class="big">${esc(cur.name)}</p><p>${teamChip(getTeam(s, cur.high))} <b>${cur.highWins}</b> : <b>${cur.lowWins}</b> ${cur.low ? teamChip(getTeam(s, cur.low)) : '미정'}</p>
      <p class="muted small">${inIt ? '우리 팀이 출전 중입니다.' : ps.seeds.includes(t.id) ? '다음 시리즈를 기다립니다.' : '우리 팀은 포스트시즌에 진출하지 못했습니다.'}</p>`;
    return panel('next', '포스트시즌', body, { more: ['#/postseason', '대진표'], folded: prefs().folded.next });
  }
  if (s.phase === 'offseason') {
    const h = s.history.seasons.at(-1);
    const m = s.market, off = s.offseason;
    const pend = (m?.renewals || []).filter(id => m.negotiations[id]?.status === 'open').length;
    body = `${h ? `<p>${h.year} 우승 ${teamChip(getTeam(s, h.champion), false)} · MVP ${playerLink(s.players[h.awards.mvp])}</p>` : ''}
      ${off && !off.done ? `<p>이적 시장 <b>${m.day}/${off.days}일차</b> · 남은 FA ${m.fa.length}명 · 연봉 협상 대기 <b>${pend}명</b></p>
      <div class="actions"><a class="btn small" href="#/front/fa">FA 시장</a><a class="btn small" href="#/front/contracts">계약 관리</a><a class="btn small" href="#/front/foreign">외국인</a></div>
      <p class="muted xs">시장 마감까지 협상을 끝내지 못한 선수는 연봉 조정(구단·선수 제시액의 중간값, 게임 규칙)으로 계약됩니다.</p>` : `<p>이적 시장이 마감되었습니다. 상단의 <b>${s.year + 1} 시즌 시작</b>으로 새 시즌을 시작하세요.</p>`}`;
    return panel('next', '오프시즌', body, { more: ['#/history/seasons', '시즌 결산'], folded: prefs().folded.next });
  }
  const g = nextUserGame(s);
  if (!g) return panel('next', '다음 경기', empty('남은 정규시즌 경기가 없습니다.'), { folded: prefs().folded.next });
  const home = g.home === t.id, opp = getTeam(s, home ? g.away : g.home);
  const oppRow = cStandings(s).find(x => x.team.id === opp.id);
  body = `<p class="big"><b>${esc(dateLabel(g.date))}</b> · ${home ? '홈' : '원정'}</p><p>${teamChip(t, false)} vs ${teamChip(opp, false)}</p>
    <p class="muted small">상대 ${oppRow.rank}위 (${oppRow.w}-${oppRow.l}-${oppRow.t}) · 상대 전적 ${headToHead(s, t.id, opp.id)}</p>
    <div class="actions"><a class="btn small primary" href="#/pregame">경기 전 정보</a><a class="btn small" href="#/manager/live">직접 지휘</a><a class="btn small" href="#/manager/lineup">라인업</a></div>`;
  return panel('next', '다음 경기', body, { folded: prefs().folded.next });
}

export function headToHead(s, a, b) {
  let w = 0, l = 0, d = 0;
  for (const g of Object.values(s.results)) {
    if (!((g.home === a && g.away === b) || (g.home === b && g.away === a))) continue;
    const my = g.home === a ? g.hs : g.as, op = g.home === a ? g.as : g.hs;
    if (my > op) w++; else if (my < op) l++; else d++;
  }
  return `${w}승 ${l}패 ${d}무`;
}

function recentPanel(s, t) {
  const list = Object.values(s.results).filter(g => g.home === t.id || g.away === t.id).slice(-10).reverse();
  if (!list.length) return panel('recent', '최근 10경기', empty('아직 경기가 없습니다.'), { folded: prefs().folded.recent });
  const res = g => { const home = g.home === t.id; const my = home ? g.hs : g.as, op = home ? g.as : g.hs; return { home, my, op, w: my > op ? 'W' : my < op ? 'L' : 'T' }; };
  const strip = `<div class="row gap-sm wrap" aria-label="최근 10경기 결과">${list.slice().reverse().map(g => { const x = res(g); return `<span class="tag ${x.w === 'W' ? 'pos' : x.w === 'L' ? 'neg' : ''}" title="${x.my}:${x.op}">${x.w === 'W' ? '승' : x.w === 'L' ? '패' : '무'}</span>`; }).join('')}</div>`;
  const rows = list.slice(0, 6).map(g => { const x = res(g); return `<li><a href="#/game/${esc(g.id)}"><b class="${x.w === 'W' ? 'pos' : x.w === 'L' ? 'neg' : ''}">${x.w === 'W' ? '승' : x.w === 'L' ? '패' : '무'}</b> ${x.my}:${x.op} ${x.home ? 'vs' : '@'} ${teamChip(getTeam(s, x.home ? g.away : g.home))}</a> <small class="muted">${newsDate(g.date)}</small></li>`; }).join('');
  return panel('recent', '최근 10경기', `${strip}<ul class="list" style="margin-top:8px">${rows}</ul>`, { more: ['#/results', '경기 결과'], folded: prefs().folded.recent });
}

function standingsPanel(s, t) {
  const rows = cStandings(s);
  const body = `<table class="tbl compact"><thead><tr><th>#</th><th>팀</th><th>승</th><th>패</th><th>무</th><th>승률</th><th>차</th></tr></thead><tbody>
    ${rows.map(x => `<tr class="${x.team.id === t.id ? 'me' : ''}"><td>${x.rank}</td><td><a class="plain" href="#/team/${esc(x.team.id)}">${teamChip(x.team)}</a></td><td>${x.w}</td><td>${x.l}</td><td>${x.t}</td><td>${fmt3(x.pct)}</td><td>${x.gb || '-'}</td></tr>`).join('')}</tbody></table>`;
  return panel('standings', '리그 순위', body, { more: ['#/standings', '전체 순위'], folded: prefs().folded.standings });
}

function teamStatPanel(s, t, kind) {
  const TS = cTeamStats(s), o = TS[t.id];
  const n = Object.values(TS).length;
  const lg = k => Object.values(TS).reduce((a, x) => a + k(x), 0) / n;
  const games = o.g || 0;
  if (!games) return panel(kind, kind === 'bat' ? '팀 타격 지표' : '팀 투수 지표', empty('시즌 경기가 시작되면 표시됩니다.'), { folded: prefs().folded[kind] });
  const items = kind === 'bat'
    ? [['타율', x => avg(x.bat), fmt3], ['출루율', x => x.obp, fmt3], ['장타율', x => x.slg, fmt3], ['OPS', x => ops(x.bat), fmt3], ['홈런', x => x.bat.hr, v => Math.round(v)], ['경기당 득점', x => x.bat.r / Math.max(1, x.g), v => v.toFixed(2)], ['도루', x => x.bat.sb, v => Math.round(v)], ['삼진', x => x.bat.so, v => Math.round(v), true]]
    : [['평균자책', x => era(x.pit), fmt2, true], ['WHIP', x => whip(x.pit), fmt2, true], ['탈삼진', x => x.pit.so, v => Math.round(v)], ['볼넷', x => x.pit.bb, v => Math.round(v), true], ['피홈런', x => x.pit.hr, v => Math.round(v), true], ['세이브', x => x.pit.sv, v => Math.round(v)], ['홀드', x => x.pit.hld, v => Math.round(v)], ['블론', x => x.pit.bs, v => Math.round(v), true]];
  const body = `<div class="stats">${items.map(([l, f, fm, low]) => `<div class="stat"><span>${l}</span><b>${fm(f(o))}</b><small>리그 ${rankOf(TS, t.id, f, !!low)}위 · 평균 ${fm(lg(f))}</small></div>`).join('')}</div>`;
  return panel(kind, kind === 'bat' ? '팀 타격 지표' : '팀 투수 지표', body, { more: [kind === 'bat' ? '#/analysis/batting' : '#/analysis/pitching', '상세'], folded: prefs().folded[kind] });
}

function leadersPanel(s, t) {
  const g = Math.max(1, t.record.w + t.record.l + t.record.t);
  const mine = Object.entries(s.seasonStats).filter(([, x]) => x.teamId === t.id).map(([id, x]) => ({ p: s.players[id], ...x })).filter(e => e.p);
  if (!mine.length) return panel('leaders', '선수단 주요 기록', empty('시즌 경기가 시작되면 표시됩니다.'), { folded: prefs().folded.leaders });
  const top = (f, filter = () => true, low = false) => mine.filter(filter).sort((a, b) => (low ? f(a) - f(b) : f(b) - f(a)))[0];
  const cats = [
    ['타율', top(e => avg(e.bat), e => e.bat.pa >= g * 3.1), e => fmt3(avg(e.bat))], ['홈런', top(e => e.bat.hr), e => e.bat.hr], ['타점', top(e => e.bat.rbi), e => e.bat.rbi], ['OPS', top(e => ops(e.bat), e => e.bat.pa >= g * 3.1), e => fmt3(ops(e.bat))],
    ['평균자책', top(e => era(e.pit), e => e.pit.outs >= g * 3, true), e => fmt2(era(e.pit))], ['승리', top(e => e.pit.w), e => e.pit.w], ['탈삼진', top(e => e.pit.so), e => e.pit.so], ['세이브', top(e => e.pit.sv), e => e.pit.sv]
  ];
  const body = table(['부문', '선수', '기록'], cats.map(([l, e, f]) => [l, e ? playerLink(e.p) : '<span class="muted">규정 미달</span>', e ? `<b>${f(e)}</b>` : '-']), 'compact');
  return panel('leaders', '선수단 주요 기록', `${body}<p class="muted xs">타율·OPS는 규정타석(팀 경기×3.1), 평균자책은 규정이닝(팀 경기×1) 이상.</p>`, { more: ['#/analysis/players', '선수별 기록'], folded: prefs().folded.leaders });
}

function injuryPanel(s, t) {
  const list = t.roster.map(id => s.players[id]).filter(p => p.injury).sort((a, b) => daysLeft(b.injury) - daysLeft(a.injury));
  const body = list.length ? table(['선수', '포지션', '부상', '상태', '남은 기간'], list.map(p => [playerLink(p), esc(POS_KO[p.pos]), esc(p.injury.name), esc(p.injury.phase || '치료'), `${daysLeft(p.injury)}일`]), 'compact') : empty('부상 선수가 없습니다.');
  return panel('injury', `부상 선수 ${list.length ? `<span class="badge">${list.length}</span>` : ''}`, body, { more: ['#/injuries', '부상·재활'], folded: prefs().folded.injury });
}

function expiringPanel(s, t) {
  if (s.phase === 'offseason') {
    const m = s.market;
    const ren = (m?.renewals || []).map(id => ({ p: s.players[id], neg: m.negotiations[id] })).filter(x => x.p && x.neg?.status === 'open');
    const body = ren.length ? table(['선수', 'OVR', '상태'], ren.slice(0, 8).map(x => [playerLink(x.p), r(x.p.ovr), '협상 대기'])) : empty('연봉 협상 대기 선수가 없습니다.');
    return panel('expiring', '연봉 협상 대기', body, { more: ['#/front/contracts', '계약 관리'], folded: prefs().folded.expiring });
  }
  const list = expiringContracts(s, t.id).sort((a, b) => b.ovr - a.ovr);
  const body = list.length ? table(['선수', '나이', 'OVR', '연봉', 'FA'], list.slice(0, 8).map(p => [playerLink(p), p.age, r(p.ovr), money(p.salary), (p.faService ?? 0) >= 8 || p.serviceYears >= 8 ? '<span class="tag warn">FA 가능</span>' : ''])) + (list.length > 8 ? `<p class="muted xs">외 ${list.length - 8}명</p>` : '') : empty('올 시즌 후 계약이 끝나는 선수가 없습니다.');
  return panel('expiring', `계약 만료 예정 ${list.length ? `<span class="badge">${list.length}</span>` : ''}`, body, { more: ['#/front/contracts', '계약 관리'], folded: prefs().folded.expiring });
}

function moveNewsPanel(s, t) {
  const list = s.news.map(n => ({ n, c: classifyNews(n, t.id) })).filter(x => ['fa', 'tradeOffer', 'release'].includes(x.c.type)).slice(0, 8);
  const body = list.length ? `<ul class="list news">${list.map(x => `<li><time>${newsDate(x.n.date)}</time><span>${x.c.mine ? '<span class="tag info">우리</span> ' : ''}${esc(x.n.text)}</span></li>`).join('')}</ul>` : empty('최근 FA·트레이드 소식이 없습니다.');
  return panel('moves', 'FA·트레이드 소식', body, { more: ['#/news/fa', '더 보기'], folded: prefs().folded.moves });
}

function financePanel(s, t) {
  const c = t.club;
  if (!c) return '';
  const y = fiscalYear(s), p = profitOf(t, y), fs = financeSummary(s, t.id, y);
  const used = fs.budget ? Math.min(100, (fs.payroll / fs.budget) * 100) : 0;
  const body = `<div class="stats"><div class="stat"><span>보유 현금</span><b>${won(c.cash)}</b></div><div class="stat"><span>누적 수입</span><b>${won(p.income)}</b></div><div class="stat"><span>누적 지출</span><b>${won(p.expense)}</b></div><div class="stat"><span>손익</span><b>${won(p.net)}</b></div></div>
    <p class="small" style="margin-top:8px">선수단 연봉 ${money(fs.payroll)} / 예산 ${money(fs.budget)}</p><div class="meter ${used > 100 ? 'neg' : used > 90 ? 'warn' : ''}" role="img" aria-label="연봉 예산 사용 ${Math.round(used)}%"><i style="width:${used}%"></i></div>`;
  return panel('finance', `구단 재정 <small class="muted">${y} 회계 연도</small>`, body, { more: ['#/club/dash', '재정 현황'], folded: prefs().folded.finance });
}

function ownerPanel(s, t) {
  const c = t.club;
  if (!c) return '';
  const goals = c.owner.goals.map(g => [esc(OWNER_GOAL_KO[g.type]), `<span class="small">${esc(goalValue(s, t, g))}</span>`]);
  const body = `<p>${esc(OWNER_TYPES[c.owner.type]?.label || '')} · 신뢰도 <b>${c.owner.trust}</b> <span class="tag ${c.owner.gmStatus === 'warning' ? 'neg' : ''}">${esc(GM_STATUS_KO[c.owner.gmStatus])}</span></p>
    <div class="meter ${c.owner.trust < 25 ? 'neg' : c.owner.trust < 45 ? 'warn' : 'pos'}" role="img" aria-label="구단주 신뢰도 ${c.owner.trust}"><i style="width:${c.owner.trust}%"></i></div>
    ${goals.length ? table(['목표', '진행'], goals, 'compact') : empty('이번 시즌 목표가 없습니다.')}`;
  return panel('owner', '구단주 목표', body, { more: ['#/club/owner', '구단주·팬'], folded: prefs().folded.owner });
}

function fanPanel(s, t) {
  const c = t.club;
  if (!c) return '';
  const ss = c.season?.year === s.year ? c.season : null;
  const avgAtt = ss?.homeGames ? Math.round(ss.attendance / ss.homeGames) : null;
  const body = `<div class="stats"><div class="stat"><span>팬 만족도</span><b>${Math.round(c.fanSatisfaction)}</b></div><div class="stat"><span>인기도</span><b>${Math.round(c.popularity)}</b></div><div class="stat"><span>평균 관중</span><b>${avgAtt != null ? avgAtt.toLocaleString() : '-'}</b><small>${ss?.homeGames ? `홈 ${ss.homeGames}경기` : '홈 경기 전'}</small></div><div class="stat"><span>입장권</span><b>${c.ticket.price.toLocaleString()}원</b></div></div>`;
  return panel('fans', '팬 만족도', body, { more: ['#/club/owner', '구단주·팬'], folded: prefs().folded.fans });
}

function newsPanel(s, t) {
  const list = s.news.slice(0, 12).map(n => ({ n, c: classifyNews(n, t.id) }));
  const body = list.length ? `<ul class="list news">${list.map(x => `<li><time>${newsDate(x.n.date)}</time><span>${x.c.mine ? '<span class="tag info">우리</span> ' : ''}${esc(x.n.text)}</span></li>`).join('')}</ul>` : empty('소식이 없습니다.');
  return panel('news', '뉴스', body, { more: ['#/news', '전체 뉴스'], folded: prefs().folded.news });
}

function eventsPanel() {
  const ev = store.events.filter(e => prefs().alerts[e.type] !== false).slice(0, 6);
  if (!ev.length) return '';
  return panel('events', '이번 진행에서 일어난 일', `<ul class="list news">${ev.map(e => `<li><time>${newsDate(e.date)}</time><span>${e.link ? `<a href="${esc(e.link)}">${esc(e.text)}</a>` : esc(e.text)}</span></li>`).join('')}</ul>`, { more: ['#/alerts', '알림'], folded: prefs().folded.events });
}

export function render(s) {
  const t = userTeam(s);
  return `${alertsBox(s, t)}${kpis(s, t)}
  <div class="dash">
    <div class="span4">${nextGamePanel(s, t)}</div>
    <div class="span4">${recentPanel(s, t)}</div>
    <div class="span4">${standingsPanel(s, t)}</div>
    <div class="span6">${teamStatPanel(s, t, 'bat')}</div>
    <div class="span6">${teamStatPanel(s, t, 'pit')}</div>
    <div class="span6">${leadersPanel(s, t)}</div>
    <div class="span6">${injuryPanel(s, t)}</div>
    <div class="span4">${expiringPanel(s, t)}</div>
    <div class="span4">${moveNewsPanel(s, t)}</div>
    <div class="span4">${financePanel(s, t)}</div>
    <div class="span6">${ownerPanel(s, t)}</div>
    <div class="span6">${fanPanel(s, t)}</div>
    ${eventsPanel() ? `<div class="span12">${eventsPanel()}</div>` : ''}
    <div class="span12">${newsPanel(s, t)}</div>
  </div>
  <p class="muted xs">패널 오른쪽 위 화살표로 접거나 펼칠 수 있습니다(이 브라우저에 저장). 날짜 진행은 상단 버튼(모바일은 하단 '진행')으로 합니다.</p>`;
}

/** 패널 접기(다른 화면에서도 같은 방식) */
export function bindPanels(root) {
  root.querySelectorAll('[data-fold]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.fold;
    const el = b.closest('.panel');
    const folded = !el.classList.contains('folded');
    el.classList.toggle('folded', folded);
    b.setAttribute('aria-expanded', String(!folded));
    b.setAttribute('aria-label', folded ? '펼치기' : '접기');
    setPref('folded', { ...prefs().folded, [id]: folded });
  }));
}
export function bind(root) { bindPanels(root); }
