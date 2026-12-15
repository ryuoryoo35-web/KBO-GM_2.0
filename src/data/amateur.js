// 아마추어(드래프트 대상) 선수 유형 · 지역 · 가상 학교 이름
// 학교 이름은 모두 가상(실존 학교·인물 정보 미사용). 유형은 레지스트리 구조라 새 유형을 추가하기 쉽다.

export const REGIONS = ['서울', '경기', '인천', '강원', '충청', '전라', '경상', '제주'];

/**
 * 아마추어 경력 유형 레지스트리
 * - age: 드래프트 시점 나이 범위
 * - schoolType: 표시용 학교 구분
 * - entry: 'regular'(졸업 예정자 자동 대상) | 'early'(조기 참가 신청 필요) | 'open'(신청자)
 * - quality: 능력 생성 평균·편차(게임 생성 규칙, 공식 수치 아님)
 * - education: FA 연한 판정용 학력 구분
 */
export const AMATEUR_TYPES = {
  high_school: { label: '고등학교 졸업', schoolType: '고등학교', age: [18, 19], entry: 'regular', quality: [-1.2, 3.6], education: '고졸', share: 0.62 },
  junior_college: { label: '2년제 대학 졸업', schoolType: '2년제 대학', age: [20, 21], entry: 'regular', quality: [-1.4, 3.9], education: '전문대졸', share: 0.06, devBias: { ready: 1.5, technical: 1.3, lowCeilingStable: 1.2, highCeilingSlow: 0.6, volatile: 1.2 }, scoutSd: 1.05 },
  four_year_college: { label: '4년제 대학 졸업', schoolType: '4년제 대학', age: [22, 23], entry: 'regular', quality: [-0.8, 3.2], education: '대졸', share: 0.16 },
  early_draft_entry: { label: '4년제 대학 얼리드래프트', schoolType: '4년제 대학', age: [20, 21], entry: 'early', quality: [-0.4, 3.8], education: '고졸', share: 0.05, scoutSd: 1.25 },
  independent_league: { label: '독립리그', schoolType: '독립리그', age: [20, 27], entry: 'open', quality: [-2.5, 3.0], education: '고졸', share: 0.1 },
  international: { label: '해외 출신', schoolType: '해외', age: [18, 25], entry: 'open', quality: [-1.5, 4.2], education: '고졸', share: 0.04 }
};
// 잠재력 보정(potShift): 매년 큰 선수 풀에서 상위 선수를 고르는 구조라 보정 없이는 리그 전체 능력이 해마다 오른다.
// 10시즌 시뮬레이션에서 1군 평균 능력·득점 환경이 v0.3과 비슷하게 유지되도록 맞춘 보정값(게임 밸런스 값).
export const POT_SHIFT = { high_school: -25, junior_college: -23, four_year_college: -23, independent_league: -22, international: -23 };
export const TYPE_ORDER = ['high_school', 'junior_college', 'four_year_college', 'early_draft_entry', 'independent_league', 'international'];
// amateurCareerType 값(선수 경력 유형). 드래프트 참가 유형(draftEntryType: regular/early/open)과는 별개
export const CAREER_TYPES = TYPE_ORDER;
// 아마추어 레벨(level) → 학교 구분
export const LEVEL_SCHOOL = { high_school: '고등학교', junior_college: '2년제 대학', college: '4년제 대학', independent: '독립리그', international: '해외' };

// 성장 유형 (같은 잠재력이라도 성장 경로가 다르다)
export const DEV_TYPES = {
  normal: { label: '보통', rate: 1, vol: 1, headroom: 1 },
  ready: { label: '즉시 전력감', rate: 0.95, vol: 0.8, headroom: 0.55, curBonus: 4 },
  highCeilingSlow: { label: '고잠재 저성장형', rate: 0.72, vol: 1.1, headroom: 1.45, peakShift: 1 },
  lowCeilingStable: { label: '저잠재 고안정형', rate: 1.1, vol: 0.55, headroom: 0.6 },
  athletic: { label: '신체 능력 중심형', rate: 1, vol: 1.15, headroom: 1.05, physical: 10 },
  technical: { label: '기술 중심형', rate: 1, vol: 0.85, headroom: 0.95, skill: 9 },
  volatile: { label: '성장 편차 큼', rate: 1, vol: 1.9, headroom: 1.15 },
  injuryProne: { label: '부상 위험 높음', rate: 0.95, vol: 1.1, headroom: 1, injury: 25 },
  specialist: { label: '특정 능력 특화', rate: 1, vol: 1, headroom: 0.85, special: 16 }
};
export const DEV_TYPE_WEIGHTS = [['normal', 30], ['ready', 10], ['highCeilingSlow', 10], ['lowCeilingStable', 10], ['athletic', 9], ['technical', 9], ['volatile', 9], ['injuryProne', 6], ['specialist', 7]];

const SCHOOL_WORDS = ['한빛', '청솔', '푸른', '새봄', '도담', '누리', '가온', '해오름', '솔빛', '다온', '은하', '하늘', '미르', '라온', '초록', '별빛', '아라', '나래', '단비', '바름'];
const CITY_BY_REGION = { 서울: ['서울'], 경기: ['수원', '성남', '고양', '안산', '부천'], 인천: ['인천'], 강원: ['춘천', '강릉', '원주'], 충청: ['대전', '청주', '천안', '공주'], 전라: ['광주', '전주', '목포', '군산'], 경상: ['대구', '부산', '울산', '마산', '포항'], 제주: ['제주'] };
const INDEP_TEAMS = ['연천 미라클', '성남 블루팬더스', '수원 파인이그스', '가평 웨일스', '파주 챌린저스', '서울 저니맨', '화성 코리요'];
const INTL_ORIGINS = [['미국', '미국 대학'], ['일본', '일본 사회인 야구'], ['대만', '대만 대학'], ['호주', '호주 리그'], ['캐나다', '캐나다 대학'], ['미국', '미국 마이너리그']];

export function schoolNameFor(rng, typeKey, region) {
  const city = rng.pick(CITY_BY_REGION[region] || ['서울']);
  const w = rng.pick(SCHOOL_WORDS);
  if (typeKey === 'high_school') return `${city}${w}고`;
  if (typeKey === 'junior_college') return `${city}${w}전문대`;
  if (typeKey === 'independent_league') return rng.pick(INDEP_TEAMS) + '(가상)';
  if (typeKey === 'international') { const [nation, lv] = rng.pick(INTL_ORIGINS); return `${lv} (${nation})`; }
  return `${city}${w}대`;
}

/** 대학 진학 시 학교 이름 */
export function collegeNameFor(rng, region) { return `${rng.pick(CITY_BY_REGION[region] || ['서울'])}${rng.pick(SCHOOL_WORDS)}대`; }
