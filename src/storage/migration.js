// 세이브 데이터 버전 관리. 저장 형식이 바뀌면 SAVE_VERSION 을 올리고 아래에 변환 함수를 추가한다.
import { SAVE_VERSION } from '../core/game-state.js';

/** MIGRATIONS[n] : 버전 n → n+1 변환 */
export const MIGRATIONS = {
  // 0: 버전 정보가 없던 초기 개발 세이브 → 1
  0: s => ({ ...s, version: 1, settings: s.settings || { autosave: true }, history: s.history || { seasons: [], retired: [] } })
};

export function migrate(data) {
  if (!data || typeof data !== 'object') throw new Error('세이브 데이터 형식이 올바르지 않습니다.');
  let s = data;
  let v = Number.isInteger(s.version) ? s.version : 0;
  if (v > SAVE_VERSION) throw new Error(`이 세이브는 더 새로운 버전(v${v})의 게임에서 만들어졌습니다.`);
  while (v < SAVE_VERSION) {
    const step = MIGRATIONS[v];
    if (!step) throw new Error(`v${v} → v${v + 1} 변환 방법이 없습니다.`);
    s = step(s);
    v = s.version;
  }
  return s;
}

/** 필수 필드 검사 (손상된 세이브 차단) */
export function validateState(s) {
  const errs = [];
  if (!s || typeof s !== 'object') return ['데이터 없음'];
  if (!Array.isArray(s.teams) || s.teams.length !== 10) errs.push('구단 정보 손상');
  if (!s.players || typeof s.players !== 'object') errs.push('선수 정보 손상');
  if (!Array.isArray(s.schedule)) errs.push('일정 정보 손상');
  if (!s.userTeamId || !s.teams?.some(t => t.id === s.userTeamId)) errs.push('내 구단 정보 손상');
  if (s.teams && s.players) for (const t of s.teams) for (const id of t.roster || []) if (!s.players[id]) { errs.push(`${t.name} 로스터에 없는 선수`); break; }
  return errs;
}
