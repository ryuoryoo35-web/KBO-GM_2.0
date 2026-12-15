// IndexedDB 저장 시스템
// - 슬롯: 'auto'(자동 저장) + '1'~'3'(수동 저장)
// - 저장할 때 이전 데이터를 같은 트랜잭션 안에서 백업 스토어로 옮김 → 저장 도중 실패해도 기존 세이브가 깨지지 않음
// - 체크섬으로 손상 감지 → 손상 시 최근 백업에서 복구
// - JSON 파일로 내보내기/가져오기 (기기 간 이동·외부 백업)
import { packState, unpackState } from './pack.js';
import { migrate, validateState } from './migration.js';
import { SAVE_VERSION } from '../core/game-state.js';

export const DB_NAME = 'kbo-gm-2';
const DB_VERSION = 1;
export const SLOTS = ['auto', '1', '2', '3'];
const BACKUPS_PER_SLOT = 3;

/** FNV-1a 32bit 해시 (손상 감지용, 보안 목적 아님) */
export function checksum(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

let dbPromise = null;
export function openDb(idb = globalThis.indexedDB) {
  if (!idb) return Promise.reject(new Error('이 브라우저는 IndexedDB를 지원하지 않습니다.'));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('slots')) db.createObjectStore('slots', { keyPath: 'slot' });
      if (!db.objectStoreNames.contains('backups')) {
        const b = db.createObjectStore('backups', { keyPath: 'key' });
        b.createIndex('slot', 'slot');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}
export function _resetDbForTests() { dbPromise = null; }

const reqP = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
const txDone = tx => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('저장이 중단되었습니다.')); });

export function makeMeta(state) {
  const t = state.teams.find(x => x.id === state.userTeamId);
  return {
    teamId: state.userTeamId, teamName: t?.name, year: state.year, phase: state.phase,
    record: t ? `${t.record.w}승 ${t.record.l}패 ${t.record.t}무` : '', dayIndex: state.dayIndex
  };
}

export function serialize(state) {
  const json = JSON.stringify(packState(state)); // v0.7: 은퇴 선수 기록 무손실 압축
  return { json, sum: checksum(json) };
}

/** 변환 전 원본 백업 키 표시 */
export const ORIGINAL_TAG = 'original-v';

/** 슬롯에 저장 */
export async function saveGame(slot, state) {
  if (!SLOTS.includes(slot)) throw new Error(`알 수 없는 슬롯: ${slot}`);
  const errs = validateState(state);
  if (errs.length) throw new Error(`저장 중단 — 데이터 이상: ${errs.join(', ')}`);
  const db = await openDb();
  const { json, sum } = serialize(state);
  const tx = db.transaction(['slots', 'backups'], 'readwrite');
  const slots = tx.objectStore('slots'), backups = tx.objectStore('backups');
  const prev = await reqP(slots.get(slot));
  if (prev) {
    // v0.9: 이전 버전 세이브를 처음 덮어쓸 때는 원본을 '변환 전 원본' 백업으로 따로 남기고 자동 정리 대상에서 뺀다
    // (마이그레이션 결과에 문제가 있어도 원본으로 되돌릴 수 있게).
    if ((prev.version ?? 0) < SAVE_VERSION) backups.put({ ...prev, key: `${slot}:${ORIGINAL_TAG}${prev.version ?? 0}`, slot, original: true });
    backups.put({ ...prev, key: `${slot}:${prev.savedAt}`, slot });
    const keys = (await reqP(backups.index('slot').getAllKeys(slot))).filter(k => !String(k).includes(ORIGINAL_TAG));
    // 새로 넣은 백업 포함 BACKUPS_PER_SLOT 개만 유지
    const all = Array.from(new Set([...keys, `${slot}:${prev.savedAt}`])).sort();
    for (const k of all.slice(0, Math.max(0, all.length - BACKUPS_PER_SLOT))) backups.delete(k);
  }
  const savedAt = new Date().toISOString();
  slots.put({ slot, version: SAVE_VERSION, savedAt, meta: makeMeta(state), sum, json });
  await txDone(tx);
  return { slot, savedAt };
}

function decode(rec) {
  if (!rec) return null;
  if (checksum(rec.json) !== rec.sum) throw new Error('체크섬 불일치(데이터 손상)');
  const state = migrate(unpackState(JSON.parse(rec.json)));
  const errs = validateState(state);
  if (errs.length) throw new Error(errs.join(', '));
  return state;
}

/** 슬롯 불러오기. 손상 시 가장 최근의 정상 백업으로 복구 */
export async function loadGame(slot) {
  const db = await openDb();
  const rec = await reqP(db.transaction('slots').objectStore('slots').get(slot));
  if (!rec) return { state: null };
  try {
    return { state: decode(rec), savedAt: rec.savedAt };
  } catch (e) {
    const backups = await listBackups(slot);
    for (const b of backups) {
      try { return { state: decode(b), savedAt: b.savedAt, recoveredFrom: b.savedAt, error: e.message }; } catch { /* 다음 백업 */ }
    }
    throw new Error(`세이브를 불러올 수 없습니다: ${e.message}`);
  }
}

export async function listBackups(slot) {
  const db = await openDb();
  const all = await reqP(db.transaction('backups').objectStore('backups').index('slot').getAll(slot));
  return all.sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1));
}

export async function restoreBackup(slot, savedAt) {
  const b = (await listBackups(slot)).find(x => x.savedAt === savedAt);
  if (!b) throw new Error('백업을 찾을 수 없습니다.');
  const state = decode(b);
  await saveGame(slot, state);
  return state;
}

export async function listSlots() {
  const db = await openDb();
  const all = await reqP(db.transaction('slots').objectStore('slots').getAll());
  return SLOTS.map(slot => {
    const r = all.find(x => x.slot === slot);
    return r ? { slot, savedAt: r.savedAt, meta: r.meta, version: r.version, size: r.json.length } : { slot, empty: true };
  });
}

export async function deleteSlot(slot) {
  const db = await openDb();
  const tx = db.transaction(['slots', 'backups'], 'readwrite');
  tx.objectStore('slots').delete(slot);
  const keys = await reqP(tx.objectStore('backups').index('slot').getAllKeys(slot));
  for (const k of keys) tx.objectStore('backups').delete(k);
  await txDone(tx);
}

/** 파일 내보내기용 문자열 */
export function exportState(state) {
  const { json, sum } = serialize(state);
  return JSON.stringify({ format: 'kbo-gm-2-save', version: SAVE_VERSION, exportedAt: new Date().toISOString(), sum, data: JSON.parse(json) });
}

/** 파일 가져오기 → 검증된 상태 */
export function importState(text) {
  let obj;
  try { obj = JSON.parse(text); } catch { throw new Error('JSON 파일이 아닙니다.'); }
  if (obj?.format !== 'kbo-gm-2-save' || !obj.data) throw new Error('KBO GM 2.0 세이브 파일이 아닙니다.');
  if (obj.sum && checksum(JSON.stringify(obj.data)) !== obj.sum) throw new Error('파일이 손상되었거나 수정되었습니다(체크섬 불일치).');
  const state = migrate(unpackState(obj.data));
  const errs = validateState(state);
  if (errs.length) throw new Error(`세이브 데이터 이상: ${errs.join(', ')}`);
  return state;
}
