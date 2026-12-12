// 야구 규칙 순수 함수 (UI·난수 없음 → 단위 테스트 대상)

/**
 * 볼카운트 진행
 * @param {{balls:number, strikes:number}} c
 * @param {'ball'|'called'|'swinging'|'foul'|'foulbunt'|'hbp'|'inplay'} ev
 * @returns {{balls, strikes, result: null|'bb'|'k_looking'|'k_swinging'|'hbp'|'inplay'}}
 */
export function nextCount(c, ev) {
  let { balls, strikes } = c;
  switch (ev) {
    case 'ball': balls += 1; return { balls, strikes, result: balls >= 4 ? 'bb' : null };
    case 'called': strikes += 1; return { balls, strikes, result: strikes >= 3 ? 'k_looking' : null };
    case 'swinging': strikes += 1; return { balls, strikes, result: strikes >= 3 ? 'k_swinging' : null };
    case 'foul': return { balls, strikes: Math.min(2, strikes + 1), result: null }; // 2스트라이크 이후 파울은 카운트 유지
    case 'foulbunt': strikes += 1; return { balls, strikes, result: strikes >= 3 ? 'k_swinging' : null }; // 2스트라이크 번트 파울은 삼진
    case 'hbp': return { balls, strikes, result: 'hbp' };
    case 'inplay': return { balls, strikes, result: 'inplay' };
    default: throw new Error(`알 수 없는 투구 결과: ${ev}`);
  }
}

/** idx 루(0=1루) 주자가 포스 상태인지: 뒤 루가 모두 차 있으면 포스 */
export function isForced(bases, idx) {
  for (let i = 0; i < idx; i++) if (!bases[i]) return false;
  return true;
}

/**
 * 볼넷·사구·타격방해: 타자 1루, 밀려나는 주자만 한 베이스씩
 * @returns {{ bases, scored: runner[] }}
 */
export function forceAdvance(bases, batter) {
  const [b1, b2, b3] = bases;
  if (!b1) return { bases: [batter, b2, b3], scored: [] };
  if (!b2) return { bases: [batter, b1, b3], scored: [] };
  if (!b3) return { bases: [batter, b1, b2], scored: [] };
  return { bases: [batter, b1, b2], scored: [b3] };
}

/** 모든 주자 n베이스 진루 (폭투·포일·보크 등, n=1) */
export function advanceAll(bases, n = 1) {
  const out = [null, null, null], scored = [];
  for (let i = 2; i >= 0; i--) {
    const r = bases[i];
    if (!r) continue;
    const to = i + n;
    if (to >= 3) scored.push(r); else out[to] = r;
  }
  return { bases: out, scored };
}

/** 홈런: 모든 주자 + 타자 득점 */
export function homeRun(bases, batter) {
  return { bases: [null, null, null], scored: [...[bases[2], bases[1], bases[0]].filter(Boolean), batter] };
}

/** 세이브 상황 판정 (KBO·MLB 공통 규칙 단순화): 리드 1~3점, 또는 동점 주자가 누상·타석·대기타석 */
export function isSaveSituation(lead, runnersOn) {
  return lead >= 1 && (lead <= 3 || lead <= runnersOn + 2);
}

/** 루 상태 라벨 */
export function basesLabel(bases) {
  const on = [0, 1, 2].filter(i => bases[i]).map(i => i + 1);
  if (!on.length) return '주자 없음';
  if (on.length === 3) return '만루';
  return on.map(x => `${x}`).join('·') + '루';
}

/** 공식 규칙 검사: 한 루에 주자 1명, 같은 선수 중복 없음 */
export function validBases(bases) {
  if (!Array.isArray(bases) || bases.length !== 3) return false;
  const ids = bases.filter(Boolean).map(r => r.id);
  return new Set(ids).size === ids.length;
}
