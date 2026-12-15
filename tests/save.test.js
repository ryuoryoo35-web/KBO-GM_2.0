import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { createNewGame, SAVE_VERSION } from '../src/core/game-state.js';
import { simDay } from '../src/core/season.js';
import { saveGame, loadGame, listSlots, listBackups, deleteSlot, exportState, importState, openDb, checksum, restoreBackup } from '../src/storage/save.js';
import { migrate, validateState } from '../src/storage/migration.js';

describe('저장 시스템 (IndexedDB)', () => {
  beforeEach(async () => { for (const s of ['auto', '1', '2', '3']) await deleteSlot(s); });

  it('저장 → 불러오기 결과가 동일', async () => {
    const s = createNewGame({ seed: 1 });
    for (let i = 0; i < 3; i++) simDay(s);
    await saveGame('1', s);
    const { state } = await loadGame('1');
    expect(JSON.stringify(state)).toBe(JSON.stringify(s));
    const slots = await listSlots();
    expect(slots.find(x => x.slot === '1').meta.teamId).toBe(s.userTeamId);
    expect(slots.find(x => x.slot === '2').empty).toBe(true);
  });

  it('덮어쓸 때 이전 세이브는 백업으로 보관 (최대 3개)', async () => {
    const s = createNewGame({ seed: 2 });
    for (let i = 0; i < 5; i++) { simDay(s); await saveGame('auto', s); await new Promise(r => setTimeout(r, 3)); }
    const backups = await listBackups('auto');
    expect(backups.length).toBe(3);
    const restored = await restoreBackup('auto', backups[0].savedAt);
    expect(restored.dayIndex).toBe(4);
  });

  it('데이터 손상 감지 → 최근 백업으로 자동 복구', async () => {
    const s = createNewGame({ seed: 3 });
    simDay(s); await saveGame('2', s);
    await new Promise(r => setTimeout(r, 3));
    simDay(s); await saveGame('2', s);
    const db = await openDb();
    await new Promise((res, rej) => {
      const tx = db.transaction('slots', 'readwrite');
      const st = tx.objectStore('slots');
      const g = st.get('2');
      g.onsuccess = () => { const rec = g.result; rec.json = rec.json.slice(0, -10) + 'XXXXXXXXXX'; st.put(rec); };
      tx.oncomplete = res; tx.onerror = rej;
    });
    const r = await loadGame('2');
    expect(r.recoveredFrom).toBeTruthy();
    expect(r.state.dayIndex).toBe(1);
  });

  it('손상된 상태는 저장을 거부', async () => {
    const s = createNewGame({ seed: 4 });
    s.teams.pop();
    await expect(saveGame('3', s)).rejects.toThrow();
  });

  it('파일 내보내기/가져오기, 변조 감지', () => {
    const s = createNewGame({ seed: 5 });
    const txt = exportState(s);
    expect(importState(txt).seed).toBe(5);
    const obj = JSON.parse(txt); obj.data.year = 1999;
    expect(() => importState(JSON.stringify(obj))).toThrow(/체크섬/);
    expect(() => importState('not json')).toThrow();
  });

  it('버전 변환: 버전 없는 세이브 → 현재 버전', () => {
    const s = createNewGame({ seed: 6 });
    const old = { ...s }; delete old.version; delete old.settings;
    const m = migrate(old);
    expect(m.version).toBe(SAVE_VERSION);
    expect(m.settings.autosave).toBe(true);
    expect(validateState(m)).toEqual([]);
    expect(() => migrate({ ...s, version: 999 })).toThrow();
  });

  it('체크섬은 내용이 바뀌면 달라진다', () => {
    expect(checksum('abc')).not.toBe(checksum('abd'));
  });
});
