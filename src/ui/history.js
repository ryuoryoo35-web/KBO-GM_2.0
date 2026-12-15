// 역대 기록: 시즌 요약 · 연도별 기록실 · 구단별 우승 · 수상 경력 · 이적·계약 역사 · 명예의 전당 · 통산 기록 · 은퇴 선수
import { esc, teamChip, playerLink, table, money } from './dom.js';
import { getTeam } from '../core/game-state.js';
import { addInto, avg, era, fmt3, fmt2, ipString } from '../core/stats.js';
import { emptyBatStats, emptyPitStats } from '../engines/player.js';
import { yearlyRecords, teamTitleCounts, playerAwardHistory, managerHistory, HOF_RULES, BIG_CONTRACT, MOVE_KO, ensureHistory } from '../core/league-history.js';

const TITLE_KO = { avg: '타율', hr: '홈런', rbi: '타점', h: '안타', r: '득점', sb: '도루', obp: '출루율', slg: '장타율', era: '평균자책', w: '다승', so: '탈삼진', sv: '세이브', hld: '홀드' };
const GG_KO = { P: '투수', C: '포수', '1B': '1루수', '2B': '2루수', '3B': '3루수', SS: '유격수', OF: '외야수', DH: '지명타자' };
const TABS = [['seasons', '시즌별'], ['yearly', '연도별 기록실'], ['teams', '구단별 우승'], ['awards', '수상 경력'], ['moves', '이적·계약 역사'], ['hof', '명예의 전당'], ['career', '통산 기록'], ['retired', '은퇴 선수']];
const tabs = a => `<div class="tabs">${TABS.map(([k, l]) => `<a href="#/history/${k}" class="${k === a ? 'on' : ''}">${l}</a>`).join('')}</div>`;

const team = (s, id) => (id ? teamChip(getTeam(s, id)) || esc(id) : '-');
/** 선수 링크: 선수 데이터가 있으면 링크, 없으면 기록에 남은 이름 */
const pl = (s, id, name) => (s.players[id] ? playerLink(s.players[id]) : esc(name || id || '-'));
const mgr = m => (m ? `${esc(m.name)}${m.interim ? ' <small class="muted">(대행)</small>' : ''}` : '-');

function seasonsView(s) {
  const seasons = s.history.seasons.slice().reverse();
  return seasons.map(h => {
    const nm = id => pl(s, id, h.names?.[id]);
    const titles = Object.entries(h.awards.titles).filter(([, id]) => id).map(([k, id]) => `<li>${TITLE_KO[k]}: ${nm(id)}</li>`).join('');
    const gg = Object.entries(h.awards.goldenGlove).map(([k, ids]) => `<li>${GG_KO[k]}: ${ids.map(nm).join(', ') || '-'}</li>`).join('');
    const reg = h.regularChampion ?? h.standings?.[0]?.teamId;
    return `<section class="card"><h3>${h.year} 시즌 — 🏆 ${teamChip(getTeam(s, h.champion), false)}${h.champManager ? ` <small class="muted">감독 ${mgr(h.champManager)}</small>` : ''}</h3>
      <p>정규시즌 1위 ${team(s, reg)}${h.regManager ? ` (감독 ${mgr(h.regManager)})` : ''} · 준우승 ${team(s, h.runnerUp)} · MVP ${nm(h.awards.mvp)} · 신인왕 ${h.awards.roy ? nm(h.awards.roy) : '해당자 없음'}</p>
      <div class="grid3"><div><h4>최종 순위</h4><ol>${h.standings.map(r => `<li>${teamChip(getTeam(s, r.teamId))} ${r.w}-${r.l}-${r.t}</li>`).join('')}</ol></div>
      <div><h4>개인 타이틀</h4><ul class="list">${titles}</ul></div>
      <div><h4>골든글러브</h4><ul class="list">${gg}</ul></div></div>
      <p class="muted small">${(h.postseason || []).map(x => `${esc(x.name)} ${getTeam(s, x.high)?.short} ${x.highWins}-${x.lowWins} ${getTeam(s, x.low)?.short}`).join(' · ')}</p></section>`;
  }).join('');
}

function yearlyView(s) {
  const rows = yearlyRecords(s).reverse().map(r => [
    r.year, team(s, r.champion), mgr(r.champManager), team(s, r.runnerUp),
    `${team(s, r.regularChampion)}${r.regularRecord ? ` <small>${r.regularRecord.w}-${r.regularRecord.l}-${r.regularRecord.t}</small>` : ''}`, mgr(r.regManager),
    r.mvp ? pl(s, r.mvp.id, r.mvp.name) : '-', r.roy ? pl(s, r.roy.id, r.roy.name) : '해당자 없음'
  ]);
  return `<section class="card"><h3>연도별 기록실</h3>${table(['연도', '한국시리즈 우승', '우승 감독', '준우승', '정규시즌 1위', '1위 감독', 'MVP', '신인왕'], rows)}
    <p class="muted small">v0.7 이전 세이브에서 넘어온 시즌은 감독·준우승 정보가 당시 기록(감독 평가·포스트시즌 결과)에 남아 있을 때만 표시됩니다.</p></section>`;
}

function teamsView(s) {
  const c = teamTitleCounts(s);
  const rows = s.teams.slice().sort((a, b) => c[b.id].ks - c[a.id].ks || c[b.id].regular - c[a.id].regular).map(t => [
    teamChip(t, false), `<b>${c[t.id].ks}</b>`, c[t.id].ksYears.join(', ') || '-', `<b>${c[t.id].regular}</b>`, c[t.id].regYears.join(', ') || '-'
  ]);
  return `<section class="card"><h3>구단별 우승 횟수 (게임 시작 이후)</h3>${table(['구단', '한국시리즈 우승', '우승 연도', '정규시즌 1위', '1위 연도'], rows)}</section>`;
}

function awardsView(s) {
  const ph = playerAwardHistory(s).slice(0, 80).map(e => [pl(s, e.id, e.name), e.mvp, e.roy, e.gg, e.titles, `<small>${e.list.map(x => `${x.year} ${esc(x.label)}`).join(', ')}</small>`]);
  const mh = managerHistory(s).slice(0, 40).map(m => {
    const hofM = s.history.hof?.members.find(x => x.id === m.id);
    return [`${esc(m.name)}${m.status === 'retired' ? ' <small class="tag">은퇴</small>' : ''}${hofM ? ' <small class="tag hof">명예의 전당</small>' : ''}`, m.seasons, `${m.w}-${m.l}`, (m.w / Math.max(1, m.w + m.l)).toFixed(3), `${m.ks.length}${m.ks.length ? ` <small>(${m.ks.join(', ')})</small>` : ''}`, `${m.regular.length}${m.regular.length ? ` <small>(${m.regular.join(', ')})</small>` : ''}`, m.ps, m.teams.map(id => team(s, id)).join(' ')];
  });
  return `<section class="card"><h3>선수 수상 경력</h3>${table(['선수', 'MVP', '신인왕', '골든글러브', '개인 타이틀', '내역'], ph)}</section>
    <section class="card"><h3>감독 경력·우승</h3>${table(['감독', '시즌', '승-패', '승률', '한국시리즈 우승', '정규시즌 1위', '포스트시즌', '구단'], mh)}
    <p class="muted small">감독 경력은 게임 시작 이후 지휘한 정규시즌 기준입니다.</p></section>`;
}

function movesView(s, params) {
  const kind = MOVE_KO[params[1]] ? params[1] : 'all';
  const bigOnly = params[2] === 'big';
  const filters = [['all', '전체'], ...Object.entries(MOVE_KO)];
  const link = (k, b) => `#/history/moves/${k}${b ? '/big' : ''}`;
  let list = s.history.moves.slice().reverse();
  if (kind !== 'all') list = list.filter(m => m.kind === kind);
  if (bigOnly) list = list.filter(m => m.big);
  const shown = list.slice(0, 200);
  const who = x => pl(s, x.id, x.name) + (x.ovr != null ? ` <small>(${x.age}세 OVR ${x.ovr})</small>` : '');
  const rows = shown.map(m => {
    if (m.kind === 'trade') {
      const picks = arr => (arr?.length ? ` + 지명권 ${arr.length}` : '');
      return [m.year, '트레이드', `${team(s, m.teamId)} ↔ ${team(s, m.otherTeamId)}`, `${team(s, m.teamId)} 보냄: ${m.aGives.map(who).join(', ') || '-'}${picks(m.aPicks)}<br>${team(s, m.otherTeamId)} 보냄: ${m.bGives.map(who).join(', ') || '-'}${picks(m.bPicks)}`, '-', m.big ? '<b>대형</b>' : ''];
    }
    return [m.year, esc(MOVE_KO[m.kind] || m.kind), (m.fromTeamId && m.fromTeamId === m.teamId ? `${team(s, m.teamId)} <small>잔류</small>` : `${m.fromTeamId ? `${team(s, m.fromTeamId)} → ` : ''}${team(s, m.teamId)}`), `${who(m.player)}${m.grade ? ` <small>FA ${esc(m.grade)}등급</small>` : ''}`, `${m.years}년 ${money(m.total)}${m.migrated ? ' <small class="muted">(변환)</small>' : ''}`, m.big ? '<b>대형</b>' : ''];
  });
  return `<section class="card"><h3>이적·계약 역사</h3>
    <div class="tabs">${filters.map(([k, l]) => `<a href="${link(k, bigOnly)}" class="${k === kind ? 'on' : ''}">${l}</a>`).join('')}<a href="${link(kind, !bigOnly)}" class="${bigOnly ? 'on' : ''}">대형만</a></div>
    <p class="muted small">FA·외국인 계약과 트레이드는 모두, 자유계약·다년 재계약은 총액 ${money(BIG_CONTRACT.total)} 이상 또는 ${BIG_CONTRACT.years}년 이상일 때 기록합니다. 대형 트레이드는 OVR 65 이상 선수가 포함되거나 4명 이상이 오간 트레이드입니다. 이 기록은 개수 제한 없이 영구 보관됩니다(총 ${s.history.moves.length}건${list.length > shown.length ? `, 최근 ${shown.length}건 표시` : ''}).</p>
    ${table(['연도', '유형', '구단', '선수', '계약', ''], rows)}</section>`;
}

function hofView(s) {
  const hof = s.history.hof;
  const members = hof.members.slice().reverse().map(m => [m.year, m.kind === 'manager' ? '감독' : '선수', m.kind === 'player' ? pl(s, m.id, m.name) : esc(m.name), m.pos ? esc(m.pos) : '-', `${m.pct}%`, `${m.ballots}회`, (m.teams || []).map(id => team(s, id)).join(' ')]);
  const years = Object.keys(hof.votes).map(Number).sort((a, b) => b - a);
  const last = years.find(y => hof.votes[y].length);
  const vote = last ? hof.votes[last].map(v => [v.kind === 'manager' ? '감독' : '선수', v.kind === 'player' ? pl(s, v.id, v.name) : esc(v.name), v.score, `${v.pct}%`, `${v.yearsOn}년차`, v.inducted ? '<b class="pos">헌액</b>' : v.dropped ? '<span class="neg">후보 제외</span>' : '잔류']) : [];
  const R = HOF_RULES;
  return `<section class="card"><h3>명예의 전당 헌액자 (${hof.members.length}명)</h3>${members.length ? table(['헌액', '부문', '이름', '포지션', '득표율', '투표', '소속 구단'], members) : '<p class="muted">아직 헌액자가 없습니다. 은퇴 후 대기 기간이 지난 선수부터 매 시즌 종료 후 투표합니다.</p>'}</section>
    <section class="card"><h3>${last ? `${last}년 투표 결과` : '투표 결과'}</h3>${vote.length ? table(['부문', '후보', '점수', '득표율', '후보 기간', '결과'], vote) : '<p class="muted">아직 투표 대상 후보가 없습니다.</p>'}
      <p class="muted small">현재 후보 ${Object.keys(hof.ballot).length}명</p></section>
    <section class="card"><h3>헌액 기준과 투표 방식 (게임 규칙)</h3><ul class="list">
      <li>선수 부문: 1군 ${R.minSeasons}시즌 이상(MVP 수상자는 예외), 은퇴 후 ${R.waitYears}시즌이 지나면 후보가 됩니다.</li>
      <li>감독 부문: 감독 ${R.mgrMinSeasons}시즌 이상, 은퇴 다음 해부터 후보가 됩니다.</li>
      <li>매 시즌 종료 후 기자단 투표. 득표율 ${R.induct}% 이상이면 헌액(선수 부문은 한 해 최대 ${R.maxPerYear}명, 득표율 순), ${R.drop}% 미만이거나 후보 ${R.ballotYears}회를 채우면 후보에서 빠집니다.</li>
      <li>득표율은 통산 기록(안타·홈런·타점·출루, 승·세이브·홀드·탈삼진·평균자책)과 수상(MVP·골든글러브·타이틀·신인왕·우승)으로 만든 점수에 기자단 판단 차이와 후보 기간 누적 지지가 더해져 정해집니다. 감독은 우승·정규시즌 1위·포스트시즌·승수·승률로 계산합니다.</li>
      <li>점수가 ${R.minScore}점 미만인 선수는 득표 가능성이 낮아 후보 명단에 오르지 않습니다.</li>
      <li>이 기준은 게임 자체 규칙이며 실제 KBO 명예의 전당 규정이 아닙니다.</li></ul></section>`;
}

function careerAll(s) {
  const out = [];
  for (const p of Object.values(s.players)) {
    if (!p.career.length) continue;
    const bat = emptyBatStats(), pit = emptyPitStats();
    for (const c of p.career) { addInto(bat, c.bat); addInto(pit, c.pit); }
    out.push({ p, bat, pit });
  }
  return out;
}
function careerView(s) {
  const ct = careerAll(s);
  const topBy = (f, n = 10, filter = () => true) => ct.filter(filter).sort((a, b) => f(b) - f(a)).slice(0, n);
  const list = (title, arr, f) => `<div class="leader"><h4>${title}</h4><ol>${arr.map(e => `<li>${playerLink(e.p, e.p.retired ? ' <small class="tag">은퇴</small>' : '')} <b>${f(e)}</b></li>`).join('') || '<li class="muted">기준을 채운 선수가 아직 없습니다</li>'}</ol></div>`;
  return `<section class="card"><h3>통산 기록 (게임 시작 이후)</h3>
    <div class="leaders">
      ${list('홈런', topBy(e => e.bat.hr), e => e.bat.hr)}
      ${list('안타', topBy(e => e.bat.h), e => e.bat.h)}
      ${list('타점', topBy(e => e.bat.rbi), e => e.bat.rbi)}
      ${list('타율 (1000타수)', topBy(e => avg(e.bat), 10, e => e.bat.ab >= 1000), e => fmt3(avg(e.bat)))}
      ${list('승리', topBy(e => e.pit.w), e => e.pit.w)}
      ${list('세이브', topBy(e => e.pit.sv), e => e.pit.sv)}
      ${list('탈삼진', topBy(e => e.pit.so), e => e.pit.so)}
      ${list('평균자책 (500이닝)', topBy(e => -era(e.pit), 10, e => e.pit.outs >= 1500), e => `${fmt2(era(e.pit))} (${ipString(e.pit.outs)})`)}
    </div><p class="muted small">은퇴 선수의 통산·시즌 기록은 압축 후에도 모두 보존됩니다.</p></section>`;
}

function retiredView(s) {
  const list = s.history.retired.slice().reverse();
  return `<section class="card"><h3>은퇴 선수 (${list.length}명)</h3>${table(['연도', '선수', '팀', '나이', ''], list.slice(0, 150).map(r => [r.year, playerLink(s.players[r.id]), teamChip(getTeam(s, r.teamId)), r.age, s.players[r.id]?.hof ? '<small class="tag hof">명예의 전당</small>' : '']))}
    ${list.length > 150 ? '<p class="muted small">최근 150명 표시</p>' : ''}
    <p class="muted small">은퇴 다음 시즌부터 성장·컨디션 등 더 이상 쓰이지 않는 데이터는 정리해 세이브 용량을 줄입니다. 시즌·통산 기록, 수상, 소속 이력, 최종 능력치는 그대로 남습니다.</p></section>`;
}

const VIEWS = { seasons: seasonsView, yearly: yearlyView, teams: teamsView, awards: awardsView, moves: movesView, hof: hofView, career: careerView, retired: retiredView };

export function render(s, view, params = []) {
  ensureHistory(s);
  const sub = VIEWS[params[0]] ? params[0] : 'seasons';
  const head = `<nav class="subnav" aria-label="역대 기록 화면">${tabs(sub)}</nav>`;
  const empty = !s.history.seasons.length && !s.history.moves.length;
  if (empty && sub !== 'hof') {
    return `${head}<section class="card"><p class="muted">아직 끝난 시즌이 없습니다. 첫 시즌이 끝나면 우승팀, MVP·신인왕·골든글러브, 개인 타이틀, 최종 순위와 통산 기록이 이곳에 쌓입니다.</p></section>`;
  }
  return head + VIEWS[sub](s, params);
}
