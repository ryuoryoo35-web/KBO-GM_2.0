// v0.5 구단 재정 규칙 · 기준값
// 금액 단위: 만원(정수). 입장권·상품 단가만 원 단위.
// verified: true 는 출처로 확인한 값, false 는 게임 기본값(설정에서 변경 가능). 확인하지 못한 값을 실제 KBO 수치라고 주장하지 않는다.

export const FINANCE_SOURCES = {
  attendance2025: '뉴시스 2025-09-27: 2025 KBO리그 703경기 누적 관중 1201만9267명, 경기당 평균 1만7097명, 좌석 점유율 82.9%, 매진 321경기(9/27 기준 중간 집계). https://mobile.newsis.com/view/NISX20250927_0003346770',
  clubRevenue2025: '세계일보 2026-04-30: 2025년 10개 구단 총매출 합계 약 7795억원, 삼성 매출 948억3000만원, 롯데 입장 수입 232억원·상품·사업 수입 249억원·모기업 의존도 26.2%, 10개 구단 중 5개 구단 영업이익 흑자. https://www.segye.com/newsView/20260430500162',
  postseasonShare: '헤럴드경제 2025-10-31: 포스트시즌 입장 수입에서 제반 비용(약 43~45% 추정)을 뺀 배당금 중 정규시즌 1위가 먼저 20%, 나머지를 한국시리즈 우승 50%·준우승 24%·PO 패배 14%·준PO 패배 9%·WC 패배 3%로 배분. 2025 포스트시즌 입장 수익 약 157억원. https://www.heraldk.com/article/2025103115424835195'
};

export const FINANCE_RULES = {
  // ---- 입장권 ----
  ticket: {
    basePrice: { value: 15000, verified: false, note: '기본 평균 입장권 가격(원). 실제 평균 객단가는 확인하지 못함' },
    minPrice: { value: 6000, verified: false, note: '설정 가능한 최저 가격(원)' },
    maxPrice: { value: 45000, verified: false, note: '설정 가능한 최고 가격(원)' },
    baseOccupancy: { value: 0.64, verified: false, note: '기준 좌석 점유율(인기·성적 평균 구단, 기준 가격). 2025 실제 리그 평균 82.9%(출처 attendance2025)를 참고한 게임 보정값' },
    elasticity: { value: 1.2, verified: false, note: '가격 탄력성(가격 10% 인상 → 수요 약 12% 감소, 매진이 아니면 가격 인상이 오히려 수입을 줄일 수 있음)' },
    weekday: { value: { 0: 1.12, 1: 0.85, 2: 0.86, 3: 0.88, 4: 0.92, 5: 1.02, 6: 1.18 }, verified: false, note: '요일별 수요(0=일). 게임 기본값' },
    holidays: { value: ['03-01', '05-01', '05-05', '06-06', '08-15', '10-03', '10-09'], verified: false, note: '양력 고정 공휴일만(설·추석 등 음력 공휴일은 미반영)' },
    holidayMult: { value: 1.15, verified: false }
  },
  // ---- 중계권·리그 배당 ----
  league: {
    mediaPool: { value: 5000000, verified: false, note: '리그 중계권·통합 마케팅 배분 총액(만원/년). 실제 배분 구조를 확인하지 못해 게임 기본값' },
    equalShare: { value: 0.8, verified: false, note: '균등 배분 비율. 나머지는 정규시즌 순위 비례' },
    postseasonCostRate: { value: 0.44, verified: false, note: '포스트시즌 입장 수입 중 제반 비용 비율(출처 postseasonShare의 "약 43~45% 추정")' },
    postseasonShare: { value: { regularFirst: 0.2, champion: 0.5, runnerUp: 0.24, poLoser: 0.14, spoLoser: 0.09, wcLoser: 0.03 }, verified: true, source: 'postseasonShare' },
    postseasonPriceMult: { value: 1.8, verified: false, note: '포스트시즌 입장권 가격 배율' }
  },
  // ---- 운영비(만원) ----
  operations: {
    travelPerKm: { value: 1.6, verified: false, note: '원정 이동비(만원/km, 선수단 전체 버스·장비)' },
    lodgingPerNight: { value: 2600, verified: false, note: '원정 숙박비(만원/박, 선수단 전체)' },
    mealsPerPlayerDay: { value: 6, verified: false, note: '선수단 식비(만원/인·일, 1·2군·육성 포함)' },
    trainingPerDay: { value: 650, verified: false, note: '훈련 비용(만원/일, 시즌 중)' },
    equipmentPerMonth: { value: 3500, verified: false, note: '장비 구입(만원/월)' },
    medicalPerInjuredDay: { value: 25, verified: false, note: '의료·재활(만원/부상 선수·일)' },
    stadiumPerHomeGame: { value: 4500, verified: false, note: '홈경기 구장 운영(경기 진행 인력·경비·청소·전기·구장 사용료, 만원/경기)' },
    miscPerMonth: { value: 20000, verified: false, note: '기타 운영비(보험·행정·IT·법무 등, 만원/월)' },
    offseasonMonthly: { value: 26000, verified: false, note: '비시즌(11~2월) 월 고정 운영비(만원/월)' }
  },
  // ---- 부채 ----
  debt: {
    bankRate: { value: 0.055, verified: false, note: '일반 대출 연 이율' },
    emergencyRate: { value: 0.095, verified: false, note: '현금 부족 시 자동 단기 차입 연 이율' },
    termYears: { value: 3, verified: false }
  },
  // ---- 시작 자금(만원) ----
  startCash: { value: { HIGH: 1500000, MID: 1000000, LOW: 700000 }, verified: false, note: '새 게임 시작 시 보유 현금' },
  // ---- 시장 규모(연고지) ----
  market: { value: { 서울: 1.25, 인천: 1.02, 수원: 1.0, 부산: 1.08, 대구: 1.02, 광주: 0.96, 대전: 0.95, 창원: 0.86 }, verified: false, note: '연고지 시장 규모 지수(게임 기본값)' },
  // ---- 모기업 광고(주 스폰서) 기준액(만원/년) ----
  parentSponsor: { value: { HIGH: 1300000, MID: 1000000, LOW: 750000 }, verified: false, note: '모기업·계열사 광고 계약 기준액(만원/년). 실제 구단별 금액은 공개 자료로 확인하지 못함(출처 clubRevenue2025는 모기업 의존도 추세만 확인)' },
  // ---- 스폰서 ----
  sponsor: {
    slots: { value: 4, verified: false, note: '모기업 외 일반 스폰서 계약 슬롯 수' },
    baseAnnual: { value: 90000, verified: false, note: '일반 스폰서 1건 기준 연간 금액(만원)' },
    offersPerSlot: { value: 2, verified: false }
  },
  // ---- 투자 기준액(만원/년): 이 금액을 쓰면 효과 배율 1.0 ----
  investment: {
    developmentRef: { value: 250000, verified: false, note: '육성 투자 기준액(2군·육성군 훈련 프로그램·장비·인력)' },
    marketingRef: { value: 150000, verified: false, note: '마케팅 기준액' },
    facilitiesRef: { value: 150000, verified: false, note: '시설 투자 기본 예산' }
  },
  // ---- 인건비(만원/년) ----
  staff: {
    frontOffice: { value: { HIGH: 650000, MID: 550000, LOW: 480000 }, verified: false, note: '프런트(운영·홍보·마케팅·관리) 인건비 총액' },
    assistants: { value: 150000, verified: false, note: '보조 코치·전력분석원·불펜 포수 등 보조 인력 인건비 총액' }
  },
  // ---- 관중 수요 계수 (모두 게임 기본값) ----
  attendance: {
    popularityWeight: { value: 0.9, verified: false, note: '구단 인기도 영향(인기 0→0.55배, 100→1.45배)' },
    satisfactionWeight: { value: 0.4, verified: false, note: '팬 만족도 영향(0→0.8배, 100→1.2배)' },
    recordWeight: { value: 0.3, verified: false, note: '시즌 승률 영향(.000→0.85배, 1.000→1.15배)' },
    last10Step: { value: 0.012, verified: false, note: '최근 10경기 1승당 수요 변화' },
    rankStep: { value: 0.012, verified: false, note: '순위 1단계당 수요 변화(1위 +6%)' },
    rivalMult: { value: 1.1, verified: false, note: '라이벌전 수요 배율' },
    opponentWeight: { value: 0.2, verified: false, note: '상대 구단 인기 영향' },
    starWeight: { value: 0.2, verified: false, note: '양 팀 스타 선수 영향' },
    marketWeight: { value: 0.5, verified: false, note: '연고지 시장 규모 반영 비율' },
    noise: { value: 0.1, verified: false, note: '경기별 결정적 변동 폭(±5%)' },
    postseasonDemand: { value: 2.2, verified: false, note: '포스트시즌 수요 배율' }
  },
  // ---- 상품 판매 ----
  merch: {
    perFan: { value: 2400, verified: false, note: '관중 1인당 기준 구매액(원)' },
    starPerPoint: { value: 30, verified: false, note: '스타 파워 1점당 경기당 선수 개인 상품 판매(만원)' },
    monthlyBase: { value: 14000, verified: false, note: '온라인·매장 월 기준 판매(만원)' },
    starMonthly: { value: 120, verified: false, note: '스타 파워 1점당 월 판매(만원)' },
    postseasonMult: { value: 1.5, verified: false, note: '포스트시즌 경기 상품 판매 배율' }
  },
  // ---- 시설 ----
  facilities: {
    costScale: { value: 1, verified: false, note: '시설 공사비 배율(시설별 기준표 × 배율)' },
    maintScale: { value: 1, verified: false, note: '시설 유지비 배율' },
    effects: { value: { attendance: 0.045, priceTolerance: 0.06, merch: 0.03, trainAll: 0.025, trainField: 0.04, trainPhysical: 0.04, injuryWeight: 0.025, injuryMedical: 0.03, healSpeed: 0.06, farmGrowth: 0.04, analysisError: 0.08, scoutError: 0.07, discovery: 0.12 }, verified: false, note: '레벨 1단계당 효과(레벨 3 기준 1.0)' },
    developmentEffect: { value: 0.08, verified: false, note: '육성 투자액이 기준액 대비 2배일 때 성장 효율 +8%(최대 ±8%)' }
  },
  // ---- 코칭스태프 기준 연봉(만원/년, 능력 50 기준. 능력 15 오를 때마다 2배) ----
  staffSalary: {
    base: { value: { manager: 30000, head: 14000, pitching: 12000, hitting: 12000, fielding: 9000, running: 8000, battery: 8000, farm: 10000, farmPitching: 7000, farmHitting: 7000, scout: 8000, data: 8000, trainer: 7000 }, verified: false, note: '보직별 기준 연봉. 실제 KBO 코치 연봉은 확인하지 못함' },
    doublingPoints: { value: 15, verified: false }
  },
  // ---- 모기업 지원 조정 · 경제 지수 · 신용 ----
  parentSupport: {
    adjustRate: { value: 0.6, verified: false, note: '직전 손익이 목표와 다른 만큼 다음 해 지원에서 조정하는 비율' },
    cashTargetRate: { value: 0.3, verified: false, note: '목표 보유 현금(매출 대비)' },
    cashDrainRate: { value: 0.25, verified: false, note: '목표 초과·부족 현금을 한 해에 조정하려는 비율' },
    minRate: { value: 0.1, verified: false, note: '지원 하한(기준액 대비)' },
    maxRate: { value: 1.6, verified: false, note: '지원 상한(기준액 대비)' }
  },
  econ: { growthShare: { value: 0.6, verified: false, note: '샐러리캡 인상률 중 리그 수입 기준액(중계권·스폰서·모기업)에 반영되는 비율' } },
  credit: { value: { base: 0.25, popularity: 0.15, trust: 0.15 }, verified: false, note: '신용 한도 = 직전 매출 × (base + 인기/100×popularity + 신뢰/100×trust)' },
  // ---- 팬 ----
  fans: {
    winGain: { value: 0.32, verified: false }, lossDrop: { value: 0.3, verified: false }, rivalMult: { value: 1.6, verified: false }, homeMult: { value: 1.15, verified: false },
    priceTolerance: { value: 1.15, verified: false, note: '기준 가격 대비 이 배율을 넘으면 만족도 목표치 하락' },
    pricePenalty: { value: 25, verified: false, note: '기준 가격 초과 비율 1당 만족도 목표치 하락' },
    reversion: { value: 0.02, verified: false, note: '하루 만족도 회귀 속도' }
  },
  // ---- 구단주 · 재정 건전성 ----
  owner: {
    reserveRate: { value: 0.06, verified: false, note: '최소 보유 현금(직전 시즌 매출 대비). 영입 가능 자금 계산 시 제외' },
    bailoutTrustHit: { value: 20, verified: false, note: '자본잠식(현금이 신용 한도 절반 이상 마이너스) 시 모기업 긴급 증자 — 구단주 신뢰도 하락' },
    goalSuccess: { value: 6, verified: false, note: '목표 1개 달성 시 신뢰도 상승' },
    goalFail: { value: 7, verified: false, note: '목표 1개 실패 시 신뢰도 하락(구단주 인내심으로 나눔)' },
    facilityBlockTrust: { value: 30, verified: false, note: '이 신뢰도 미만이면 시설 투자 보류' },
    warningTrust: { value: 25, verified: false, note: '해임 경고 신뢰도' },
    fireTrust: { value: 12, verified: false, note: '2년 연속 이 신뢰도 미만이면 해임 통보' },
    surplusReserve: { value: 0.5, verified: false, note: 'v0.9 모기업 정산: 시즌 마감 때 (현금-부채)가 그해 매출의 이 비율을 넘으면 초과분 일부를 모기업이 회수(지원금 축소·배당). 자본잠식 긴급 증자와 대칭' },
    surplusReturn: { value: 0.5, verified: false, note: 'v0.9 모기업 정산: 초과분 중 회수 비율' }
  }
};

// ---- 시설 8종 ----
export const FACILITY_TYPES = {
  stadium: { label: '홈구장', cost: [0, 0, 600000, 900000, 1400000, 2000000], maint: [0, 120000, 160000, 210000, 270000, 340000], effect: '관중 수요·가격 저항 완화·상품 판매' },
  indoor: { label: '실내 연습장', cost: [0, 0, 150000, 220000, 320000, 450000], maint: [0, 12000, 18000, 25000, 33000, 42000], effect: '악천후에도 훈련 유지: 전체 훈련 효율' },
  outdoor: { label: '야외 훈련장', cost: [0, 0, 120000, 180000, 260000, 360000], maint: [0, 10000, 15000, 21000, 28000, 36000], effect: '수비·주루 훈련 효율' },
  weight: { label: '웨이트 트레이닝 시설', cost: [0, 0, 100000, 160000, 240000, 340000], maint: [0, 8000, 12000, 17000, 23000, 30000], effect: '신체 능력(파워·구속·체력) 훈련 효율, 부상 위험 감소' },
  medical: { label: '재활·의료 시설', cost: [0, 0, 140000, 210000, 300000, 420000], maint: [0, 12000, 18000, 25000, 33000, 43000], effect: '부상 회복 속도·부상 위험 감소' },
  farm: { label: '2군 훈련 시설', cost: [0, 0, 160000, 240000, 340000, 470000], maint: [0, 14000, 20000, 28000, 37000, 48000], effect: '2군·육성 선수 성장 효율' },
  data: { label: '데이터 분석 시설', cost: [0, 0, 90000, 140000, 210000, 300000], maint: [0, 8000, 12000, 17000, 23000, 30000], effect: '외국인·아마추어 정밀 분석 정확도' },
  scout: { label: '스카우트 시설', cost: [0, 0, 80000, 120000, 180000, 260000], maint: [0, 7000, 10000, 14000, 19000, 25000], effect: '아마추어 평가 정확도·발견 범위' }
};
export const FACILITY_KEYS = Object.keys(FACILITY_TYPES);
export const FACILITY_MAX = 5;

// ---- 구단주 성향 ----
export const OWNER_TYPES = {
  win_now: { label: '우승 지향형', split: { player: 0.46, coaching: 0.12, scouting: 0.05, development: 0.06, marketing: 0.07, facilities: 0.08, operations: 0.16 }, goals: ['rank', 'postseason', 'champion'], patience: 0.8 },
  stable: { label: '재정 안정형', split: { player: 0.38, coaching: 0.11, scouting: 0.05, development: 0.06, marketing: 0.08, facilities: 0.06, operations: 0.26 }, goals: ['profit', 'payroll', 'attendance'], patience: 1.1 },
  youth: { label: '유망주 육성형', split: { player: 0.36, coaching: 0.13, scouting: 0.08, development: 0.1, marketing: 0.06, facilities: 0.1, operations: 0.17 }, goals: ['prospects', 'rank', 'profit'], patience: 1.2 },
  star: { label: '스타 선수 영입형', split: { player: 0.48, coaching: 0.1, scouting: 0.05, development: 0.05, marketing: 0.1, facilities: 0.06, operations: 0.16 }, goals: ['attendance', 'postseason', 'rank'], patience: 0.9 },
  long_term: { label: '장기 투자형', split: { player: 0.38, coaching: 0.12, scouting: 0.07, development: 0.08, marketing: 0.07, facilities: 0.13, operations: 0.15 }, goals: ['prospects', 'attendance', 'profit'], patience: 1.3 }
};
export const BUDGET_KEYS = ['player', 'coaching', 'scouting', 'development', 'marketing', 'facilities', 'operations'];
export const BUDGET_KO = { player: '선수단 운영', coaching: '코칭스태프', scouting: '스카우트', development: '선수 육성', marketing: '마케팅', facilities: '시설 투자', operations: '기타 운영비' };

// ---- 거래 분류 ----
export const INCOME_CATS = { ticket: '입장권', sponsor: '스폰서', broadcast: '중계권·리그 배당', merch: '상품 판매', postseason: '포스트시즌 배당', event: '이벤트', compRecv: '보상금·이적료 수령', ownerCapital: '모기업 증자' };
export const EXPENSE_CATS = {
  salary: '국내 선수 연봉', foreign: '외국인 선수 연봉', bonus: '계약금', options: '옵션·인센티브', release: '방출 잔여 보장액', compPaid: '보상금 지급', penalty: '샐러리캡 제재금',
  staff: '코칭스태프 인건비', front: '프런트 인건비', travel: '원정 이동', lodging: '숙박', meals: '식비', training: '훈련', equipment: '장비', medical: '의료·재활', stadium: '구장 운영·유지보수', misc: '기타 운영비',
  scouting: '스카우트', development: '육성 투자', marketing: '마케팅', facilityInvest: '시설 투자', facilityMaint: '시설 유지비', interest: '이자'
};
// 재정 거래 중 손익이 아닌 자금 흐름(대출 실행·상환)
export const FLOW_CATS = { loanIn: '차입', loanRepay: '대출 상환', ownerReturn: '모기업 정산(잉여 현금 회수)' };
/** 현금이 줄어드는 자금 흐름 */
export const FLOW_OUT = new Set(['loanRepay', 'ownerReturn']);

// ---- 가상 스폰서 기업(실존 기업 아님) ----
export const SPONSOR_NAMES = ['한빛전자', '청솔건설', '푸른생명', '누리통신', '가온식품', '다온자동차', '미르카드', '라온증권', '솔빛에너지', '아라제약', '나래항공', '바름은행', '별빛음료', '단비화학', '하늘마트', '은하게임즈', '초록제과', '도담물산', '새봄화장품', '해오름타이어'];

// 라이벌(같은 연고·전통 라이벌, 게임 설정)
export const RIVALS = [['TWI', 'BEA'], ['TIG', 'LIO'], ['GIA', 'DIN'], ['LIO', 'GIA'], ['LAN', 'WIZ'], ['HER', 'TWI']];
// 연고지 간 거리(km, 대략적인 도로 거리 — 게임 근사값)
export const CITY_KM = {
  서울: { 서울: 15, 인천: 40, 수원: 40, 대전: 160, 대구: 290, 광주: 300, 부산: 400, 창원: 370 },
  인천: { 인천: 0, 수원: 50, 대전: 180, 대구: 310, 광주: 310, 부산: 420, 창원: 390 },
  수원: { 수원: 0, 대전: 130, 대구: 250, 광주: 270, 부산: 370, 창원: 340 },
  대전: { 대전: 0, 대구: 150, 광주: 170, 부산: 260, 창원: 240 },
  대구: { 대구: 0, 광주: 220, 부산: 110, 창원: 90 },
  광주: { 광주: 0, 부산: 270, 창원: 230 },
  부산: { 부산: 0, 창원: 50 },
  창원: { 창원: 0 }
};
export function cityKm(a, b) { return CITY_KM[a]?.[b] ?? CITY_KM[b]?.[a] ?? 200; }
