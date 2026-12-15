// 화면 설정(테마·접힌 패널·알림·자동 진행 정지 조건·재생 속도·비교 목록)
// 세이브 데이터와 분리해 브라우저 localStorage 에만 저장한다(세이브 구조 변경 없음). Node 테스트에서는 메모리에만 둔다.
const KEY = 'kbo-gm2-ui-prefs';

export const ALERT_TYPES = {
  gameStart: '우리 경기 시작',
  gameEnd: '우리 경기 종료',
  injury: '선수 부상',
  recovery: '선수 복귀',
  fa: 'FA 계약·제안',
  tradeOffer: '트레이드 제안',
  expiring: '계약 만료 예정',
  release: '선수 방출·웨이버',
  manager: '감독·코치 교체',
  draft: '신인 드래프트',
  budget: '예산 초과·재정 경고',
  owner: '구단주 지시·목표',
  milestone: '주요 기록 달성',
  league: '리그 소식(타 구단 이적 등)'
};
export const STOP_TYPES = {
  userGame: '우리 구단 경기가 있는 날 시작 전',
  injury: '우리 선수 부상',
  fa: 'FA 시장 소식(우리 선수 FA 선언·영입 경쟁)',
  tradeOffer: '트레이드 제안 받음',
  expiring: '계약 만료·연봉 협상 대기',
  draft: '신인 드래프트 일자',
  owner: '구단주 중요 지시',
  opportunity: '중요한 영입 기회(대형 FA·외국인 시장 개장)'
};

const DEFAULTS = {
  theme: 'auto',                // auto | light | dark
  folded: {},                   // 대시보드 패널 접힘
  alerts: Object.fromEntries(Object.keys(ALERT_TYPES).map(k => [k, true])),
  stops: { userGame: false, injury: true, fa: true, tradeOffer: true, expiring: true, draft: true, owner: true, opportunity: true },
  replaySpeed: 600,             // 경기 재생 간격(ms)
  autoDelay: 60,                // 자동 진행 하루 사이 간격(ms)
  compare: [],                  // 선수 비교 목록(선수 ID)
  seenAlert: null               // 마지막으로 확인한 알림 기준
};

let mem = null;
const ls = () => { try { return globalThis.localStorage || null; } catch { return null; } };

export function prefs() {
  if (mem) return mem;
  let saved = {};
  try { saved = JSON.parse(ls()?.getItem(KEY) || '{}') || {}; } catch { saved = {}; }
  mem = { ...structuredClone(DEFAULTS), ...saved, alerts: { ...DEFAULTS.alerts, ...(saved.alerts || {}) }, stops: { ...DEFAULTS.stops, ...(saved.stops || {}) } };
  return mem;
}
export function setPref(key, value) {
  prefs()[key] = value;
  try { ls()?.setItem(KEY, JSON.stringify(mem)); } catch { /* 저장 공간 부족 등: 화면 설정만 유지되지 않음 */ }
  return value;
}
export function resetPrefs() { mem = structuredClone(DEFAULTS); try { ls()?.removeItem(KEY); } catch { /* 무시 */ } }

/** 실제 적용할 테마(auto 이면 OS 설정) */
export function effectiveTheme() {
  const t = prefs().theme;
  if (t === 'light' || t === 'dark') return t;
  try { return globalThis.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; } catch { return 'dark'; }
}
export function applyTheme() {
  const doc = globalThis.document;
  if (!doc) return;
  const t = effectiveTheme();
  doc.documentElement.dataset.theme = t;
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'light' ? '#f3f5f9' : '#0c1322');
}
