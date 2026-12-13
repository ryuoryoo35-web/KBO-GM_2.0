// 10개 구단 기본 정보. 실제 구단 상표 대신 '연고지 + 닉네임' 형식(기존 KBO GM 방식 계승).
// strategy: AI 운영 성향 (contend 우승 도전형 / balanced 균형 운영형 / rebuild 리빌딩형 / develop 유망주 육성형 / frugal 재정 안정형)
// wealth: 재정 규모 (연간 예산 = 샐러리캡 × HIGH 1.18 / MID 1.0 / LOW 0.86, 게임 기본 규칙)
export const TEAM_PRESETS = [
  { id: 'HER', name: '서울 히어로즈', short: '서울H', city: '서울', stadium: 'gocheok',  colors: ['#570514', '#B07F4A'], wealth: 'MID',  strategy: 'rebuild',   legacy: 45 },
  { id: 'TWI', name: '잠실 트윈스',   short: '잠실T', city: '서울', stadium: 'jamsil',   colors: ['#C40037', '#A5ACAF'], wealth: 'HIGH', strategy: 'contend',   legacy: 70 },
  { id: 'BEA', name: '잠실 베어스',   short: '잠실B', city: '서울', stadium: 'jamsil',   colors: ['#1A1748', '#EB1D25'], wealth: 'HIGH', strategy: 'balanced',  legacy: 72 },
  { id: 'WIZ', name: '수원 위즈',     short: '수원',  city: '수원', stadium: 'suwon',    colors: ['#000000', '#ED2024'], wealth: 'MID',  strategy: 'balanced',  legacy: 55 },
  { id: 'LAN', name: '인천 랜더스',   short: '인천',  city: '인천', stadium: 'munhak',   colors: ['#CE0E2D', '#FFB81C'], wealth: 'HIGH', strategy: 'contend',   legacy: 65 },
  { id: 'EAG', name: '대전 이글스',   short: '대전',  city: '대전', stadium: 'daejeon',  colors: ['#FC4E00', '#07111F'], wealth: 'MID',  strategy: 'develop',   legacy: 50 },
  { id: 'LIO', name: '대구 라이온즈', short: '대구',  city: '대구', stadium: 'daegu',    colors: ['#074CA1', '#C0C0C0'], wealth: 'HIGH', strategy: 'balanced',  legacy: 78 },
  { id: 'TIG', name: '광주 타이거즈', short: '광주',  city: '광주', stadium: 'gwangju',  colors: ['#EA0029', '#06141F'], wealth: 'HIGH', strategy: 'contend',   legacy: 82 },
  { id: 'GIA', name: '부산 자이언츠', short: '부산',  city: '부산', stadium: 'sajik',    colors: ['#041E42', '#D00F31'], wealth: 'MID',  strategy: 'frugal',    legacy: 60 },
  { id: 'DIN', name: '창원 다이노스', short: '창원',  city: '창원', stadium: 'changwon', colors: ['#315288', '#AF917B'], wealth: 'LOW',  strategy: 'develop',   legacy: 52 }
];

export function getTeamPreset(id) {
  return TEAM_PRESETS.find(t => t.id === id);
}
