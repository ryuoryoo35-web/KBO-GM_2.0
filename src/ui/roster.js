// 로스터(1군·2군·부상자)와 선수 상세
import { careerBlock } from './amateur-career.js';
import { educationLabel } from '../engines/amateur.js';
import { esc, teamChip, playerLink, bar, r, table, money } from './dom.js';
import { userTeam, getTeam } from '../core/game-state.js';
import { POS_KO, defenseAt, FIELD_POSITIONS, PITCH_KO, BAT_DIRECTIONS, growthStage } from '../engines/player.js';
import { daysLeft } from '../engines/injury.js';
import { pitchingStyle } from '../engines/ai.js';
import { pitchLimit } from '../engines/match.js';
import { avg, obp, slg, ops, era, whip, ipString, fmt3, fmt2 } from '../core/stats.js';
import { DEV_TYPES } from '../data/amateur.js';

const st = (s, id) => s.seasonStats[id];
const injTxt = inj => `${esc(inj.name)} · ${esc(inj.phase || '치료')} · ${daysLeft(inj)}일`;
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
      x ? x.g : 0, x ? fmt3(avg(x)) : '-', x ? x.hr : 0, x ? x.rbi : 0, x ? fmt3(ops(x)) : '-', p.injury ? `<span class="neg">${injTxt(p.injury)}</span>` : ''];
  });
}
function pitcherRows(s, t, list) {
  return list.map(p => {
    const x = st(s, p.id)?.pit;
    return [playerLink(p, p.foreign ? ' <small class="tag">외</small>' : ''), esc(roleOf(t, p)), p.age, hand(p), r(p.ovr), r(p.potential),
      `${p.pitch.velocity}`, r(p.pitch.stuff), r(p.pitch.control), r(p.pitch.stamina), `<span class="${p.fatigue > 40 ? 'neg' : ''}">${Math.round(p.fatigue || 0)}</span>`,
      x ? x.g : 0, x ? `${x.w}-${x.l}` : '-', x ? `${x.sv}/${x.hld}` : '-', x ? ipString(x.outs) : '-', x ? fmt2(era(x)) : '-', p.injury ? `<span class="neg">${injTxt(p.injury)}</span>` : ''];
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
    <p class="small">감독 투수 운용: <b>${esc(pitchingStyle(t.tactics?.hook).label)}</b> <span class="muted">(교체 성향 ${t.tactics?.hook ?? 50}/100 — ${esc(pitchingStyle(t.tactics?.hook).desc)})</span></p>
    <p class="muted small">1군 엔트리는 감독 AI가 능력·부상 상태로 자동 구성하며, ${t.id === s.userTeamId ? '<a href="#/dev/farm">1군·2군 관리</a>에서 직접 등록·말소할 수 있습니다' : '내 구단은 육성 메뉴에서 직접 등록·말소할 수 있습니다'}. 타순·로테이션 직접 설정은 이후 단계(감독·전술)에서 추가됩니다.${(t.devRoster || []).length ? ` 육성 선수 ${t.devRoster.length}명은 <a href="#/dev/prospects/${esc(t.id)}">유망주 화면</a>에서 확인하세요.` : ''}</p>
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
    const t2 = p.pitch;
    blocks.push(ratingBlock('투구', [['구위', t2.stuff], ['무브먼트', t2.movement], ['제구', t2.control], ['체력', t2.stamina], ['위기관리', t2.clutch]]));
    blocks.push(ratingBlock('상대·주자', [['좌타자 상대', t2.vsL], ['우타자 상대', t2.vsR], ['견제', t2.pickoff], ['주자 묶기', t2.hold]]));
    blocks.push(ratingBlock('보직 적성', [['선발', t2.aptSP], ['중계', t2.aptRP], ['마무리', t2.aptCL]]));
  } else {
    blocks.push(ratingBlock('타격', [['컨택', p.bat.contact], ['파워', p.bat.power], ['갭 파워', p.bat.gap], ['선구안', p.bat.eye], ['삼진 억제', p.bat.avoidK], ['좌투수 상대', p.bat.vsL], ['우투수 상대', p.bat.vsR]]));
    blocks.push(ratingBlock('주루', [['주력', p.bat.speed], ['도루', p.bat.steal], ['주루 센스', p.bat.baserun]]));
    blocks.push(ratingBlock('수비', [['수비 범위', p.field.range], ['포구', p.field.glove], ['송구', p.field.arm], ...(['SS', '2B'].includes(p.pos) || p.field.positions.SS || p.field.positions['2B'] ? [['병살 처리', p.field.dpTurn]] : []), ...(p.pos === 'C' ? [['프레이밍', p.field.framing]] : [])]));
    blocks.push(ratingBlock('포지션 수비력', FIELD_POSITIONS.filter(x => p.field.positions[x]).map(x => [POS_KO[x], defenseAt(p, x)])));
  }
  const pitchTable = p.isPitcher
    ? `<section class="card"><h3>구종</h3>${table(['구종', '구속(km/h)', '위력', '제구', '구사율'], p.pitch.pitches.map(x => [esc(x.name || PITCH_KO[x.type]), x.velo, r(x.power), r(x.control), `${Math.round(x.usage)}%`]), 'num-tbl')}</section>`
    : '';
  const dev = p.lastDev;
  const devTxt = dev ? `${dev.year} 시즌 후 성장: OVR ${dev.before} → ${dev.after} (${dev.delta >= 0 ? '+' : ''}${dev.delta.toFixed(1)})` : '';
  const injHist = (p.injuryHistory || []).slice(0, 8);
  const subPos = (p.field.subPositions || []).filter(x => POS_KO[x]).map(x => POS_KO[x]).join(', ');
  return `<section class="card player-head" style="--c1:${esc(t?.colors[0] || '#333')};--c2:${esc(t?.colors[1] || '#666')}">
    <div><h2>${esc(p.name)} ${p.retired ? '<span class="tag">은퇴</span>' : ''}${p.hof ? ` <span class="tag hof">명예의 전당 ${p.hof.year}</span>` : ''}</h2>
      <p>${t ? teamChip(t, false) : ''} · ${esc(POS_KO[p.pos])} · ${p.age}세 · ${hand(p)} · ${esc(p.nationality)}${p.foreign ? ' (외국인)' : ''}</p>
      <p class="muted">성격: ${esc(p.personality)}${p.foreign ? '' : ` · 학력 ${esc(educationLabel(p))}`} · 1군 경력 ${p.serviceYears}년 · 연봉 ${money(p.salary)} · 부상 위험 ${p.injuryProne >= 65 ? '높음' : p.injuryProne <= 35 ? '낮음' : '보통'}</p>
      <p class="muted">${p.heightCm}cm · ${p.weightKg}kg ${p.retired ? ` · ${p.retiredYear ?? ''} 은퇴` : ` · 성장 단계: ${esc(growthStage(p.age))} · 컨디션 ${Math.round(p.condition ?? 100)} · 피로도 ${Math.round(p.fatigue || 0)} · 사기 ${Math.round(p.morale ?? 70)}`}</p>
      ${p.isPitcher
        ? `<p class="muted">직구 평균 ${p.pitch.velocity}km/h · ${p.pitch.gbTend > 8 ? '땅볼형' : p.pitch.gbTend < -8 ? '뜬공형' : '균형형'} · 한계 투구수 약 ${pitchLimit(p, p.pos === 'SP')}구</p>`
        : `<p class="muted">타격 유형: ${esc(p.bat.style || '-')} · 타구 방향: ${esc(BAT_DIRECTIONS[p.bat.direction] || '-')}${subPos ? ` · 보조 포지션: ${esc(subPos)}` : ''}</p>`}
      ${devTxt ? `<p class="muted">${esc(devTxt)}</p>` : ''}
      ${p.injury ? `<p class="neg">부상: ${injTxt(p.injury)} 남음 (부위: ${esc(p.injury.part || '-')})</p>` : ''}
      ${p.reinjury && (s.dayNo ?? 0) <= p.reinjury.until ? `<p class="neg small">복귀 직후 — ${esc(p.reinjury.part)} 재발 위험 기간</p>` : ''}
      ${(p.awards || []).length ? `<p>수상: ${p.awards.map(a => `${a.year} ${esc(a.name)}`).join(', ')}</p>` : ''}
    </div>
    <div class="ovr-box"><span>OVR</span><b>${p.ovr}</b><span>잠재력</span><b>${p.potential}</b></div>
  </section>
  <section class="card"><div class="rgrid">${blocks.join('')}</div></section>
  ${pitchTable}
  ${injHist.length ? `<section class="card"><h3>부상 이력</h3>${table(['시즌', '부상', '부위', '결장 예상'], injHist.map(h => [h.year ?? '-', esc(h.name), esc(h.part || '-'), `${h.days}일`]))}</section>` : ''}
  <section class="card"><h3>시즌별 기록</h3>${careerTable(s, p)}<p class="muted small">* 진행 중인 시즌</p></section>
  ${youthBlock(s, p)}`;
}

/** v0.4: 입단 경로 · 성장 유형 · 2군 기록 */
function youthBlock(s, p) {
  const parts = [];
  if (p.draft) parts.push(`<p class="small">입단: ${p.draft.year} ${p.draft.round ? `신인 드래프트 ${p.draft.round}라운드 (전체 ${p.draft.no}순위) · 계약금 ${money(p.draft.bonus || 0)}` : '육성 선수 계약'}${p.amateur ? ` · 출신 ${esc(p.amateur.schoolName)}` : ''} · <a href="#/draft/player/${esc(p.id)}">아마추어 경력</a></p>`);
  if (p.devType || p.potRatings) parts.push(`<p class="small">성장 유형: ${esc(DEV_TYPES[p.devType]?.label || '-')}${p.potRatings ? ` · 능력치별 잠재력 ${Object.entries(p.potRatings).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}</p>`);
  if (p.conversion) parts.push(`<p class="small">포지션 전환: ${esc(POS_KO[p.conversion.from])} → ${esc(POS_KO[p.conversion.to])} ${p.conversion.done ? (p.conversion.success ? '성공' : '실패/중단') : `진행 중 (${Math.floor(p.conversion.progress)}/${p.conversion.required}일)`}</p>`);
  if (p.devHistory?.length) parts.push(`<p class="small"><a href="#/dev/history/${esc(p.id)}">성장 이력 보기</a> (최근: ${p.devHistory[p.devHistory.length - 1].year} OVR ${p.devHistory[p.devHistory.length - 1].ovr.join(' → ')})</p>`);
  const cur = s.farm?.stats?.[p.id];
  const rows = [...(p.farmCareer || []), ...(cur && !s.farm.closed ? [{ year: s.farm.year, teamId: cur.teamId, bat: cur.bat, pit: cur.pit, cur: true }] : [])];
  if (rows.length) {
    parts.push('<h4>2군 기록</h4>' + (p.isPitcher
      ? table(['연도', '팀', '경기', '선발', '승', '패', '이닝', 'ERA', '삼진', '볼넷'], rows.filter(x => x.pit).map(x => [x.year + (x.cur ? '*' : ''), teamChip(getTeam(s, x.teamId)), x.pit.g, x.pit.gs, x.pit.w, x.pit.l, ipString(x.pit.outs), x.pit.outs ? fmt2(x.pit.er * 27 / x.pit.outs) : '-', x.pit.so, x.pit.bb]), 'num-tbl')
      : table(['연도', '팀', '경기', '타석', '타율', '홈런', '타점', '볼넷', '삼진'], rows.filter(x => x.bat).map(x => [x.year + (x.cur ? '*' : ''), teamChip(getTeam(s, x.teamId)), x.bat.g, x.bat.pa, fmt3(x.bat.h / Math.max(1, x.bat.ab)), x.bat.hr, x.bat.rbi, x.bat.bb, x.bat.so]), 'num-tbl')));
  }
  if (p.amateur) parts.push(`<details><summary class="small">아마추어 경력 · 유형별 기록</summary>${careerBlock(p)}</details>`);
  return parts.length ? `<section class="card"><h3>입단·육성</h3>${parts.join('')}</section>` : '';
}

export function render(s, view, params) {
  return view === 'player' ? playerView(s, params) : rosterView(s, params);
}

export function bind(root) {
  const sel = root.querySelector('#teamSel');
  if (sel) sel.addEventListener('change', () => { location.hash = `#/roster/${sel.value}/1군`; });
}
