// 홈 › 뉴스 · 알림. 뉴스는 게임이 기록한 실제 소식(state.news, 최근 200건), 알림은 그중 우리 구단 소식 + 지금 확인할 일 + 이번 진행 중 사건
import { esc, empty } from './dom.js';
import { dateLabel } from '../core/calendar.js';
import { classifyNews, NEWS_FILTERS, buildAlerts } from './notify.js';
import { prefs, ALERT_TYPES } from './prefs.js';
import { store, refresh } from './store.js';
import { financeWarnings } from './club.js';

const LEVEL_KO = { hi: '중요', mid: '확인', lo: '참고' };
const newsDate = d => esc(d ? (/^\d{4}-\d{2}-\d{2}$/.test(d) ? dateLabel(d) : d) : '');
const ui = { q: '' };

function newsView(s, params) {
  const f = NEWS_FILTERS[params[0]] ? params[0] : 'all';
  let list = s.news.map(n => ({ n, c: classifyNews(n, s.userTeamId) }));
  if (f === 'mine') list = list.filter(x => x.c.mine);
  else if (f !== 'all') list = list.filter(x => x.c.type === f);
  if (ui.q) list = list.filter(x => x.n.text.includes(ui.q));
  return `<div class="card"><div class="tabs" role="tablist">${Object.entries(NEWS_FILTERS).map(([k, l]) => `<a href="#/news/${k}" role="tab" aria-selected="${k === f}" class="${k === f ? 'on' : ''}">${l}</a>`).join('')}</div>
    <form class="filters" id="newsSearch" role="search" style="margin:10px 0"><label class="field"><span>검색</span><input type="search" name="q" value="${esc(ui.q)}" placeholder="선수·구단 이름"></label><button class="btn" type="submit">검색</button>${ui.q ? '<button class="btn ghost" type="button" id="newsClear">검색 지우기</button>' : ''}</form>
    ${list.length ? `<ul class="feed">${list.map(x => `<li><span class="lvl ${x.c.level}" aria-hidden="true"></span><span>${x.c.mine ? '<span class="tag info">우리 구단</span> ' : ''}${esc(x.n.text)}</span><span class="meta">${newsDate(x.n.date)} · ${esc(NEWS_FILTERS[x.c.type] || '리그')}</span></li>`).join('')}</ul>` : empty(ui.q ? '검색 결과가 없습니다.' : '해당 소식이 없습니다.', ui.q ? '<p class="small">다른 이름으로 검색하거나 검색을 지우세요.</p>' : '')}
    <p class="muted xs">게임이 보관하는 최근 소식 200건입니다. 이적·계약 전체 기록은 <a href="#/history/moves">선수 이동 역사</a>에 영구 보관됩니다.</p></div>`;
}

function alertsView(s) {
  const a = prefs().alerts;
  const list = buildAlerts(s, store.events, a, { financeWarnings });
  const standing = list.filter(x => x.standing);
  const rest = list.filter(x => !x.standing);
  const item = x => `<li><span class="lvl ${x.level}" aria-hidden="true"></span><span>${x.link ? `<a href="${esc(x.link)}">${esc(x.text)}</a>` : esc(x.text)}</span><span class="meta"><span class="tag ${x.level === 'hi' ? 'neg' : x.level === 'mid' ? 'warn' : 'info'}">${LEVEL_KO[x.level]}</span> ${esc(ALERT_TYPES[x.type] || '리그 소식')}${x.date ? ` · ${newsDate(x.date)}` : ''}</span></li>`;
  return `<div class="grid2">
    <section class="card"><h2>지금 확인할 일</h2>${standing.length ? `<ul class="feed">${standing.map(item).join('')}</ul>` : empty('확인할 일이 없습니다.')}</section>
    <section class="card"><h2>최근 알림</h2>${rest.length ? `<ul class="feed">${rest.slice(0, 80).map(item).join('')}</ul>` : empty('알림이 없습니다.', '<p class="small">경기를 진행하면 우리 구단 소식이 여기에 쌓입니다.</p>')}</section>
  </div>
  <p class="muted xs">중요도: <span class="tag neg">중요</span> 바로 확인 · <span class="tag warn">확인</span> 확인 권장 · <span class="tag info">참고</span>. 알림 종류는 <a href="#/settings">설정</a>에서 켜고 끌 수 있습니다. 경기 시작·종료·복귀·기록 달성 알림은 이번 실행 중 진행한 날만 표시됩니다(세이브에 저장하지 않음).</p>`;
}

export function render(s, view, params) {
  if (view === 'alerts') return alertsView(s);
  return newsView(s, params);
}
export function bind(root) {
  root.querySelector('#newsSearch')?.addEventListener('submit', e => { e.preventDefault(); ui.q = String(new FormData(e.target).get('q') || '').trim(); refresh(); });
  root.querySelector('#newsClear')?.addEventListener('click', () => { ui.q = ''; refresh(); });
}
