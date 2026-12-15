// 날짜 유틸 (UTC 기준 문자열 'YYYY-MM-DD'로 저장 → 시간대 영향 없음)
export function toDate(str) { const [y, m, d] = str.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }
export function fmtDate(dt) { return dt.toISOString().slice(0, 10); }
export function addDays(str, n) { const d = toDate(str); d.setUTCDate(d.getUTCDate() + n); return fmtDate(d); }
export function weekday(str) { return toDate(str).getUTCDay(); } // 0=일
const WD = ['일', '월', '화', '수', '목', '금', '토'];
export function dateLabel(str) { const d = toDate(str); return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${WD[d.getUTCDay()]})`; }
export function monthOf(str) { return toDate(str).getUTCMonth() + 1; }

/** 개막일: 3월 마지막 주 토요일 근처 */
export function openingDay(year) {
  let d = `${year}-03-22`;
  while (weekday(d) !== 6) d = addDays(d, 1);
  return d;
}

/**
 * 경기일 n개에 날짜 부여: 월요일 휴식, 7월 중순 올스타 휴식(4일)
 */
export function assignDates(year, nDays) {
  const dates = [];
  let d = openingDay(year);
  const breakStart = `${year}-07-11`;
  const breakEnd = `${year}-07-14`;
  while (dates.length < nDays) {
    if (weekday(d) !== 1 && !(d >= breakStart && d <= breakEnd)) dates.push(d);
    d = addDays(d, 1);
  }
  return dates;
}
