// 메뉴 구조(10개 그룹, 최대 2단계)와 현재 위치(그룹 › 화면) 계산
// 각 항목의 hash 는 실제로 존재하는 화면 주소다. 같은 화면을 두 그룹에서 바로 가게 할 때는 alias 로 표시한다.
export const MENU = [
  { key: 'home', label: '홈', icon: 'home', items: [
    ['dashboard', '구단 대시보드'], ['news', '뉴스'], ['alerts', '알림'], ['pregame', '다음 경기']] },
  { key: 'game', label: '경기', icon: 'ball', items: [
    ['schedule', '경기 일정'], ['results', '경기 결과'], ['manager/live', '경기 진행 (직접 지휘)'], ['standings', '리그 순위'], ['postseason', '포스트시즌']] },
  { key: 'squad', label: '선수단', icon: 'users', items: [
    ['roster', '선수단 (1군·2군)'], ['search', '선수 검색'], ['compare', '선수 비교'], ['lineup', '선발 라인업', 'manager/lineup'], ['dev/farm', '등록·말소'], ['injuries', '부상·재활'], ['depth', '뎁스 차트']] },
  { key: 'analysis', label: '전력 분석', icon: 'chart', items: [
    ['analysis/batting', '팀 타격'], ['analysis/pitching', '팀 투수'], ['analysis/fielding', '수비 기록'], ['analysis/players', '선수별 기록'], ['analysis/opponent', '상대 팀 분석'], ['stats', '기록 순위'], ['analysis/charts', '리그 그래프']] },
  { key: 'market', label: '이적시장', icon: 'swap', items: [
    ['front/fa', 'FA 시장'], ['front/trade', '트레이드'], ['front/foreign', '외국인 선수'], ['front/release', '방출·웨이버'], ['front/contracts', '계약 관리'], ['offers', '받은 제안'], ['front/log', '이적 기록']] },
  { key: 'youth', label: '드래프트·육성', icon: 'sprout', items: [
    ['draft/main', '신인 드래프트'], ['draft/pool', '아마추어 선수'], ['draft/scouting', '스카우트'], ['dev/prospects', '유망주'], ['dev/games', '2군 경기'], ['dev/training', '선수 훈련'], ['dev/history', '성장 기록'], ['dev/convert', '포지션 전환'], ['dev/devroster', '육성 선수']] },
  { key: 'staff', label: '코칭스태프', icon: 'clipboard', items: [
    ['manager/mgr', '감독'], ['manager/staff', '코치진'], ['manager/tactics', '전술'], ['manager/lineup', '라인업·보직 설정'], ['manager/clubhouse', '선수단 분위기']] },
  { key: 'club', label: '구단 운영', icon: 'building', items: [
    ['club/dash', '재정 현황'], ['club/ledger', '수입·지출'], ['club/budget', '예산 (마케팅·스카우트·육성)'], ['club/sponsor', '스폰서'], ['club/ticket', '입장권 가격'], ['club/facility', '구장·시설'], ['club/owner', '구단주·팬'], ['front/finance', '연봉·샐러리캡'], ['club/staff', '스태프 인건비'], ['club/rules', '재정 규칙']] },
  { key: 'league', label: '리그·역사', icon: 'trophy', items: [
    ['teams', '리그 구단'], ['history/yearly', '역대 우승'], ['history/seasons', '시즌별 기록'], ['history/awards', '개인 수상'], ['history/career', '통산 기록'], ['history/teams', '구단별 우승'], ['history/hof', '명예의 전당'], ['history/moves', '선수 이동 역사'], ['history/retired', '은퇴 선수']] },
  { key: 'settings', label: '설정', icon: 'gear', items: [
    ['settings', '게임 설정'], ['saves', '저장·불러오기']] }
].map(g => ({ ...g, items: g.items.map(([hash, label, target]) => ({ hash: target || hash, label, alias: !!target })) }));

/** 주소 첫 부분으로 그룹을 정하는 기본값(메뉴에 없는 상세 화면용) */
const SECTION_OF = {
  dashboard: 'home', news: 'home', alerts: 'home', pregame: 'home',
  schedule: 'game', results: 'game', game: 'game', standings: 'game', postseason: 'game',
  roster: 'squad', player: 'squad', search: 'squad', compare: 'squad', injuries: 'squad', depth: 'squad',
  analysis: 'analysis', stats: 'analysis',
  front: 'market', offers: 'market',
  draft: 'youth', dev: 'youth',
  manager: 'staff', club: 'club', teams: 'league', team: 'league', history: 'league',
  settings: 'settings', saves: 'settings'
};
const DETAIL_LABEL = { player: '선수 상세', game: '경기 기록', team: '구단 정보' };

/** 현재 주소("front/fa/P1")에 맞는 그룹과 항목. 가장 길게 일치하는 항목을 고른다(별칭 항목은 마지막 후보) */
export function locate(path) {
  const segs = path.split('/').filter(Boolean);
  let best = null;
  for (const g of MENU) {
    for (const it of g.items) {
      const hs = it.hash.split('/');
      if (hs.length > segs.length || hs.some((h, i) => h !== segs[i])) continue;
      const score = hs.length * 2 - (it.alias ? 1 : 0);
      if (!best || score > best.score) best = { group: g, item: it, score };
    }
  }
  // 첫 부분이 같은 다른 그룹(예: manager/lineup 이 선수단·코칭스태프 둘 다)일 때는 주소의 기본 그룹을 우선
  const home = SECTION_OF[segs[0]];
  if (best && home && best.group.key !== home) {
    const alt = MENU.find(g => g.key === home)?.items.find(it => it.hash === best.item.hash);
    if (alt) best = { group: MENU.find(g => g.key === home), item: alt, score: best.score };
  }
  if (best) return { group: best.group, item: best.item, title: best.item.label, exact: best.item.hash === segs.join('/') };
  const g = MENU.find(x => x.key === (SECTION_OF[segs[0]] || 'home'));
  return { group: g, item: null, title: DETAIL_LABEL[segs[0]] || g.label, exact: false };
}
