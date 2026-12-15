const { chromium, devices } = require('playwright');
const fs = require('fs');
// 사용법: npx vite --port 5179 실행 후  node scripts/ui-check.cjs [세이브파일.json] [--shots 폴더]
// PC(1440×900)·모바일(iPhone 13) × 다크·라이트에서 주요 화면 47개 · 중계 재생 · 하루/자동 진행·일시 정지 · 테마 전환 ·
// 모바일 메뉴 · 저장·불러오기를 확인하고, 긴 진행 후 메모리를 잰다. 문제가 있는 화면만 출력한다.
const URL = process.env.UI_URL || 'http://localhost:5179/';
const args = process.argv.slice(2);
const FILE = args.find(a => a.endsWith('.json'));
const SHOTS = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const SAVE = FILE ? fs.readFileSync(FILE, 'utf8') : null;
let problems = 0;
const ROUTES = ['dashboard','news','alerts','pregame','schedule','results','standings','postseason','stats','roster','search','compare','injuries','depth',
  'analysis/batting','analysis/pitching','analysis/fielding','analysis/players','analysis/opponent','analysis/charts',
  'front/fa','front/trade','front/contracts','offers','front/log','draft/main','draft/pool','dev/prospects','dev/farm','dev/training',
  'manager/mgr','manager/tactics','manager/lineup','manager/live','club/dash','club/ledger','club/budget','club/ticket','club/owner',
  'teams','team/HER','history/yearly','history/hof','history/moves','history/retired','settings','saves'];
async function check(pg, tag, errs, mobile) {
  const r = await pg.evaluate(() => {
    const main = document.querySelector('main');
    const t = main ? main.innerText : '';
    return { len: t.length, bad: /undefined|NaN|\[object Object\]|오류가 발생/.test(t), over: document.documentElement.scrollWidth - window.innerWidth, title: document.title };
  });
  const out = `${tag} len=${r.len}${r.bad ? ' BAD' : ''}${r.over > 2 ? ' OVERFLOW ' + r.over : ''}`;
  if (r.bad || r.over > 2 || r.len < 30) { console.log(out); problems++; }
  return r;
}
(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const shot = (pg, name, full) => (SHOTS ? pg.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: full }) : null);
  const b = await chromium.launch({ args: ['--js-flags=--expose-gc', '--enable-precise-memory-info'] });
  for (const [vp, ctxOpt] of [['pc', { viewport: { width: 1440, height: 900 } }], ['mobile', { ...devices['iPhone 13'] }]]) {
    for (const theme of ['dark', 'light']) {
      const ctx = await b.newContext({ ...ctxOpt, colorScheme: theme });
      const pg = await ctx.newPage();
      pg.on('dialog', d => d.accept()); const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => m.type() === 'error' && errs.push(m.text()));
      await pg.goto(URL); await pg.waitForTimeout(600);
      await shot(pg, `${vp}-${theme}-start`);
      const info = await pg.evaluate(async t => {
        const sv = await import('/src/storage/save.js'); const st = await import('/src/ui/store.js');
        if (t) { st.store.state = sv.importState(t); st.emit(); } else st.newGame('TWI');
        const r = await st.run('week');
        return { year: st.store.state.year, done: r.done, stop: r.stop };
      }, SAVE);
      console.log(vp, theme, JSON.stringify(info));
      const t0 = Date.now();
      for (const r of ROUTES) {
        await pg.evaluate(h => { location.hash = h; }, '#/' + r);
        await pg.waitForTimeout(120);
        await check(pg, `${vp}/${theme} ${r}`, errs, vp === 'mobile');
        if (['dashboard', 'roster', 'analysis/charts', 'pregame', 'standings', 'club/dash', 'compare'].includes(r)) await shot(pg, `${vp}-${theme}-${r.replace(/\//g, '_')}`, vp === 'pc');
      }
      console.log(' routes ms', Date.now() - t0);
      // 경기 중계
      const gid = await pg.evaluate(async () => { const st = await import('/src/ui/store.js'); const b = Object.values(st.store.state.boxes).filter(x => x.pas && x.pas.length).at(-1); return b && b.id; });
      await pg.evaluate(h => { location.hash = h; }, '#/game/' + gid); await pg.waitForTimeout(300);
      await pg.click('[data-cast="pitch"]'); await pg.click('[data-cast="pitch"]');
      const c1 = await pg.locator('.gc-last').innerText();
      await pg.click('[data-cast="pa"]'); await pg.click('[data-cast="inning"]');
      const inn = await pg.locator('#castView .gc-inning').innerText();
      await pg.selectOption('#castSpeed', '150'); await pg.click('#castPlay'); await pg.waitForTimeout(700); await pg.click('#castPlay');
      const after = await pg.locator('#castView .gc-inning').innerText();
      await pg.click('[data-cast="end"]');
      const end = await pg.locator('#castView').innerText();
      console.log(' cast', JSON.stringify(c1.slice(0, 40)), inn, '→', after, /경기 종료/.test(end) ? 'END ok' : 'END missing');
      await shot(pg, `${vp}-${theme}-gamecast`, vp === 'pc');
      for (const tab of ['box', 'plays', 'pas']) { await pg.evaluate(h => { location.hash = h; }, `#/game/${gid}/${tab}`); await pg.waitForTimeout(150); await check(pg, `${vp}/${theme} game/${tab}`, errs); }
      // 진행 버튼 (하루, 자동+일시정지)
      await pg.evaluate(() => { location.hash = '#/dashboard'; }); await pg.waitForTimeout(200);
      const d0 = await pg.evaluate(async () => (await import('/src/ui/store.js')).store.state.dayIndex);
      if (vp === 'pc') await pg.click('#advTop [data-adv="day"]');
      else { await pg.click('#bnAdv'); await pg.waitForTimeout(200); await pg.click('#advDialog [data-adv="day"]'); }
      await pg.waitForFunction(async () => !(await import('/src/ui/store.js')).store.busy);
      await pg.waitForTimeout(300);
      const d1 = await pg.evaluate(async () => (await import('/src/ui/store.js')).store.state.dayIndex);
      if (vp === 'pc') await pg.click('#advTop [data-adv="auto"]'); else { await pg.click('#bnAdv'); await pg.waitForTimeout(200); await pg.click('#advDialog [data-adv="auto"]'); }
      await pg.waitForTimeout(1200);
      await pg.click(vp === 'pc' ? '#advTop [data-adv="pause"]' : '#bnAdv');
      await pg.waitForTimeout(800);
      const st2 = await pg.evaluate(async () => { const st = (await import('/src/ui/store.js')).store; return { busy: st.busy, day: st.state.dayIndex, stop: st.lastStop?.text }; });
      console.log(' advance day', d0, '→', d1, 'auto/pause', JSON.stringify(st2));
      // 테마 버튼
      const th0 = await pg.evaluate(() => document.documentElement.dataset.theme);
      await pg.click('#themeBtn'); await pg.waitForTimeout(150);
      const th1 = await pg.evaluate(() => document.documentElement.dataset.theme);
      await pg.click('#themeBtn');
      console.log(' theme', th0, '→', th1);
      if (vp === 'mobile') {
        await pg.click('#menuBtn2'); await pg.waitForTimeout(300);
        const open = await pg.evaluate(() => document.body.classList.contains('menu-open'));
        await shot(pg, `${vp}-${theme}-menu`);
        await pg.mouse.click(375, 420); await pg.waitForTimeout(200);
        console.log(' mobile menu open', open, 'closed', !(await pg.evaluate(() => document.body.classList.contains('menu-open'))));
      }
      // 저장·불러오기
      await pg.evaluate(() => { location.hash = '#/saves'; }); await pg.waitForTimeout(600);
      await pg.click('[data-save="1"]'); await pg.waitForSelector('[data-load="1"]');
      const day = await pg.evaluate(async () => (await import('/src/ui/store.js')).store.state.dayIndex);
      await pg.evaluate(async () => { const st = await import('/src/ui/store.js'); st.store.state.dayIndex = 0; });
      await pg.click('[data-load="1"]'); await pg.waitForTimeout(1000);
      const day2 = await pg.evaluate(async () => (await import('/src/ui/store.js')).store.state.dayIndex);
      console.log(' save/load dayIndex', day, '→', day2, day === day2 ? 'ok' : 'MISMATCH'); if (day !== day2) problems++;
      console.log(' errors', errs.slice(0, 5)); problems += errs.length;
      await ctx.close();
    }
  }
  // 긴 진행 후 메모리·화면 속도: 정규시즌 끝까지 진행 → 화면 47개를 3바퀴 → GC 후 힙 크기 비교
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const pg = await ctx.newPage();
  await pg.goto(URL); await pg.waitForTimeout(500);
  const heap = () => pg.evaluate(() => { window.gc && window.gc(); return Math.round(performance.memory.usedJSHeapSize / 1e6); });
  await pg.evaluate(async t => { const sv = await import('/src/storage/save.js'); const st = await import('/src/ui/store.js'); if (t) { st.store.state = sv.importState(t); st.emit(); } else st.newGame('TWI'); }, SAVE);
  const h0 = await heap();
  const t0 = Date.now();
  const res = await pg.evaluate(async () => { const st = await import('/src/ui/store.js'); const out = []; for (let i = 0; i < 30 && st.store.state.phase === 'regular'; i++) { const r = await st.run('end'); out.push(r.stop); if (!r.done) break; if (st.store.state.draft && st.store.state.draft.status !== 'done') { const y = await import('/src/core/youth.js'); y.userFinishDraftAuto && y.userFinishDraftAuto(st.store.state); } } return { phase: st.store.state.phase, day: st.store.state.dayIndex, stops: out.length }; });
  const tSeason = Date.now() - t0;
  const h1 = await heap();
  const laps = [];
  for (let lap = 0; lap < 3; lap++) { const t1 = Date.now(); for (const r of ROUTES) { await pg.evaluate(h => { location.hash = h; }, '#/' + r); await pg.waitForTimeout(20); } laps.push(Date.now() - t1); }
  const h2 = await heap();
  console.log(`long run: ${JSON.stringify(res)} ${tSeason}ms · heap MB start ${h0} → after season ${h1} → after 3 laps ${h2} · lap ms ${laps.join('/')}`);
  await ctx.close();
  await b.close();
  console.log(problems ? `문제 ${problems}건` : '문제 없음');
  process.exit(problems ? 1 : 0);
})();
