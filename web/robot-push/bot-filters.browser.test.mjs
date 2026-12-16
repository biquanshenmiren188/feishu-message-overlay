import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';

let browserEngine;
try { browserEngine = createRequire(import.meta.url)('playwright').chromium; }
catch (error) { if (process.env.RADAR_BROWSER_TESTS === '1') throw error; }

test('filters stay on this device across code switches and offline reload; no writes to the code', {
  skip: !browserEngine && 'Playwright unavailable', timeout: 20000
}, async t => {
  const browser = await browserEngine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 375, height: 760}});
  const source = await readFile(new URL('./bot-filters.js', import.meta.url), 'utf8');
  const base = {symbol: '', minRank: null, strategies: [], buyExchanges: [], sellExchanges: []};
  const stored = {one: {...base}, two: {...base}};
  const calls=[]; let holdRead, releaseRead, offline = false;
  const fixture = async route => {
    const {pathname} = new URL(route.request().url());
    if (pathname === '/bot-filters.js')
      return route.fulfill({contentType: 'text/javascript', body: source});
    if (pathname.endsWith('/api/bot-filters')) {
      const auth = route.request().headers().authorization.split(' ')[1];
      calls.push([route.request().method(),auth]);
      if (offline) return route.fulfill({status:503,body:'{}'});
      const snapshot = structuredClone(stored[auth]);
      if (holdRead === auth && route.request().method() === 'GET') {
        holdRead = null;
        await new Promise(resolve => { releaseRead = resolve; });
      }
      return route.fulfill({json: {filters: snapshot}});
    }
    return route.fulfill({contentType: 'text/html', body: `<main><h1 class="feed-pane-title">机器人推送</h1></main><script type="module">
      import {mountBotFilters,getBotFilters,botFiltersReady} from '/bot-filters.js';
      if (!localStorage.getItem('radar-settings-token')) localStorage.setItem('radar-settings-token','one');
      window.getFilters=getBotFilters; window.filtersReady=botFiltersReady;
      mountBotFilters(document.querySelector('.feed-pane-title'));
    </script>`});
  };
  await page.route("https://bot.example/**",fixture);
  const swap = async auth => page.evaluate(value => {
    localStorage.setItem('radar-settings-token',value);
    document.dispatchEvent(new Event('radar-profile-changing'));
  }, auth);
  await page.goto('https://bot.example/');
  await page.waitForFunction(() => window.filtersReady?.());
  const quick = page.getByRole('group', {name:'机器人推送筛选'}), more = quick.getByRole('button',{name:/^更多筛选/});
  const selected = rank => quick.getByRole('button',{name:rank,exact:true,pressed:true});
  const summary = page.locator('#bot-filter-summary');
  await quick.getByText('最低等级',{exact:true}).waitFor();
  assert.equal(await quick.getAttribute('aria-describedby'),'bot-filter-summary');
  await selected('不限').waitFor();
  assert.match(await summary.textContent(),/^等级不限。/);
  await quick.getByRole('button',{name:'R2+',exact:true}).click();
  await selected('R2+').waitFor();
  assert.match(await summary.textContent(),/只看 R2 及以上。.*本区消息、卡片和列表.*符合条件的新消息才响/);
  assert.equal(await page.evaluate(()=>window.getFilters().minRank),2);
  assert.equal(await more.getAttribute('aria-expanded'),'false');
  await more.click();
  const panel = page.getByRole('region',{name:'更多筛选条件'});
  await panel.getByText(/「不限」只清除等级条件/).waitFor();
  await panel.getByLabel('最低 R 等级').fill('12');
  await selected('R12+').waitFor();
  assert.match(await summary.textContent(),/^只看 R12 及以上。/);
  await panel.getByLabel('最低 R 等级').press('Escape');
  assert.equal(await more.getAttribute('aria-expanded'),'false');
  await selected('R12+').click();
  assert.equal(await panel.getByLabel('最低 R 等级').evaluate(el => el === document.activeElement),true);
  // Storage is immediate. Neither account receives local edits.
  await page.getByLabel('币种', {exact:true}).fill('BTC');
  await swap('two');
  await page.waitForFunction(() => window.filtersReady() && !window.getFilters().symbol);
  await selected('不限').waitFor();
  assert.deepEqual(stored.one, base);
  assert.deepEqual(stored.two, base);
  await swap('one');
  await page.waitForFunction(() => window.filtersReady() && window.getFilters().symbol === 'BTC');
  await selected('R12+').waitFor();
  await page.getByLabel('币种', {exact:true}).fill('ZETA');
  await panel.getByLabel('策略 FF',{exact:true}).check();
  await panel.getByLabel('买入交易所 GATE',{exact:true}).check();
  await panel.getByLabel('卖出交易所 BYBIT',{exact:true}).check();
  offline=true;
  await page.reload();
  await selected('R12+').waitFor();
  await quick.getByRole('button',{name:'不限',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.getFilters()), {...base,symbol:'ZETA',strategies:['FF'],buyExchanges:['GATE'],sellExchanges:['BYBIT']});
  assert.match(await more.textContent(),/4$/);
  assert.deepEqual(calls,[['GET','one'],['GET','two']]);
  offline=false;
  const other=await browser.newPage();
  await other.route('https://bot.example/**',fixture);
  stored.one.minRank=3;
  await other.goto('https://bot.example/');
  await other.waitForFunction(()=>window.filtersReady?.() && window.getFilters().minRank===3);
  assert.equal(await other.evaluate(()=>window.getFilters().symbol),'');
  assert.equal(await page.evaluate(()=>window.getFilters().symbol),'ZETA');
  // A slow legacy read for a new account cannot replace the active device profile.
  stored.three={...base,symbol:'OLD'};
  holdRead='three';
  await swap('three');
  const end=Date.now()+3000;
  while (!releaseRead && Date.now()<end) await new Promise(done=>setTimeout(done,20));
  assert.ok(releaseRead);
  await swap('one');releaseRead();
  await page.waitForFunction(()=>window.filtersReady()&&window.getFilters().symbol==='ZETA');
  await more.click();
  await panel.getByText(/仅保存在本机/).waitFor();
  await panel.getByRole('button',{name:'重置筛选'}).click();
  assert.deepEqual(await page.evaluate(()=>window.getFilters()),base);
  assert.equal(stored.one.minRank,3);
  assert.ok(calls.every(([method])=>method==='GET'));
  assert.ok(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('radar-bot-')).every(k=>!/(one|two|three)$/.test(k))));
});
