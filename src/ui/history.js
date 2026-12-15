// 역대 기록: 시즌별 우승·순위·시상, 은퇴 선수, 통산 기록 순위
import { esc, teamChip, playerLink, table } from './dom.js';
import { getTeam } from '../core/game-state.js';
import { addInto, avg, era, fmt3, fmt2, ipString } from '../core/stats.js';
import { emptyBatStats, emptyPitStats } from '../engines/player.js';

const TITLE_KO = { avg: '타율', hr: '홈런', rbi: '타점', h: '안타', r: '득점', sb: '도루', obp: '출루율', slg: '장타율', era: '평균자책', w: '다승', so: '탈삼진', sv: '세이브', hld: '홀드' };
const GG_KO = { P: '투수', C: '포수', '1B': '1루수', '2B': '2루수', '3B': '3루수', SS: '유격수', OF: '외야수', DH: '지명타자' };

function careerTotals(s) {
  const out = [];
  for (const p of Object.values(s.players)) {
    if (!p.career.length) continue;
    const bat = emptyBatStats(), pit = emptyPitStats();
    for (const c of p.career) { addInto(bat, c.bat); addInto(pit, c.pit); }
    out.push({ p, bat, pit });
  }
  return out;
}

export function render(s) {
  const seasons = s.history.seasons.slice().reverse();
  if (!seasons.length) {
    return `<section class="card"><h2>역대 기록</h2><p class="muted">아직 끝난 시즌이 없습니다. 첫 시즌이 끝나면 우승팀, MVP·신인왕·골든글러브, 개인 타이틀, 최종 순위와 통산 기록이 이곳에 쌓입니다.</p></section>`;
  }
  const cards = seasons.map(h => {
    const champ = getTeam(s, h.champion);
    const titles = Object.entries(h.awards.titles).filter(([, id]) => id).map(([k, id]) => `<li>${TITLE_KO[k]}: ${playerLink(s.players[id])}</li>`).join('');
    const gg = Object.entries(h.awards.goldenGlove).map(([k, ids]) => `<li>${GG_KO[k]}: ${ids.map(id => playerLink(s.players[id])).join(', ') || '-'}</li>`).join('');
    return `<section class="card"><h3>${h.year} 시즌 — 🏆 ${teamChip(champ, false)}</h3>
      <p>MVP ${playerLink(s.players[h.awards.mvp])} · 신인왕 ${h.awards.roy ? playerLink(s.players[h.awards.roy]) : '해당자 없음'}</p>
      <div class="grid3"><div><h4>최종 순위</h4><ol>${h.standings.map(r => `<li>${teamChip(getTeam(s, r.teamId))} ${r.w}-${r.l}-${r.t}</li>`).join('')}</ol></div>
      <div><h4>개인 타이틀</h4><ul class="list">${titles}</ul></div>
      <div><h4>골든글러브</h4><ul class="list">${gg}</ul></div></div>
      <p class="muted small">${(h.postseason || []).map(x => `${esc(x.name)} ${getTeam(s, x.high)?.short} ${x.highWins}-${x.lowWins} ${getTeam(s, x.low)?.short}`).join(' · ')}</p></section>`;
  }).join('');
  const ct = careerTotals(s);
  const topBy = (f, n = 10, filter = () => true) => ct.filter(filter).sort((a, b) => f(b) - f(a)).slice(0, n);
  const list = (title, arr, f) => `<div class="leader"><h4>${title}</h4><ol>${arr.map(e => `<li>${playerLink(e.p, e.p.retired ? ' <small class="tag">은퇴</small>' : '')} <b>${f(e)}</b></li>`).join('') || '<li class="muted">기준을 채운 선수가 아직 없습니다</li>'}</ol></div>`;
  const champs = {};
  for (const h of s.history.seasons) champs[h.champion] = (champs[h.champion] || 0) + 1;
  return `<section class="card"><h2>역대 기록</h2>
    <h3>구단별 우승 횟수</h3><p>${Object.entries(champs).sort((a, b) => b[1] - a[1]).map(([id, n]) => `${teamChip(getTeam(s, id))} ${n}회`).join(' · ')}</p>
    <h3>통산 기록 (게임 시작 이후)</h3>
    <div class="leaders">
      ${list('홈런', topBy(e => e.bat.hr), e => e.bat.hr)}
      ${list('안타', topBy(e => e.bat.h), e => e.bat.h)}
      ${list('타율 (1000타수)', topBy(e => avg(e.bat), 10, e => e.bat.ab >= 1000), e => fmt3(avg(e.bat)))}
      ${list('승리', topBy(e => e.pit.w), e => e.pit.w)}
      ${list('세이브', topBy(e => e.pit.sv), e => e.pit.sv)}
      ${list('탈삼진', topBy(e => e.pit.so), e => e.pit.so)}
      ${list('평균자책 (500이닝)', topBy(e => -era(e.pit), 10, e => e.pit.outs >= 1500), e => `${fmt2(era(e.pit))} (${ipString(e.pit.outs)})`)}
    </div>
    <p class="muted small">명예의 전당은 8단계(시즌·역사)에서 추가됩니다. 은퇴 선수의 기록은 모두 보존됩니다.</p></section>
  ${cards}
  <section class="card"><h3>은퇴 선수</h3>${table(['연도', '선수', '팀', '나이'], s.history.retired.slice().reverse().slice(0, 60).map(r => [r.year, playerLink(s.players[r.id]), teamChip(getTeam(s, r.teamId)), r.age]))}</section>`;
}
