// 구장 데이터
// runs/hr: 파크팩터(100 = 리그 평균, 기존 KBO GM v6.18 프리셋 계승)
// lf/cf/rf: 좌·중·우 펜스 거리(m). 공개 자료를 바탕으로 한 **근사값**이며 공식 실측치로 검증한 값이 아님.
// 경기 엔진은 타구 비거리와 이 펜스 거리를 비교해 홈런을 판정하고, hr 파크팩터로 펜스 높이·바람 등 나머지 차이를 보정한다.
export const STADIUMS = {
  gocheok:  { id: 'gocheok',  name: '서울 고척돔',       capacity: 16000, runs: 96,  hr: 88,  dome: true,  lf: 99,  cf: 122, rf: 99 },
  jamsil:   { id: 'jamsil',   name: '서울 잠실야구장',   capacity: 25000, runs: 92,  hr: 74,  dome: false, lf: 100, cf: 125, rf: 100 },
  suwon:    { id: 'suwon',    name: '수원 위즈파크',     capacity: 20000, runs: 104, hr: 110, dome: false, lf: 98,  cf: 120, rf: 98 },
  munhak:   { id: 'munhak',   name: '인천 문학야구장',   capacity: 23000, runs: 103, hr: 118, dome: false, lf: 95,  cf: 120, rf: 95 },
  daejeon:  { id: 'daejeon',  name: '대전 신구장',       capacity: 20000, runs: 101, hr: 104, dome: false, lf: 99,  cf: 121, rf: 96 },
  daegu:    { id: 'daegu',    name: '대구 라이온즈파크', capacity: 24000, runs: 108, hr: 126, dome: false, lf: 99,  cf: 122, rf: 99 },
  gwangju:  { id: 'gwangju',  name: '광주 챔피언스필드', capacity: 20500, runs: 103, hr: 100, dome: false, lf: 99,  cf: 121, rf: 99 },
  sajik:    { id: 'sajik',    name: '부산 사직야구장',   capacity: 24500, runs: 98,  hr: 92,  dome: false, lf: 95,  cf: 118, rf: 95 },
  changwon: { id: 'changwon', name: '창원 다이노스파크', capacity: 18000, runs: 102, hr: 106, dome: false, lf: 101, cf: 123, rf: 101 }
};

export const NEUTRAL_STADIUM = { id: 'neutral', name: '중립 구장', capacity: 20000, runs: 100, hr: 100, dome: false, lf: 99, cf: 121, rf: 99 };

export function getStadium(id) {
  return STADIUMS[id] || NEUTRAL_STADIUM;
}

/** 타구 방향(도, -45 좌측 파울라인 ~ +45 우측 파울라인)의 펜스 거리 */
export function fenceDistance(st, angle) {
  const a = Math.max(-45, Math.min(45, angle));
  const line = a < 0 ? st.lf : st.rf;
  const t = 1 - Math.abs(a) / 45; // 0=파울라인, 1=중앙
  return line + (st.cf - line) * Math.pow(t, 0.75);
}
