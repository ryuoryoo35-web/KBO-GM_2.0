// UI ↔ 게임 로직 연결: 현재 게임 상태, 진행 명령, 자동 저장
import { createNewGame } from '../core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../core/season.js';
import { advanceOffseasonDay, finishOffseason } from '../core/front-office.js';
import { isDraftDue } from '../engines/draft.js';
import { saveGame, loadGame } from '../storage/save.js';

export const store = {
  state: null,
  busy: false,
  listeners: new Set(),
  lastSaved: null,
  notice: null,
  saveError: null
};

export function onChange(fn) { store.listeners.add(fn); return () => store.listeners.delete(fn); }
export function emit() { for (const fn of store.listeners) fn(store.state); }

export function newGame(userTeamId) {
  store.state = createNewGame({ userTeamId });
  autosave(true);
  emit();
}

export async function loadSlot(slot) {
  const res = await loadGame(slot);
  if (!res.state) throw new Error('빈 슬롯입니다.');
  store.state = res.state;
  emit();
  return res;
}

export function setState(s) { store.state = s; autosave(true); emit(); }

let saveTimer = null;
export function autosave(immediate = false) {
  const s = store.state;
  if (!s || s.settings?.autosave === false) return;
  clearTimeout(saveTimer);
  const run = async () => {
    try { await saveGame('auto', store.state); store.lastSaved = new Date(); store.saveError = null; }
    catch (e) { store.saveError = e.message; console.error(e); }
  };
  if (immediate) return run();
  saveTimer = setTimeout(run, 400);
}

const tick = () => new Promise(r => setTimeout(r, 0));

/**
 * 진행: 정규시즌 n일 / 포스트시즌 n경기
 * stopOnUserGame: 내 경기가 있는 날 직후 멈춤
 */
export async function advance(n = 1, { onProgress } = {}) {
  const s = store.state;
  if (!s || store.busy) return [];
  store.busy = true;
  const out = [];
  try {
    for (let i = 0; i < n; i++) {
      // v0.4: 드래프트 일자에는 진행을 멈추고 사용자가 드래프트를 진행(또는 AI 위임)하게 한다
      if (s.phase === 'regular' && isDraftDue(s)) { store.notice = 'draft'; break; }
      if (s.phase === 'regular') { const r = simDay(s); if (r) out.push(r); }
      else if (s.phase === 'postseason') { const r = simPostseasonGame(s); if (r) out.push(r); }
      else break;
      if (i % 7 === 6) { onProgress && onProgress(i + 1, n); await tick(); }
    }
  } finally {
    store.busy = false;
  }
  autosave();
  emit();
  return out;
}

export async function advanceToEnd(opts) {
  const s = store.state;
  if (s.phase === 'regular') return advance(s.schedule.length - s.dayIndex, opts);
  if (s.phase === 'postseason') return advance(30, opts);
  return [];
}

export function nextSeason() {
  startNextSeason(store.state);
  autosave(true);
  emit();
}

/** 프런트 오피스 명령 실행: 상태 변경 → 자동 저장 → 화면 갱신. 오류는 호출한 화면에서 표시 */
export function act(fn) {
  const r = fn(store.state);
  autosave();
  emit();
  return r;
}

/** 오프시즌 시장 n일 진행 (끝까지 진행하면 시장 마감) */
export function advanceOffseason(n = 1) {
  const s = store.state;
  if (!s || s.phase !== 'offseason' || store.busy) return;
  if (n === Infinity) finishOffseason(s);
  else for (let i = 0; i < n && s.offseason && !s.offseason.done; i++) advanceOffseasonDay(s);
  autosave();
  emit();
}
