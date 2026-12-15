// 시작 화면: 새 게임(구단 선택) · 이어하기 · 파일에서 불러오기
import { TEAM_PRESETS } from '../data/teams.js';
import { getStadium } from '../data/stadiums.js';
import { esc, toast } from './dom.js';
import { newGame, loadSlot, setState } from './store.js';
import { listSlots, importState } from '../storage/save.js';

const WEALTH = { HIGH: '재정 상위', MID: '재정 중위', LOW: '재정 하위' };

export function render() {
  return `<div class="start">
    <header class="start-hero">
      <h1>KBO GM <span>2.0</span></h1>
      <p>한국 프로야구 구단 운영 시뮬레이션 · 개발 버전 v0.8.0</p>
    </header>
    <section class="card">
      <h2>이어하기</h2>
      <div id="slotList" class="slot-list"><div class="muted">세이브 확인 중…</div></div>
      <label class="btn ghost file-btn">파일에서 불러오기 (.json)<input type="file" id="importFile" accept=".json,application/json" hidden></label>
    </section>
    <section class="card">
      <h2>새 게임 — 구단 선택</h2>
      <div class="team-grid">
        ${TEAM_PRESETS.map(t => `<button class="team-card" data-team="${esc(t.id)}" style="--c1:${esc(t.colors[0])};--c2:${esc(t.colors[1])}">
          <span class="tc-name">${esc(t.name)}</span>
          <span class="tc-meta">${esc(getStadium(t.stadium).name)}</span>
          <span class="tc-meta">${WEALTH[t.wealth]}</span>
        </button>`).join('')}
      </div>
      <p class="muted small">선수는 모두 가상 인물로 생성됩니다. 같은 구장을 쓰는 잠실 두 구단도 각자 홈 경기를 치릅니다.</p>
    </section>
  </div>`;
}

export function bind(root) {
  root.querySelectorAll('[data-team]').forEach(b => b.addEventListener('click', () => {
    const t = TEAM_PRESETS.find(x => x.id === b.dataset.team);
    if (!confirm(`${t.name} 단장으로 새 게임을 시작할까요?\n(자동 저장 슬롯을 새 게임으로 덮어씁니다. 이전 자동 저장은 백업으로 보관됩니다.)`)) return;
    newGame(t.id);
    location.hash = '#/dashboard';
  }));
  root.querySelector('#importFile').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    try { setState(importState(await f.text())); toast('세이브 파일을 불러왔습니다.'); location.hash = '#/dashboard'; }
    catch (err) { toast(err.message, 4000); }
  });
  listSlots().then(slots => {
    const el = root.querySelector('#slotList');
    const filled = slots.filter(s => !s.empty);
    if (!filled.length) { el.innerHTML = '<div class="muted">저장된 게임이 없습니다.</div>'; return; }
    el.innerHTML = filled.map(s => `<button class="slot" data-slot="${esc(s.slot)}">
      <b>${s.slot === 'auto' ? '자동 저장' : `슬롯 ${esc(s.slot)}`}</b>
      <span>${esc(s.meta.teamName)} · ${esc(s.meta.year)} · ${esc(s.meta.record)}</span>
      <small>${new Date(s.savedAt).toLocaleString('ko-KR')}</small></button>`).join('');
    el.querySelectorAll('[data-slot]').forEach(b => b.addEventListener('click', async () => {
      try {
        const r = await loadSlot(b.dataset.slot);
        if (r.recoveredFrom) toast(`세이브가 손상되어 ${new Date(r.recoveredFrom).toLocaleString('ko-KR')} 백업으로 복구했습니다.`, 5000);
        location.hash = '#/dashboard';
      } catch (err) { toast(err.message, 4000); }
    }));
  }).catch(err => { root.querySelector('#slotList').innerHTML = `<div class="error">${esc(err.message)}</div>`; });
}
