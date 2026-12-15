// v0.6 감독 · 코칭스태프 · 전술 기본 데이터
// 능력치는 선수와 같은 1~100 체계(평균 50 안팎). 모든 수치는 게임 기본값이며 실제 KBO 지도자 기록이 아니다.

/** 감독 능력치 */
export const MANAGER_ABILITIES = {
  manage: '선수단 관리', game: '경기 운영', develop: '선수 육성', pitching: '투수 운용', hitting: '타자 운용',
  fieldRun: '수비·주루 지도', control: '선수단 장악력', media: '언론 대응', leadership: '리더십'
};
export const MANAGER_KEYS = Object.keys(MANAGER_ABILITIES);

/** 코치 능력치 */
export const COACH_ABILITIES = {
  hitting: '타격 지도', pitching: '투수 지도', arsenal: '구종 지도', command: '제구 지도', stuff: '구위 지도', breaking: '변화구 지도',
  fielding: '수비 지도', running: '주루 지도', catching: '포수 지도', development: '선수 육성', tactics: '전술 분석', data: '데이터 활용',
  management: '선수 관리', rehab: '재활 관리'
};
export const COACH_KEYS = Object.keys(COACH_ABILITIES);

/**
 * 직책: 역할별 능력 가중치(직책 종합 능력 = 가중 평균). 종합 능력은 v0.5 연봉·효과 계산의 rating 으로 쓰인다.
 * group: coach(1군) · farm(2군) · support(재활) · front(프런트)
 */
export const ROLE_DEFS = {
  manager: { label: '감독', group: 'manager', base: 30000 },
  head: { label: '수석코치', group: 'coach', base: 14000, w: { tactics: 0.3, management: 0.3, development: 0.2, data: 0.2 } },
  pitching: { label: '투수코치', group: 'coach', base: 12000, w: { pitching: 0.3, arsenal: 0.2, command: 0.2, stuff: 0.15, breaking: 0.15 } },
  hitting: { label: '타격코치', group: 'coach', base: 12000, w: { hitting: 0.6, data: 0.2, development: 0.2 } },
  fielding: { label: '수비코치', group: 'coach', base: 9000, w: { fielding: 0.7, tactics: 0.15, development: 0.15 } },
  running: { label: '주루코치', group: 'coach', base: 8000, w: { running: 0.7, tactics: 0.3 } },
  battery: { label: '배터리코치', group: 'coach', base: 8000, w: { catching: 0.6, pitching: 0.2, tactics: 0.2 } },
  farm: { label: '2군 감독', group: 'farm', base: 10000, w: { development: 0.5, management: 0.3, tactics: 0.2 } },
  farmPitching: { label: '2군 투수코치', group: 'farm', base: 7000, w: { pitching: 0.3, development: 0.4, command: 0.15, stuff: 0.15 } },
  farmHitting: { label: '2군 타격코치', group: 'farm', base: 7000, w: { hitting: 0.5, development: 0.5 } },
  trainer: { label: '재활·컨디셔닝 코치', group: 'support', base: 7000, w: { rehab: 0.7, management: 0.3 } },
  scout: { label: '스카우트 팀장', group: 'front', base: 8000, w: { development: 0.4, data: 0.3, tactics: 0.3 } },
  data: { label: '데이터 분석 팀장', group: 'front', base: 8000, w: { data: 0.7, tactics: 0.3 } }
};
export const ROLE_KEYS = Object.keys(ROLE_DEFS);
export const COACH_ROLE_KEYS = ROLE_KEYS.filter(r => ['coach', 'farm', 'support'].includes(ROLE_DEFS[r].group));

/**
 * 감독 성향: 기본 전술 기울기(tilt) + 판단 방식(decide). 어느 성향도 모든 능력치·상황에서 유리하지 않도록
 * 효과는 경기 엔진의 실제 판단(도루·번트·교체·시프트·라인업)에서만 나타난다.
 */
export const PERSONALITIES = {
  aggressive: { label: '공격적', desc: '도루·히트앤드런·추가 진루를 자주 시도하고 장타를 노린다. 주자가 느리면 손해', tilt: { steal: 20, hitAndRun: 15, running: 20, bunt: -15, pinchHit: 10, approach: 'power', hook: -5 } },
  defensive: { label: '수비 중심', desc: '시프트·대수비를 적극 활용하고, 리드 상황 외야를 깊게 둔다', tilt: { shift: 15, defSub: 30, bunt: 10, outfield: 'auto', running: -10 } },
  pitching: { label: '투수 중심', desc: '불펜을 일찍·자주 쓰고 좌우 매치업과 연투 관리를 중시한다', tilt: { hook: 20, bullpenEarly: 25, lefty: 70, maxConsecutive: 2, pitchCap: -8 } },
  data: { label: '데이터 분석', desc: '성공 확률이 높을 때만 작전, 시프트·플래툰·타순 3회차 교체를 많이 쓴다. 번트·고의4구는 적게', tilt: { shift: 30, platoon: 30, bunt: -25, steal: -10, approach: 'obp', ibb: -30, tto: 1 } },
  smallball: { label: '작전 중심', desc: '번트·히트앤드런·런앤히트로 한 점씩 짜낸다. 타선이 강하면 아웃카운트를 낭비할 수 있음', tilt: { bunt: 30, hitAndRun: 25, steal: 10, approach: 'contact', running: 5 } },
  autonomy: { label: '선수 자율', desc: '작전을 줄이고 선수 판단(그린라이트)에 맡긴다. 베테랑 만족도↑, 경험 적은 선수는 판단 실수↑', tilt: { bunt: -20, hitAndRun: -20, steal: 0, hook: -10, greenLight: 1 } },
  veteran: { label: '베테랑 선호', desc: '경험 많은 선수를 먼저 기용한다. 젊은 선수 출전 기회↓', tilt: { hook: -5 }, lineup: { veteran: 3 } },
  youth: { label: '유망주 육성', desc: '잠재력 높은 젊은 선수에게 출전 기회를 준다. 단기 성적은 손해일 수 있음', tilt: { pinchHit: -5 }, lineup: { youth: 3 } },
  star: { label: '스타 중심', desc: '주력 선수를 부진해도 계속 기용하고 대타로 바꾸지 않는다', tilt: { pinchHit: -15, hook: -10 }, lineup: { star: 3 } },
  balanced: { label: '균형형', desc: '상황에 맞춰 무난하게 운영한다', tilt: {} }
};
export const PERSONALITY_KEYS = Object.keys(PERSONALITIES);

/** 전술 항목 기본값 · 범위 (숫자 0~100: 50이 리그 평균 수준) */
export const TACTIC_DEFAULT = {
  // 공격
  approach: 'balanced',   // balanced · power(장타) · obp(출루) · contact(컨택)
  steal: 50, hitAndRun: 50, bunt: 50, running: 50, pinchHit: 50, platoon: 50, greenLight: 0,
  // 수비
  infield: 'auto', outfield: 'auto', shift: 50, buntDefense: 50, holdRunners: 50, defSub: 50, ibb: 50,
  // 투수 운용
  hook: 50, pitchCap: 0, bullpenEarly: 50, lefty: 50, closer: 'save', maxConsecutive: 3, longRelief: 50, tto: 0
};
export const TACTIC_LABELS = {
  approach: '타격 접근', steal: '도루', hitAndRun: '히트앤드런·런앤히트', bunt: '번트', running: '추가 진루', pinchHit: '대타 활용', platoon: '좌우 플래툰', greenLight: '그린라이트(주자 자율)',
  infield: '내야 수비 위치', outfield: '외야 수비 위치', shift: '수비 시프트', buntDefense: '번트 대비', holdRunners: '주자 견제', defSub: '대수비', ibb: '고의4구',
  hook: '투수 교체 시점', pitchCap: '선발 투구 수 한도 조정', bullpenEarly: '불펜 조기 투입', lefty: '좌완 원포인트', closer: '마무리 운용', maxConsecutive: '구원 연투 한도', longRelief: '롱릴리프 활용', tto: '타순 3회차 교체'
};
export const TACTIC_OPTIONS = {
  approach: { balanced: '균형', power: '장타 중심', obp: '출루 중심', contact: '컨택 중심' },
  infield: { auto: '상황별 자동', normal: '정상', in: '전진 수비', dp: '병살 대비' },
  outfield: { auto: '상황별 자동', normal: '정상', deep: '후진 수비', shallow: '전진 수비' },
  closer: { save: '세이브 상황 전담', leverage: '가장 중요한 순간 투입' }
};
export const TACTIC_RANGES = { pitchCap: [-20, 15], maxConsecutive: [1, 3], greenLight: [0, 1], tto: [0, 1] };

/** 전술 프리셋 */
export const TACTIC_PRESETS = {
  attack: { label: '공격형', set: { approach: 'power', steal: 60, hitAndRun: 60, bunt: 25, running: 65, pinchHit: 65, hook: 45, bullpenEarly: 45 } },
  defense: { label: '수비형', set: { approach: 'contact', bunt: 60, shift: 65, defSub: 80, outfield: 'auto', infield: 'auto', buntDefense: 65, holdRunners: 65, running: 40 } },
  balanced: { label: '균형형', set: {} },
  speed: { label: '주루형', set: { approach: 'contact', steal: 80, hitAndRun: 70, running: 75, bunt: 55, greenLight: 1 } },
  pitching: { label: '투수 중심형', set: { hook: 72, bullpenEarly: 75, lefty: 75, maxConsecutive: 2, pitchCap: -10, longRelief: 65, closer: 'leverage' } },
  data: { label: '데이터 분석형', set: { approach: 'obp', steal: 40, bunt: 15, shift: 80, platoon: 80, ibb: 25, tto: 1, hitAndRun: 40 } }
};

/** 선수단 분위기 효과 한도 (경기력 영향은 매우 작게) */
export const CLUBHOUSE = { moraleBatterCap: 1.2, moralePitcherCap: 0.8 };

export const NATIONS = ['한국', '한국', '한국', '한국', '한국', '한국', '한국', '한국', '미국', '일본', '도미니카', '대만'];
