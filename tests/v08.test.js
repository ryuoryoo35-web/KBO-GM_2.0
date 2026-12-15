// v0.8: UI/UX 개편 — 모든 화면이 실제 게임 데이터로 오류 없이 그려지는지, 진행·일시 정지·정지 조건, 저장·불러오기,
// 중계 재생, 필터·비교, 알림 분류, 라이트·다크 대비를 검사한다. (실제 브라우저 PC·모바일 확인은 scripts/ui-check.cjs)
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { createNewGame, SAVE_VERSION } from '../src/core/game-state.js';
import { simDay, standings } from '../src/core/season.js';
import { liveStart } from '../src/core/live-game.js';
import { saveGame, loadGame, serialize } from '../src/storage/save.js';
import { ROUTES } from '../src/ui/app.js';
import { MENU, locate } from '../src/ui/nav.js';
import { store, run, requestPause } from '../src/ui/store.js';
import { prefs, setPref, resetPrefs } from '../src/ui/prefs.js';
import { filterPlayers } from '../src/ui/roster.js';
import { classifyNews, buildAlerts, standingAlerts } from '../src/ui/notify.js';
import { stepCast } from '../src/ui/match.js';
import { rankHistory } from '../src/ui/analysis.js';
import { clearCache } from '../src/ui/cache.js';

const clone = o => JSON.parse(JSON.stringify(o));
let BASE; // 30일 진행한 게임
const BAD = /undefined|NaN|\[object Object\]/;

function renderPath(s, path) {
  const [name, ...params] = path.split('/');
  const route = ROUTES[name];
  if (!route) throw new Error(`라우트 없음: ${path}`);
  clearCache();
  return route.mod.render(s, route.view || 'main', params);
}
function use(s) { store.state = s; store.events = []; store.unread = 0; store.advanceError = null; store.busy = false; clearCache(); return s; }

beforeAll(() => {
  resetPrefs();
  BASE = createNewGame({ seed: 8080, userTeamId: 'TWI' });
  for (let i = 0; i < 30; i++) simDay(BASE);
});

describe('v0.8 메뉴·화면', () => {
  it('1. 메뉴: 10개 그룹, 모든 항목이 실제 화면으로 연결되고 위치 표시가 맞다', () => {
    expect(MENU.length).toBe(10);
    const s = use(clone(BASE));
    for (const g of MENU) {
      expect(g.items.length).toBeGreaterThan(0);
      for (const it of g.items) {
        const name = it.hash.split('/')[0];
        expect(ROUTES[name], it.hash).toBeTruthy();
        const loc = locate(it.hash);
        expect(loc.item.hash).toBe(it.hash);
        const html = renderPath(s, it.hash);
        expect(html.length, it.hash).toBeGreaterThan(50);
        expect(html, it.hash).not.toMatch(BAD);
        expect(html, it.hash).not.toMatch(/화면을 그리는 중 오류/);
      }
    }
  });

  it('2. 대시보드: 실제 순위·성적·다음 경기와 일치', () => {
    const s = use(clone(BASE));
    const html = renderPath(s, 'dashboard');
    const me = standings(s).find(r => r.team.id === s.userTeamId);
    expect(html).toContain(`${me.rank}위`);
    expect(html).toContain(`${me.w}-${me.l}-${me.t}`);
    expect(html).toMatch(/data-fold=/); // 접을 수 있는 패널
  });

  it('3. 선수단 검색·필터: 조건이 실제 선수 데이터에 적용된다', () => {
    const s = use(clone(BASE));
    const all = Object.values(s.players).filter(p => p.teamId && !p.retired);
    const f = { q: '', pos: 'all', age: 'all', sal: 'all', yrs: 'all', ovr: 60, kind: 'all' };
    const r = filterPlayers(s, all, f);
    expect(r.length).toBeGreaterThan(0);
    expect(r.every(p => p.ovr >= 60)).toBe(true);
    const name = all[5].name;
    expect(filterPlayers(s, all, { ...f, ovr: 0, q: name }).some(p => p.name === name)).toBe(true);
    expect(filterPlayers(s, all, { ...f, ovr: 0, pos: 'P' }).every(p => p.isPitcher)).toBe(true);
    expect(renderPath(s, 'search')).not.toMatch(BAD);
  });

  it('4. 선수 상세: 10개 탭이 모두 그려지고 잠재력은 스카우트 추정치로 표시', () => {
    const s = use(clone(BASE));
    const me = s.teams.find(t => t.id === s.userTeamId);
    const hitter = me.roster.map(id => s.players[id]).find(p => !p.isPitcher);
    const pitcher = me.roster.map(id => s.players[id]).find(p => p.isPitcher);
    for (const p of [hitter, pitcher]) {
      for (const tab of ['info', 'ratings', 'season', 'career', 'contract', 'growth', 'injury', 'amateur', 'teams', 'awards']) {
        const html = renderPath(s, `player/${p.id}/${tab}`);
        expect(html, tab).not.toMatch(BAD);
        expect(html).toContain(p.name);
      }
      // 숨겨진 잠재력 수치를 그대로 노출하지 않는다
      expect(renderPath(s, `player/${p.id}/info`)).not.toContain(`잠재력 ${p.potential}<`);
    }
  });

  it('5. 선수 비교: 선택한 선수(최대 4명)를 같은 표에서 비교', () => {
    const s = use(clone(BASE));
    const me = s.teams.find(t => t.id === s.userTeamId);
    const ids = me.roster.filter(id => !s.players[id].isPitcher).slice(0, 3);
    setPref('compare', ids);
    const html = renderPath(s, 'compare');
    for (const id of ids) expect(html).toContain(s.players[id].name);
    expect(html).not.toMatch(BAD);
    setPref('compare', []);
    expect(renderPath(s, 'compare')).not.toMatch(BAD);
  });
});

describe('v0.8 경기 화면', () => {
  it('6. 경기 진행(중계): 투구·타석·이닝·끝까지 단위로 정확히 이동', () => {
    const s = use(clone(BASE));
    const box = Object.values(s.boxes).filter(b => b.pas && b.pas.length).at(-1);
    expect(box).toBeTruthy();
    let pos = { i: 0, k: 0 };
    pos = stepCast(box, pos, 'pitch');
    expect(pos.k === 1 || (pos.i === 1 && pos.k === 0)).toBe(true);
    pos = stepCast(box, { i: 0, k: 0 }, 'pa');
    expect(pos).toMatchObject({ i: 0, k: String(box.pas[0].seq || '').length });
    const inn = stepCast(box, { i: 0, k: 0 }, 'inning');
    const next = box.pas[inn.i + 1];
    expect(next && next.inn === box.pas[inn.i].inn && next.top === box.pas[inn.i].top).toBeFalsy();
    const end = stepCast(box, { i: 0, k: 0 }, 'end');
    expect(end.end).toBe(true);
    expect(box.pas[end.i].after.score).toEqual([box.away.runs, box.home.runs]);
    // 끝까지 투구 단위로 가도 끝난다(무한 반복 없음)
    let p = { i: 0, k: 0 }, n = 0;
    while (!(p = stepCast(box, p, 'pitch')).end && n < 5000) n++;
    expect(p.end).toBe(true);
    const html = renderPath(s, `game/${box.id}/cast`);
    expect(html).toContain('data-cast="pitch"');
    expect(html).toContain('castSpeed');
    expect(html).not.toMatch(BAD);
    expect(renderPath(s, 'pregame')).not.toMatch(BAD);
    expect(renderPath(s, 'results')).not.toMatch(BAD);
  });

  it('7. 작전·교체: 경기 작전 화면과 교체 기록이 실제 기록과 연결', () => {
    const s = use(clone(BASE));
    liveStart(s, { mode: 'key' });
    expect(s.live).toBeTruthy();
    const html = renderPath(s, 'manager/live');
    expect(html).not.toMatch(BAD);
    const box = Object.values(s.boxes).find(b => b.pas && (b.home.subs.length || b.away.subs.length || b.home.pitchers.length > 1));
    const plays = renderPath(s, `game/${box.id}/plays`);
    expect(plays).toContain('교체 기록');
    expect(plays).toContain('투수 교체');
  });

  it('8. 박스스코어: 합계가 경기 결과와 같다', () => {
    const s = use(clone(BASE));
    for (const box of Object.values(s.boxes).slice(0, 10)) {
      const html = renderPath(s, `game/${box.id}/box`);
      expect(html).not.toMatch(BAD);
      expect(box.away.batters.reduce((a, l) => a + l.r, 0)).toBe(box.away.runs);
      expect(html).toContain(`<b>${box.home.runs}</b>`);
    }
    expect(renderPath(s, 'game/없는경기')).toContain('경기 기록이 없습니다');
  });
});

describe('v0.8 이적시장·육성·재정·기록', () => {
  it('9~13. FA·계약 / 트레이드 / 드래프트 / 유망주 / 재정 대시보드', () => {
    const s = use(clone(BASE));
    for (const path of ['front/fa', 'front/contracts', 'offers', 'front/trade', 'front/log', 'draft/main', 'draft/pool', 'draft/scouting', 'dev/prospects', 'dev/farm', 'club/dash', 'club/ledger', 'club/budget', 'club/ticket']) {
      const html = renderPath(s, path);
      expect(html, path).not.toMatch(BAD);
      expect(html, path).not.toMatch(/화면을 그리는 중 오류/);
    }
  });

  it('14. 통계·그래프: 순위 변화 그래프의 마지막 값이 현재 순위와 같다', () => {
    const s = use(clone(BASE));
    const RH = rankHistory(s);
    const st = standings(s);
    for (const r of st) expect(RH.series[r.team.id].at(-1)).toBe(r.rank);
    for (const sub of ['batting', 'pitching', 'fielding', 'players', 'opponent', 'charts']) {
      const html = renderPath(s, `analysis/${sub}`);
      expect(html, sub).not.toMatch(BAD);
    }
    expect(renderPath(s, 'analysis/charts')).toContain('<svg class="chart"');
    expect(renderPath(s, 'analysis/charts')).toContain('표로 보기'); // 그래프마다 같은 값의 표
    expect(renderPath(s, 'stats')).not.toMatch(BAD);
  });

  it('15. 뉴스·알림: 실제 뉴스만 분류하고, 중요도와 알림 설정을 따른다', () => {
    const s = use(clone(BASE));
    const inj = s.news.find(n => /부상/.test(n.text));
    if (inj) expect(classifyNews(inj, s.userTeamId).type).toBe('injury');
    expect(classifyNews({ text: '알 수 없는 소식', teamId: null }, s.userTeamId)).toMatchObject({ type: 'league', level: 'lo', mine: false });
    const all = buildAlerts(s, [], prefs().alerts, {});
    const off = buildAlerts(s, [], { ...prefs().alerts, injury: false }, {});
    expect(off.some(a => a.type === 'injury')).toBe(false);
    expect(all.length).toBeGreaterThanOrEqual(off.length);
    // 모든 알림은 게임 데이터(뉴스·상태)에서 온다
    for (const a of standingAlerts(s)) expect(a.text).toBeTruthy();
    expect(renderPath(s, 'news')).not.toMatch(BAD);
    expect(renderPath(s, 'alerts')).not.toMatch(BAD);
  });
});

describe('v0.8 날짜 진행·저장', () => {
  it('16. 날짜 진행: 하루 / 다음 우리 경기 / 지정 날짜', async () => {
    const s = use(clone(BASE));
    const d0 = s.dayIndex;
    let r = await run('day');
    expect(r.done).toBe(1);
    expect(s.dayIndex).toBe(d0 + 1);
    const before = Object.keys(s.results).length;
    r = await run('nextGame');
    expect(Object.values(s.results).slice(before).some(g => g.home === s.userTeamId || g.away === s.userTeamId)).toBe(true);
    const target = s.schedule[s.dayIndex + 3].date;
    setPref('stops', Object.fromEntries(Object.keys(prefs().stops).map(k => [k, false])));
    r = await run('date', { target });
    expect(s.schedule[s.dayIndex].date >= target).toBe(true);
    resetPrefs();
  });

  it('17. 자동 진행 일시 정지와 정지 조건', async () => {
    const s = use(clone(BASE));
    setPref('autoDelay', 0);
    setPref('stops', Object.fromEntries(Object.keys(prefs().stops).map(k => [k, false])));
    const p = run('auto');
    setTimeout(requestPause, 30);
    const r = await p;
    expect(r.stop).toBe('일시 정지했습니다.');
    expect(store.busy).toBe(false);
    expect(s.phase).toBe('regular');
    // 정지 조건: 우리 경기 전 멈춤
    setPref('stops', { ...prefs().stops, userGame: true });
    const r2 = await run('week');
    expect(r2.stop).toMatch(/우리 구단 경기/);
    expect(r2.done).toBeLessThan(7);
    // 진행 중 중복 실행 방지
    store.busy = true;
    expect((await run('day')).done).toBe(0);
    store.busy = false;
    resetPrefs();
  });

  it('18. 저장·불러오기: UI 설정은 세이브에 들어가지 않고 구조·버전은 그대로', async () => {
    const s = use(clone(BASE));
    setPref('theme', 'light');
    await run('day');
    await saveGame("3", s);
    const { state } = await loadGame("3");
    expect(state.version).toBe(SAVE_VERSION);
    expect(state.dayIndex).toBe(s.dayIndex);
    expect(Object.keys(state.players).length).toBe(Object.keys(s.players).length);
    const json = serialize(s).json;
    expect(json).not.toContain('replaySpeed');
    expect(json).not.toContain('autoDelay');
    expect(Object.keys(state).sort()).toEqual(Object.keys(s).sort());
    resetPrefs();
  });
});

describe('v0.8 반응형·테마 (CSS 검사, 실제 화면은 scripts/ui-check.cjs)', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  it('19. 모바일: 하단 메뉴·접히는 사이드바·모바일 전용 표시 규칙', () => {
    expect(css).toMatch(/@media \(max-width: 900px\)/);
    expect(css).toMatch(/@media \(max-width: 640px\)/);
    expect(css).toMatch(/body\.menu-open \.side/);
    expect(css).toMatch(/\.bottom-nav/);
    expect(css).toMatch(/prefers-reduced-motion/);
  });
  it('20. 라이트·다크: 본문·보조 글자와 주요 버튼이 WCAG AA 대비(4.5:1) 이상', () => {
    const block = sel => { const m = css.match(new RegExp(`${sel.replace(/[[\]"=]/g, '\\$&')}\\s*\\{([^}]*)\\}`)); return m[1]; };
    const vars = b => Object.fromEntries([...b.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map(m => [m[1], m[2]]));
    const lum = hex => { const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const dark = vars(block(':root'));
    const light = { ...dark, ...vars(block(':root[data-theme="light"]')) };
    for (const [name, v] of [['dark', dark], ['light', light]]) {
      for (const fg of ['text', 'text2', 'muted', 'accent-text']) for (const bg of ['bg', 'surface', 'surface2']) expect(ratio(v[fg], v[bg]), `${name} ${fg}/${bg}`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(v['on-accent'], v.accent), `${name} 버튼`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
