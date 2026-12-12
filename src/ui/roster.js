// 로스터(1군·2군·부상자)와 선수 상세
import { esc, teamChip, playerLink, bar, r, table, money } from './dom.js';
import { userTeam, getTeam } from '../core/game-state.js';
import { POS_KO, defenseAt, FIELD_POSITIONS } from '../engines/player.js';
import { pitchLimit } from '../engines/match.js';
import { avg, obp, slg, ops, era, whip, ipString, fmt3, fmt2 } from '../core/stats.js';

const st = (s, id) => s.seasonStats[id];
const hand = p => `${p.throws === 'L' ? '좌' : '우'}투${p.bats === 'L' ? '좌' : p.bats === 'S' ? '양' : '우'}타`;

function roleOf(t, p) {
  if (!p.isPitcher) return POS_KO[p.pos];
  const d = t.depth || {};
  if (d.closer === p.id) return '마무리';
  if ((d.setup || []).includes(p.id)) return '셋업';
  const i = (d.rotation || []).indexOf(p.id);
  if (i >= 0) return `선발${i + 1}`;
  return p.pos === 'SP' ? '선발(대기)' : '구원';
}

function hitterRows(s, t, list) {
  return list.map(p => {
    const x = st(s, p.id)?.bat;
    return [playerLink(p, p.foreign ? ' <small class="tag">외</small>' : ''), esc(roleOf(t, p)), p.age, hand(p), r(p.ovr), r(p.potential),
      r(p.bat.contact), r(p.bat.power), r(p.bat.eye), r(p.bat.speed), r(defenseAt(p, p.pos)),
      x ? x.g : 0, x ? fmt3(avg(x)) : '-', x ? x.hr : 0, x ? x.rbi : 0, x ? fmt3(ops(x)) : '-', p.injury ? `<span class="neg">${esc(p.injury.name)} ${p.injury.days}일</span>` : ''];
  });
}
function pitcherRows(s, t, list) {
  return list.map(p => {
    const x = st(s, p.id)?.pit;
    return [playerLink(p, p.foreign ? ' <small class="tag">외</small>' : ''), esc(roleOf(t, p)), p.age, hand(p), r(p.ovr), r(p.potential),
      `${p.pitch.velocity}`, r(p.pitch.stuff), r(p.pitch.control), r(p.pitch.stamina), `<span class="${p.fatigue > 40 ? 'neg' : ''}">${Math.round(p.fatigue || 0)}</span>`,
      x ? x.g : 0, x ? `${x.w}-${x.l}` : '-', x ? `${x.sv}/${x.hld}` : '-', x ? ipString(x.outs) : '-', x ? fmt2(era(x)) : '-', p.injury ? `<span class="neg">${esc(p.injury.name)} ${p.injury.days}일</span>` : ''];
  });
}
const H_HEAD = ['이름', '포지션', '나이', '투타', 'OVR', '잠재', '컨택', '파워', '선구', '주력', '수비', '경기', '타율', '홈런', '타점', 'OPS', '상태'];
const P_HEAD = ['이름', '보직', '나이', '투타', 'OVR', '잠재', '구속', '구위', '제구', '체력', '피로', '경기', '승패', '세/홀', '이닝', 'ERA', '상태'];
const POS_ORDER = ['C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF', 'DH'];

function rosterView(s, params) {
  const teamId = params[0] && getTeam(s, params[0]) ? params[0] : s.userTeamId;
  const t = getTeam(s, teamId);
  const tab = params[1] || '1군';
  const all = t.roster.map(id => s.players[id]);
  const list = tab === '부상' ? all.filter(p => p.injury) : all.filter(p => p.squad === tab && !p.injury);
  const pit = list.filter(p => p.isPitcher).sort((a, b) => (roleOf(t, a) > roleOf(t, b) ? 1 : -1) || b.ovr - a.ovr);
  const hit = list.filter(p => !p.isPitcher).sort((a, b) => POS_ORDER.indexOf(a.pos) - POS_ORDER.indexOf(b.pos) || b.ovr - a.ovr);
  const counts = { '1군': all.filter(p => p.squad === '1군').length, '2군': all.filter(p => p.squad === '2군' && !p.injury).length, '부상': all.filter(p => p.injury).length };
  return `<section class="card">
    <div class="row between wrap">
      <h2>${teamChip(t, false)} 로스터</h2>
      <select id="teamSel">${s.teams.map(x => `<option value="${esc(x.id)}" ${x.id === t.id ? 'selected' : ''}>${esc(x.name)}${x.id === s.userTeamId ? ' (내 팀)' : ''}</option>`).join('')}</select>
    </div>
    <div class="tabs">${['1군', '2군', '부상'].map(k => `<a href="#/roster/${esc(t.id)}/${encodeURIComponent(k)}" class="${k === tab ? 'on' : ''}">${k} <small>${counts[k]}</small></a>`).join('')}</div>
    <p class="muted small">1군 엔트리는 현재 감독 AI가 능력·부상 상태로 자동 구성합니다. 수동 등록·말소, 타순·로테이션 직접 설정은 6단계(감독·전술)에서 추가됩니다.</p>
    <h3>투수 (${pit.length})</h3>${table(P_HEAD, pitcherRows(s, t, pit), 'num-tbl')}
    <h3>야수 (${hit.length})</h3>${table(H_HEAD, hitterRows(s, t, hit), 'num-tbl')}
  </section>`;
}

function careerTable(s, p) {
  const rows = p.career.map(c => ({ ...c, cur: false }));
  const cur = st(s, p.id);
  if (cur && !rows.some(c => c.year === s.year)) rows.push({ year: s.year, teamId: cur.teamId, bat: cur.bat, pit: cur.pit, cur: true });
  if (!rows.length) return '<p class="muted">1군 기록이 없습니다.</p>';
  if (p.isPitcher) {
    return table(['연도', '팀', '경기', '선발', '승', '패', '세', '홀', '이닝', '피안타', '피홈런', '볼넷', '삼진', 'ERA', 'WHIP'],
      rows.map(c => [c.year + (c.cur ? '*' : ''), teamChip(getTeam(s, c.teamId)), c.pit.g, c.pit.gs, c.pit.w, c.pit.l, c.pit.sv, c.pit.hld, ipString(c.pit.outs), c.pit.h, c.pit.hr, c.pit.bb, c.pit.so, fmt2(era(c.pit)), fmt2(whip(c.pit))]), 'num-tbl');
  }
  return table(['연도', '팀', '경기', '타석', '타수', '안타', '2루타', '3루타', '홈런', '타점', '득점', '도루', '볼넷', '삼진', '타율', '출루율', '장타율', 'OPS'],
    rows.map(c => [c.year + (c.cur ? '*' : ''), teamChip(getTeam(s, c.teamId)), c.bat.g, c.bat.pa, c.bat.ab, c.bat.h, c.bat.d2, c.bat.d3, c.bat.hr, c.bat.rbi, c.bat.r, c.bat.sb, c.bat.bb, c.bat.so, fmt3(avg(c.bat)), fmt3(obp(c.bat)), fmt3(slg(c.bat)), fmt3(ops(c.bat))]), 'num-tbl');
}

function playerView(s, params) {
  const p = s.players[params[0]];
  if (!p) return '<div class="card">선수를 찾을 수 없습니다.</div>';
  const t = getTeam(s, p.teamId);
  const ratingBlock = (title, items) => `<div class="rblock"><h4>${title}</h4>${items.map(([k, v]) => `<div class="rrow"><span>${k}</span>${bar(v)}</div>`).join('')}</div>`;
  const blocks = [];
  if (p.isPitcher) {
    blocks.push(ratingBlock('투구', [['구위', p.pitch.stuff], ['무브먼트', p.pitch.movement], ['제구', p.pitch.control], ['체력', p.pitch.stamina], ['위기관리', p.pitch.clutch]]));
    blocks.push(ratingBlock('구종', p.pitch.pitches.map(x => [x.type, x.rating])));
    blocks.push(ratingBlock('보직 적성', [['선발', p.pitch.starter], ['불펜', p.pitch.reliever]]));
  } else {
    blocks.push(ratingBlock('타격', [['컨택', p.bat.contact], ['파워', p.bat.power], ['갭 파워', p.bat.gap], ['선구안', p.bat.eye], ['삼진 억제', p.bat.avoidK]]));
    blocks.push(ratingBlock('주루', [['주력', p.bat.speed], ['도루', p.bat.steal], ['주루 센스', p.bat.baserun]]));
    blocks.push(ratingBlock('수비', [['수비 범위', p.field.range], ['포구', p.field.glove], ['송구', p.field.arm], ...(p.pos === 'C' ? [['프레이밍', p.field.framing]] : [])]));
    blocks.push(ratingBlock('포지션 수비력', FIELD_POSITIONS.filter(x => p.field.positions[x]).map(x => [POS_KO[x], defenseAt(p, x)])));
  }
  const splitTxt = p.isPitcher
    ? (p.pitch.split > 2 ? '같은 손 타자에게 강함' : p.pitch.split < -2 ? '반대 손 타자에게 강함' : '좌우 편차 적음')
    : (p.bat.split > 2 ? '반대 손 투수에게 특히 강함' : p.bat.split < -2 ? '좌우 편차 적음(같은 손 투수 상대 양호)' : '평균적 플래툰 편차');
  return `<section class="card player-head" style="--c1:${esc(t?.colors[0] || '#333')};--c2:${esc(t?.colors[1] || '#666')}">
    <div><h2>${esc(p.name)} ${p.retired ? '<span class="tag">은퇴</span>' : ''}</h2>
      <p>${t ? teamChip(t, false) : ''} · ${esc(POS_KO[p.pos])} · ${p.age}세 · ${hand(p)} · ${esc(p.nationality)}${p.foreign ? ' (외국인)' : ''}</p>
      <p class="muted">성격: ${esc(p.personality)} · 1군 경력 ${p.serviceYears}년 · 연봉 ${money(p.salary)} · 부상 위험 ${p.injuryProne >= 65 ? '높음' : p.injuryProne <= 35 ? '낮음' : '보통'}</p>
      ${p.isPitcher ? `<p class="muted">평균 구속 ${p.pitch.velocity}km/h · ${p.pitch.gbTend > 8 ? '땅볼형' : p.pitch.gbTend < -8 ? '뜬공형' : '균형형'} · 한계 투구수 약 ${pitchLimit(p, p.pos === 'SP')}구 · 피로도 ${Math.round(p.fatigue || 0)}</p>` : ''}
      <p class="muted">${esc(splitTxt)}</p>
      ${p.injury ? `<p class="neg">부상: ${esc(p.injury.name)} — 복귀까지 ${p.injury.days}일</p>` : ''}
      ${(p.awards || []).length ? `<p>수상: ${p.awards.map(a => `${a.year} ${esc(a.name)}`).join(', ')}</p>` : ''}
    </div>
    <div class="ovr-box"><span>OVR</span><b>${p.ovr}</b><span>잠재력</span><b>${p.potential}</b></div>
  </section>
  <section class="card"><div class="rgrid">${blocks.join('')}</div></section>
  <section class="card"><h3>시즌별 기록</h3>${careerTable(s, p)}<p class="muted small">* 진행 중인 시즌</p></section>`;
}

export function render(s, view, params) {
  return view === 'player' ? playerView(s, params) : rosterView(s, params);
}

export function bind(root) {
  const sel = root.querySelector('#teamSel');
  if (sel) sel.addEventListener('change', () => { location.hash = `#/roster/${sel.value}/1군`; });
}
