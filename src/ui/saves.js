// 저장 관리: 수동 저장 슬롯, 자동 저장, 백업 복원, 파일 내보내기/가져오기
import { esc, toast } from './dom.js';
import { store, loadSlot, setState, emit } from './store.js';
import { saveGame, listSlots, deleteSlot, listBackups, restoreBackup, exportState, importState } from '../storage/save.js';

export function render(s) {
  return `<section class="card"><h2>저장 관리</h2>
    <p class="muted small">브라우저 IndexedDB에 저장됩니다. 자동 저장은 경기 진행 후마다 실행되고, 덮어쓸 때마다 이전 데이터 3개를 백업으로 보관합니다.
      ${store.lastSaved ? `마지막 자동 저장: ${store.lastSaved.toLocaleTimeString('ko-KR')}` : ''}</p>
    <label class="row"><input type="checkbox" id="autosave" ${s.settings?.autosave !== false ? 'checked' : ''}> 자동 저장 사용</label>
    <div id="slots" class="slot-list"><div class="muted">불러오는 중…</div></div>
  </section>
  <section class="card"><h3>파일 백업</h3>
    <p class="muted small">다른 기기로 옮기거나 브라우저 데이터를 지우기 전에 파일로 내보내 두세요.</p>
    <div class="actions"><button class="btn" id="exportBtn">현재 게임 파일로 내보내기</button>
    <label class="btn ghost file-btn">파일 가져오기<input type="file" id="importFile" accept=".json,application/json" hidden></label></div>
  </section>
  <section class="card"><h3>게임</h3><div class="actions"><button class="btn ghost" id="toTitle">타이틀 화면으로</button></div></section>`;
}

async function drawSlots(root) {
  const el = root.querySelector('#slots');
  const slots = await listSlots();
  const html = [];
  for (const sl of slots) {
    const name = sl.slot === 'auto' ? '자동 저장' : `슬롯 ${sl.slot}`;
    const backups = sl.empty ? [] : await listBackups(sl.slot);
    html.push(`<div class="slot-row">
      <div><b>${name}</b><br>${sl.empty ? '<span class="muted">비어 있음</span>' : `${esc(sl.meta.teamName)} · ${esc(sl.meta.year)} · ${esc(sl.meta.record)}<br><small class="muted">${new Date(sl.savedAt).toLocaleString('ko-KR')} · ${(sl.size / 1024).toFixed(0)}KB</small>`}</div>
      <div class="actions">
        ${sl.slot !== 'auto' ? `<button class="btn small" data-save="${sl.slot}">여기에 저장</button>` : ''}
        ${sl.empty ? '' : `<button class="btn small ghost" data-load="${sl.slot}">불러오기</button><button class="btn small ghost danger" data-del="${sl.slot}">삭제</button>`}
      </div>
      ${backups.length ? `<div class="backups small">백업: ${backups.map(b => `<button class="link" data-restore="${sl.slot}|${esc(b.savedAt)}">${new Date(b.savedAt).toLocaleString('ko-KR')} (${esc(b.meta.record)})${b.original ? ` · 변환 전 원본 v${esc(b.version ?? 0)}` : ''}</button>`).join(' ')}</div>` : ''}
    </div>`);
  }
  el.innerHTML = html.join('');
}

export function bind(root, s) {
  drawSlots(root).catch(e => { root.querySelector('#slots').innerHTML = `<div class="error">${esc(e.message)}</div>`; });
  root.querySelector('#autosave').addEventListener('change', e => { s.settings = { ...(s.settings || {}), autosave: e.target.checked }; toast(e.target.checked ? '자동 저장을 켰습니다.' : '자동 저장을 껐습니다.'); });
  root.querySelector('#slots').addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.save) { if (!confirm(`슬롯 ${b.dataset.save}에 저장할까요? (기존 데이터는 백업됩니다)`)) return; await saveGame(b.dataset.save, store.state); toast('저장했습니다.'); }
      else if (b.dataset.load) { if (!confirm('현재 진행 상황을 이 세이브로 바꿀까요?')) return; const r = await loadSlot(b.dataset.load); toast(r.recoveredFrom ? '손상된 세이브를 백업에서 복구해 불러왔습니다.' : '불러왔습니다.'); location.hash = '#/dashboard'; return; }
      else if (b.dataset.del) { if (!confirm('이 슬롯과 백업을 삭제할까요? 되돌릴 수 없습니다.')) return; await deleteSlot(b.dataset.del); toast('삭제했습니다.'); }
      else if (b.dataset.restore) { const [slot, at] = b.dataset.restore.split('|'); if (!confirm('이 백업으로 되돌릴까요?')) return; setState(await restoreBackup(slot, at)); toast('백업을 복원했습니다.'); location.hash = '#/dashboard'; return; }
      await drawSlots(root);
    } catch (err) { toast(err.message, 4000); }
  });
  root.querySelector('#exportBtn').addEventListener('click', () => {
    const blob = new Blob([exportState(store.state)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `kbo-gm2_${store.state.userTeamId}_${store.state.year}_${store.state.dayIndex}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  root.querySelector('#importFile').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    try { setState(importState(await f.text())); toast('파일을 불러왔습니다.'); location.hash = '#/dashboard'; } catch (err) { toast(err.message, 4000); }
  });
  root.querySelector('#toTitle').addEventListener('click', () => { store.state = null; location.hash = ''; emit(); });
}
