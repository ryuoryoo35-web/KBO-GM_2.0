// 화면 계산 캐시: 같은 게임 상태(같은 수정 번호)에서는 무거운 집계(팀 기록·순위·리더)를 한 번만 계산한다.
// 게임 상태가 바뀌면(진행·명령 실행 → store.rev 증가) 전부 버린다. 계산 결과 자체는 원래 함수 그대로다.
import { standings, teamStats, leaders } from '../core/season.js';

let stamp = null;
const memo = new Map();
let revOf = () => 0;
export function setRevisionSource(fn) { revOf = fn; }

function key(s) { return `${revOf()}|${s.year}|${s.phase}|${s.dayIndex}|${s.offseason?.day ?? ''}|${Object.keys(s.results || {}).length}`; }

export function cached(s, name, fn) {
  const k = key(s);
  if (k !== stamp) { stamp = k; memo.clear(); }
  if (!memo.has(name)) memo.set(name, fn());
  return memo.get(name);
}
export const cStandings = s => cached(s, 'standings', () => standings(s));
export const cTeamStats = s => cached(s, 'teamStats', () => teamStats(s));
export const cLeaders = s => cached(s, 'leaders', () => leaders(s));
export function clearCache() { stamp = null; memo.clear(); }
