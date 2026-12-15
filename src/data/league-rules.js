// 리그 운영 규칙 기본값 (계약·FA·외국인·샐러리캡·웨이버)
// 원칙: 출처를 확인한 값은 source 에 출처와 적용 연도를 남기고, 확인하지 못한 값은 verified:false 인 "게임 기본 규칙"으로 둔다.
// 모든 값은 state.rules 로 복사되어 세이브마다 바꿀 수 있다(설정값). 금액 단위는 만원.

export const RULE_SOURCES = {
  salaryCap: '헤럴드경제 2025-12-17 기사(KBO 2025시즌 샐러리캡 발표 보도): 2023·2024 114억2638만원, 2025 137억1165만원, 2026~2028 매년 5% 인상(143억9723만원·151억1709만원·158억7294만원). 상위 40명 연봉 + 옵션 실지급액 + FA 계약금 연평균 안분액. 초과 시 1회 초과분 50%, 2회 연속 100%, 3회 연속 150% 제재금(+연속 초과 시 신인 1라운드 지명권 9단계 하락). https://www.heraldk.com/article/2025121723113857729',
  capExclusions: '시대일보 2025-12-18 기사: 상한 기준은 구단별 연봉 상위 40명(선수 연봉, 옵션 실지급액, FA 연평균 계약금 안분액 포함) 합산액이며 "계산 시 외국인·신인 선수는 포함하지 않는다". https://www.sidae.com/article/2025121816091664131',
  faYears: '데일리안 2020-01-22 기사: 2022시즌 종료 후부터 FA 취득 기간 고졸 8년·대졸 7년. 같은 기사에 FA 등급제(A: 구단 연봉 3위·전체 30위 이내, B: 구단 4~10위·전체 31~60위, C: 그 외, 만 35세 이상 신규 FA는 C, 두 번째 FA는 B 보상, 세 번째 이상은 C 보상). https://www.dailian.co.kr/news/view/863244/',
  foreign: '다음(뉴스1 등) 2025-01-22 기사: 2026년부터 아시아쿼터 도입 — 기존 외국인 3명 + 아시아쿼터 1명 총 4명 보유, 모두 한 경기 출장 가능. 아시아쿼터 연봉·계약금·옵션·이적료 합계 최대 20만 달러, 재계약 시 매년 10만 달러까지 인상, 교체 연 1회. https://v.daum.net/v/20250122162549571'
};

// v0.4 추가 출처
Object.assign(RULE_SOURCES, {
  draft: 'OSEN 2025-09-17 기사(2026 KBO 신인 드래프트): "전면 드래프트 방식으로 총 11라운드", 1라운드 지명 순서는 "2024년 구단 순위 역순", 지명 대상자 1,261명 중 최대 110명 지명, 신인 지명권 트레이드 사례 3건·4개 지명권 이동. https://osen.co.kr/article/G1112658699',
  earlyDraft: '스포츠경향 2021-05-25 기사: 2023년 입단 신인(2022년 드래프트)부터 4년제·3년제 대학 2학년 재학생이 드래프트에 참가할 수 있는 얼리 드래프트 시행. https://sports.khan.co.kr/article/202105251500003',
  juniorCollege: '일간스포츠 2022-08-25 기사(얼리 드래프트 시행): "지금까지 대학 2학년 선수가 지명받기 위해서는 2년제 대학의 야구부 소속이 유일한 답이었다", 2023 드래프트부터 4년제 대학 2학년도 별도 신청으로 지명 자격. https://isplus.com/article/view/isp202208250058 / OSEN 2025-09-18 기사: 2년제 부산과기대 선수 2명이 2026 드래프트에서 지명. https://osen.co.kr/article/G1112658693',
  minSalary2027: 'OSEN 2026-01-29 기사(KBO 이사회 규약 개정): 2027년부터 최저 연봉 3,300만원(기존 3,000만원), 구단별 소속선수 정원 65명 → 68명(2026시즌부터). https://osen.co.kr/article/G1112736163'
});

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
  minSalary: { value: 3300, byYear: { 2026: 3000, 2027: 3300 }, verified: true, source: 'minSalary2027', note: '2026년까지 3,000만원, 2027년부터 3,300만원' },
  rosterMax: { value: 68, verified: true, source: 'minSalary2027', note: '구단별 소속선수 정원 68명(2026시즌~). 육성 선수는 별도' },
  rosterTarget: 53,
  tradeDeadline: { value: '07-31', verified: false, note: '정규시즌 트레이드 마감. 게임 기본값' },
  waiver: { days: { value: 7, verified: false, note: '웨이버 공시 기간(일). 게임 기본값' }, priority: 'reverseStandings' },
  offseasonDays: 21,           // 오프시즌 시장 진행 일수 (게임 기본값)
  scouting: { costPerLevel: 1500, actionsPerOffseason: 12, maxLevel: 3 },
  // ---- 신인 드래프트 (v0.4) ----
  draft: {
    verified: true, source: 'draft',
    method: 'reverseStandings',   // 직전 시즌 순위 역순 (출처 확인)
    rounds: 11,                   // 11라운드 (출처 확인)
    snake: { value: false, verified: false, note: '라운드마다 같은 순서. 2라운드 이후 순서 방식은 확인하지 못한 게임 기본값' },
    pickTrading: true,            // 지명권 트레이드 허용 (출처: 2026 드래프트 지명권 이동 사례)
    allowPass: { value: true, verified: false, note: '지명 포기 허용. 게임 기본값' },
    date: { value: '09-01', verified: false, note: '드래프트 일자. 실제 2026 드래프트는 2025-09-17(정규시즌 막바지)에 열렸고, 이 게임의 정규시즌은 9월 중순에 끝나므로 같은 시점(시즌 종료 약 2주 전)인 9월 1일 이후 첫 경기일로 설정. 게임 기본값' },
    earlyEntry: { verified: true, source: 'earlyDraft', collegeYears: 2 },
    juniorCollege: { verified: true, source: 'juniorCollege', years: 2, note: '2년제 대학은 2학년(졸업 예정)에 별도 신청 없이 지명 대상. 졸업 여부 세부 요건은 확인하지 못해 "2학년 = 졸업 예정"으로 처리' },
    juniorCollegeFaAs: { value: '고졸', verified: false, note: '2년제 대학 졸업 선수의 FA 연한 구분(고졸 8년/대졸 7년)은 확인하지 못함. 게임 기본값' },
    earlyUndraftedReturn: { value: true, verified: false, note: '얼리 드래프트 미지명 선수의 대학 복귀 허용. 게임 기본값' },
    rookieContractYears: { value: 1, verified: false, note: '신인 계약 기간(계약금 + 1년 연봉 후 보류 선수). 게임 기본값' },
    signingDeadline: { value: 'offseason', verified: false, note: '신인 계약 마감: 오프시즌 개장 전까지 계약하지 못하면 지명권 소멸. 게임 기본값' },
    passThreshold: { value: 0.35, verified: false, note: 'AI가 지명을 포기하는 기준(남은 후보 가치 비율). 게임 기본값' },
    bonusScale: { value: [50000, 30000, 20000, 15000, 11000, 9000, 7000, 5500, 4500, 4000, 3500], verified: false, note: '라운드별 기준 계약금(만원, 1라운드는 순번이 빠를수록 가산). 게임 기본값' },
    budgetByWealth: { value: { HIGH: 240000, MID: 220000, LOW: 200000 }, verified: false, note: '구단 신인 계약 예산(만원). 게임 기본값' }
  },
  // ---- 육성 · 2군 (v0.4) — 모두 게임 기본값 ----
  development: {
    devRosterMax: { value: 15, verified: false, note: '육성 선수 보유 한도(소속선수 정원과 별도). 게임 기본값' },
    devPromoteFrom: { value: '05-01', verified: false, note: '육성 선수 정식 등록 가능 시작일. 게임 기본값' },
    recallDays: { value: 10, verified: false, note: '1군 말소 후 재등록까지 일수. 게임 기본값' },
    farmGameRatio: { value: 0.75, verified: false, note: '1군 경기일 중 2군 경기가 열리는 비율(간소화 시뮬레이션)' },
    scoutBudgetByWealth: { value: { HIGH: 36000, MID: 30000, LOW: 25000 }, verified: false, note: '연간 아마추어 스카우팅 예산(만원)' },
    scoutCosts: { value: { observe: 300, region: 1500, focus: 800, analysis: 1000, final: 500 }, verified: false, note: '스카우팅 활동 비용(만원)' },
    aiRosterTarget: { value: 60, verified: false, note: 'AI 구단이 시즌 후 정리로 유지하려는 소속선수 수(보유 한도 이내, 게임 기본값). 구단 대부분이 한도까지 채우지 않는 현실을 단순화' },
    emergencyRosterMin: { value: 48, verified: false, note: '시즌 시작 시 이 인원보다 적으면 임시 선수를 자동 보충(드래프트 이전 버전의 자동 입단을 비상용으로만 유지)' }
  },
  // ---- 아마추어 선수 풀 규모 (게임 규모 설정) ----
  // 실제 2026 드래프트 참가자는 1,261명(출처 draft)이지만, 게임에서는 저장 용량·속도를 위해 축소한 규모를 쓴다.
  amateur: {
    hsPerGrade: { value: 150, verified: false, note: '고교 학년별 선수 수(게임 규모)' },
    collegePerGrade: { value: 45, verified: false, note: '대학 학년별 선수 수(게임 규모)' },
    independent: { value: 30, verified: false, note: '독립리그 신규 유입 인원/년(게임 규모)' },
    international: { value: 10, verified: false, note: '해외 출신 신청자/년(게임 규모)' },
    jcPerGrade: { value: 20, verified: false, note: '2년제 대학 학년별 선수 수(게임 규모)' },
    jcRate: { value: 0.12, verified: false, note: '미지명 고교 졸업 선수의 2년제 대학 진학 비율' },
    jcTransferRate: { value: 0.25, verified: false, note: '미지명 2년제 졸업 선수의 4년제 3학년 편입 비율' },
    collegeRate: { value: 0.45, verified: false, note: '미지명 고교 졸업 선수의 대학 진학 비율' },
    independentRate: { value: 0.15, verified: false, note: '미지명 선수의 독립리그 진출 비율' }
  }
};

/** 연도별 최저 연봉(만원) */
export function minSalaryFor(rules, year) {
  const r = rules.minSalary;
  if (r && typeof r === 'object' && r.byYear) {
    const ys = Object.keys(r.byYear).map(Number).sort((a, b) => a - b);
    let v = r.byYear[ys[0]];
    for (const y of ys) if (year >= y) v = r.byYear[y];
    return v;
  }
  return ruleValue(r);
}

export const ruleValue = r => (r && typeof r === 'object' && 'value' in r ? r.value : r);

/** 연도별 샐러리캡(만원) */
export function capFor(rules, year) {
  const c = rules.salaryCap;
  if (c.byYear[year]) return c.byYear[year];
  const years = Object.keys(c.byYear).map(Number).sort((a, b) => a - b);
  const last = years[years.length - 1];
  return Math.round(c.byYear[last] * Math.pow(1 + c.growthAfter, year - last));
}
