// 구장 데이터. 파크팩터(100 = 리그 평균)는 기존 KBO GM(v6.18) 프리셋을 계승.
// runs: 안타/득점 환경, hr: 홈런 환경, dome: 돔구장 여부(우천·바람 영향 없음)
export const STADIUMS = {
  gocheok:  { id: 'gocheok',  name: '서울 고척돔',            capacity: 16000, runs: 96,  hr: 88,  dome: true },
  jamsil:   { id: 'jamsil',   name: '서울 잠실야구장',        capacity: 25000, runs: 92,  hr: 74,  dome: false },
  suwon:    { id: 'suwon',    name: '수원 위즈파크',          capacity: 20000, runs: 104, hr: 110, dome: false },
  munhak:   { id: 'munhak',   name: '인천 문학야구장',        capacity: 23000, runs: 103, hr: 118, dome: false },
  daejeon:  { id: 'daejeon',  name: '대전 신구장',            capacity: 20000, runs: 101, hr: 104, dome: false },
  daegu:    { id: 'daegu',    name: '대구 라이온즈파크',      capacity: 24000, runs: 108, hr: 126, dome: false },
  gwangju:  { id: 'gwangju',  name: '광주 챔피언스필드',      capacity: 20500, runs: 103, hr: 100, dome: false },
  sajik:    { id: 'sajik',    name: '부산 사직야구장',        capacity: 24500, runs: 98,  hr: 92,  dome: false },
  changwon: { id: 'changwon', name: '창원 다이노스파크',      capacity: 18000, runs: 102, hr: 106, dome: false }
};

export function getStadium(id) {
  return STADIUMS[id] || { id: 'neutral', name: '중립 구장', capacity: 20000, runs: 100, hr: 100, dome: false };
}
