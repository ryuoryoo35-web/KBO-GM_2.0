// 뉴스·알림: 실제 게임에서 생긴 사건(state.news)과 현재 상태에서만 만든다. 임의의 사건은 만들지 않는다.
// 중요도: hi(바로 확인) · mid(확인 권장) · lo(참고)
import { ALERT_TYPES } from './prefs.js';
import { isDraftDue } from '../engines/draft.js';

const RULES = [
  ['injury', /결장 예상|부상/],
  ['tradeOffer', /^\[제안\]|^\[트레이드\]/],
  ['release', /웨이버|방출|재계약 포기/],
  ['fa', /^\[FA\]|^\[영입\]|^\[외국인\]|FA 선언|오프시즌 개장|시장 마감/],
  ['owner', /^\[구단주\]/],
  ['manager', /감독|코치|코칭스태프/],
  ['draft', /드래프트|신인 계약|육성 선수/],
  ['budget', /예산|현금|대출|증자|적자/]
];
const HI = new Set(['injury', 'tradeOffer', 'owner', 'budget', 'draft']);

export const NEWS_FILTERS = { all: '전체', mine: '우리 구단', injury: '부상', fa: 'FA·영입', tradeOffer: '트레이드', release: '방출·웨이버', manager: '감독·코치', draft: '드래프트', league: '리그·경기' };

/** 뉴스 한 줄 → { type, level, mine } */
export function classifyNews(n, userTeamId) {
  const text = n.text || '';
  let type = 'league';
  for (const [k, re] of RULES) if (re.test(text)) { type = k; break; }
  const mine = n.teamId === userTeamId;
  const level = mine ? (HI.has(type) ? 'hi' : 'mid') : 'lo';
  return { type, level, mine };
}

/** 지금 상태에서 확인할 일(계속 유지되는 알림) */
export function standingAlerts(s, { financeWarnings = () => [] } = {}) {
  const out = [];
  const t = s.teams.find(x => x.id === s.userTeamId);
  if (s.phase === 'regular' && isDraftDue(s)) out.push({ type: 'draft', level: 'hi', text: `${s.draft.year} 신인 드래프트 일자입니다. 드래프트를 마쳐야 경기를 진행할 수 있습니다.`, link: '#/draft/main' });
  const props = (s.market?.proposals || []).filter(x => x.status === 'open');
  if (props.length) out.push({ type: 'tradeOffer', level: 'hi', text: `받은 트레이드 제안 ${props.length}건`, link: '#/offers' });
  if (s.market?.pendingTrade) out.push({ type: 'tradeOffer', level: 'hi', text: '최종 승인을 기다리는 트레이드가 있습니다.', link: '#/front/trade' });
  const ren = (s.market?.renewals || []).filter(id => s.market.negotiations?.[id]?.status === 'open');
  if (s.phase === 'offseason' && ren.length) out.push({ type: 'expiring', level: 'mid', text: `연봉 협상 대기 ${ren.length}명`, link: '#/front/contracts' });
  if (s.phase !== 'offseason') {
    const exp = expiringContracts(s, t.id);
    if (exp.length) out.push({ type: 'expiring', level: 'lo', text: `올 시즌 후 계약 만료 예정 ${exp.length}명`, link: '#/front/contracts' });
  }
  for (const w of financeWarnings(s, t)) out.push({ type: 'budget', level: 'hi', text: w, link: '#/club/dash' });
  const inj = t.roster.filter(id => s.players[id]?.injury);
  if (inj.length) out.push({ type: 'injury', level: 'lo', text: `부상자 ${inj.length}명`, link: '#/injuries' });
  if (t.club?.owner?.gmStatus === 'warning') out.push({ type: 'owner', level: 'hi', text: '구단주가 단장 해임을 경고했습니다.', link: '#/club/owner' });
  return out;
}

/** 이번 시즌이 끝나면 계약이 끝나는 우리 선수 */
export function expiringContracts(s, teamId) {
  const t = s.teams.find(x => x.id === teamId);
  return t.roster.map(id => s.players[id]).filter(p => {
    const c = p && s.contracts?.[p.contractId];
    return c && c.status === 'active' && c.endYear <= s.year;
  });
}

/** 알림 목록: 세션 사건 + 상태 알림 + 우리 구단 뉴스 */
export function buildAlerts(s, events, prefsAlerts, opts) {
  const fromNews = s.news.map(n => ({ n, c: classifyNews(n, s.userTeamId) })).filter(x => x.c.mine)
    .map(x => ({ type: x.c.type === 'league' ? 'league' : x.c.type, level: x.c.level, text: x.n.text, date: x.n.date, link: null, source: 'news' }));
  const all = [...standingAlerts(s, opts).map(a => ({ ...a, standing: true })), ...events.map(e => ({ ...e, source: 'event' })), ...fromNews];
  return all.filter(a => prefsAlerts[a.type] !== false);
}
export { ALERT_TYPES };
