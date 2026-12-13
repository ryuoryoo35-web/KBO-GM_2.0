// 리그 운영 규칙 기본값 (계약·FA·외국인·샐러리캡·웨이버)
// 원칙: 출처를 확인한 값은 source 에 출처와 적용 연도를 남기고, 확인하지 못한 값은 verified:false 인 "게임 기본 규칙"으로 둔다.
// 모든 값은 state.rules 로 복사되어 세이브마다 바꿀 수 있다(설정값). 금액 단위는 만원.

export const RULE_SOURCES = {
  salaryCap: '헤럴드경제 2025-12-17 기사(KBO 2025시즌 샐러리캡 발표 보도): 2023·2024 114억2638만원, 2025 137억1165만원, 2026~2028 매년 5% 인상(143억9723만원·151억1709만원·158억7294만원). 상위 40명 연봉 + 옵션 실지급액 + FA 계약금 연평균 안분액. 초과 시 1회 초과분 50%, 2회 연속 100%, 3회 연속 150% 제재금(+연속 초과 시 신인 1라운드 지명권 9단계 하락). https://www.heraldk.com/article/2025121723113857729',
  capExclusions: '시대일보 2025-12-18 기사: 상한 기준은 구단별 연봉 상위 40명(선수 연봉, 옵션 실지급액, FA 연평균 계약금 안분액 포함) 합산액이며 "계산 시 외국인·신인 선수는 포함하지 않는다". https://www.sidae.com/article/2025121816091664131',
  faYears: '데일리안 2020-01-22 기사: 2022시즌 종료 후부터 FA 취득 기간 고졸 8년·대졸 7년. 같은 기사에 FA 등급제(A: 구단 연봉 3위·전체 30위 이내, B: 구단 4~10위·전체 31~60위, C: 그 외, 만 35세 이상 신규 FA는 C, 두 번째 FA는 B 보상, 세 번째 이상은 C 보상). https://www.dailian.co.kr/news/view/863244/',
  foreign: '다음(뉴스1 등) 2025-01-22 기사: 2026년부터 아시아쿼터 도입 — 기존 외국인 3명 + 아시아쿼터 1명 총 4명 보유, 모두 한 경기 출장 가능. 아시아쿼터 연봉·계약금·옵션·이적료 합계 최대 20만 달러, 재계약 시 매년 10만 달러까지 인상, 교체 연 1회. https://v.daum.net/v/20250122162549571'
};

export const DEFAULT_RULES = {
  version: 1,
  // ---- 샐러리캡 (경쟁균형세) — 출처 확인 ----
  salaryCap: {
    verified: true, source: 'salaryCap',
    byYear: { 2023: 1142638, 2024: 1142638, 2025: 1371165, 2026: 1439723, 2027: 1511709, 2028: 1587294 },
    growthAfter: 0.05,          // 2028 이후는 게임 기본값: 매년 5% 인상 가정(공식 발표 아님)
    topN: 40,                   // 상위 40명
    excludeForeign: true, excludeRookies: true, exclusionSource: 'capExclusions', // 외국인·신인 제외 (출처 확인)
    penaltyRates: [0.5, 1.0, 1.5] // 1회·2회 연속·3회 이상 연속 초과 시 초과분 대비 제재금
  },
  // ---- FA 자격 — 출처 확인(연한·등급). 등록일수 기준·재자격 연한은 미확인 → 게임 기본값 ----
  fa: {
    verified: true, source: 'faYears',
    seasonsHighSchool: 8, seasonsCollege: 7,
    seasonDays: { value: 145, verified: false, note: '1시즌으로 인정하는 1군 등록일수. 게임 기본값(공식 수치 미확인)' },
    requalifySeasons: { value: 4, verified: false, note: 'FA 계약 후 재자격까지 시즌 수. 게임 기본값(미확인)' },
    maxYears: { value: 4, verified: false, note: 'FA 최대 계약 기간. 게임 기본값' },
    gradeA: { teamRank: 3, leagueRank: 30 }, gradeB: { teamRank: 10, leagueRank: 60 }, gradeCAge: 35,
    // 보상: 이 게임은 보상 선수 지명을 구현하지 않고 금전 보상만 적용(단순화). 비율은 위 출처의 '선수 보상 없는 경우' 기준
    compensation: { A: 3.0, B: 2.0, C: 1.5, verifiedNote: 'B 200%, C 150%는 출처 확인. A 300%는 게임 기본값(미확인)' }
  },
  // ---- 외국인 선수 — 보유·출장 인원과 아시아쿼터 상한은 출처 확인. 일반 외국인 금액 상한은 미확인 → 기본값 ----
  foreign: {
    verified: true, source: 'foreign',
    maxForeign: 3, maxAsia: 1, allCanPlay: true,
    asiaMaxUsd: 200000, asiaRaiseUsd: 100000,
    newForeignMaxUsd: { value: 1000000, verified: false, note: '신규 외국인 계약 상한. 게임 기본값(미확인)' },
    usdToManwon: { value: 0.14, verified: false, note: '1달러 = 1,400원 가정 → 0.14만원' },
    replacementsPerYear: 1
  },
  // ---- 기타 게임 기본 규칙 (공식 수치 미확인) ----
  minSalary: { value: 3000, verified: false, note: '최저 연봉 3,000만원. 게임 기본값' },
  rosterMax: { value: 58, verified: false, note: '구단 보유 선수 상한(이 게임의 1·2군 합계). 게임 기본값' },
  rosterTarget: 53,
  tradeDeadline: { value: '07-31', verified: false, note: '정규시즌 트레이드 마감. 게임 기본값' },
  waiver: { days: { value: 7, verified: false, note: '웨이버 공시 기간(일). 게임 기본값' }, priority: 'reverseStandings' },
  offseasonDays: 21,           // 오프시즌 시장 진행 일수 (게임 기본값)
  scouting: { costPerLevel: 1500, actionsPerOffseason: 12, maxLevel: 3 }
};

export const ruleValue = r => (r && typeof r === 'object' && 'value' in r ? r.value : r);

/** 연도별 샐러리캡(만원) */
export function capFor(rules, year) {
  const c = rules.salaryCap;
  if (c.byYear[year]) return c.byYear[year];
  const years = Object.keys(c.byYear).map(Number).sort((a, b) => a - b);
  const last = years[years.length - 1];
  return Math.round(c.byYear[last] * Math.pow(1 + c.growthAfter, year - last));
}
