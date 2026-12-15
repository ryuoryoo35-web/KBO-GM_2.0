import { createNewGame } from '../src/core/game-state.js';
import { simDay } from '../src/core/season.js';

const cache = new Map();
/** 한 시즌 정규시즌을 끝까지 돌린 상태 (테스트 간 공유, 읽기 전용으로 사용) */
export function seasonState(seed = 4242) {
  if (!cache.has(seed)) {
    const s = createNewGame({ seed, userTeamId: 'TWI' });
    while (s.phase === 'regular') simDay(s);
    cache.set(seed, s);
  }
  return cache.get(seed);
}
