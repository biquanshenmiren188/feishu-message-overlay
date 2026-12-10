import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';

let browserEngine;
try { browserEngine = createRequire(import.meta.url)('playwright').chromium; }
catch (error) { if (process.env.RADAR_BROWSER_TESTS === '1') throw error; }

test('saves pending edits against the original identity through switches, slow responses and offline reload', {
  skip: !browserEngine && 'Playwright unavailable', timeout: 20000
}, async t => {
  const browser = await browserEngine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 375, height: 760}});
  const source = await readFile(new URL('./bot-filters.js', import.meta.url), 'utf8');
  const base = {symbol: '', minRank: null, strategies: [], buyExchanges: [], sellExchanges: []};
  const stored = {one: {...base}, two: {...base}};
  let hold, release, holdRead, releaseRead, offline = false;
  await page.route('https://bot.example/**', async route => {
    const {pathname} = new URL(route.request().url());
    if (pathname === '/bot-filters.js')
      return route.fulfill({contentType: 'text/javascript', body: source});
    if (pathname.endsWith('/api/bot-filters')) {
      const auth = route.request().headers().authorization.split(' ')[1];
      if (route.request().method() === 'POST') {
        if (offline) return route.fulfill({status: 503, body: '{}'});
        if (hold === auth) {
          hold = null;
          await new Promise(resolve => { release = resolve; });
        }
        Object.assign(stored[auth], route.request().postDataJSON().changes);
      }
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
  });
  const swap = async auth => page.evaluate(value => {
    localStorage.setItem('radar-settings-token',value);
    document.dispatchEvent(new Event('radar-profile-changing'));
  }, auth);
  const waitStored = async (field, value) => {
    const until = Date.now() + 3000;
    while (stored.one[field] !== value && Date.now() < until) await new Promise(done => setTimeout(done, 20));
    assert.equal(stored.one[field], value);
  };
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
  await waitStored('minRank',2);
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
  // Switch inside the debounce window. The first code owns the pending write.
  await page.getByLabel('币种', {exact:true}).fill('BTC');
  await swap('two');
  await page.waitForFunction(() => window.filtersReady() && !window.getFilters().symbol);
  await selected('不限').waitFor();
  await waitStored('symbol', 'BTC');
  assert.deepEqual(stored.two, base);
  await swap('one');
  await page.waitForFunction(() => window.filtersReady() && window.getFilters().symbol === 'BTC');
  // Another edit arrives during an earlier POST. Its result and tail write
  // must never replace the second profile's view or settings.
  hold = 'one';
  await page.getByLabel('币种', {exact:true}).fill('ETH');
  const deadline = Date.now() + 3000;
  while (!release && Date.now() < deadline) await new Promise(done => setTimeout(done, 20));
  assert.ok(release, 'first profile POST started');
  await page.getByLabel('最低 R 等级').fill('3');
  await swap('two');
  await page.waitForFunction(() => window.filtersReady() && !window.getFilters().symbol);
  release();
  await waitStored('minRank', 3);
  assert.deepEqual(stored.two, base);
  assert.deepEqual(await page.evaluate(() => window.getFilters()), base);
  await swap('one');
  await page.waitForFunction(() => window.filtersReady() && window.getFilters().symbol === 'ETH');
  offline = true;
  await page.getByLabel('币种', {exact:true}).fill('ZETA');
  await page.getByText('修改尚未同步，将自动重试').waitFor();
  await page.reload();
  await page.waitForFunction(() => window.filtersReady() && window.getFilters().symbol === 'ZETA');
  offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitStored('symbol', 'ZETA');
  await quick.getByRole('button',{name:'不限',exact:true}).click();
  await waitStored('minRank', null);
  assert.match(await summary.textContent(),/^等级不限。/);
  assert.equal(stored.one.symbol, 'ZETA', 'unlimited clears only the rank');
  assert.match(await more.textContent(),/1$/);
  await more.click();
  await panel.getByRole('button',{name:'重置筛选'}).click();
  await waitStored('symbol','');
  assert.deepEqual(stored.one, base);
  assert.deepEqual(stored.two, base);

  // Another tab saves R3 after this tab's GET captured the previous value.
  holdRead = 'one';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const readDeadline = Date.now() + 3000;
  while (!releaseRead && Date.now() < readDeadline) await new Promise(done => setTimeout(done, 20));
  assert.ok(releaseRead);
  stored.one.minRank = 3;
  await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage',{key:'radar-bot-filters-revision'})));
  releaseRead();
  await selected('R3+').waitFor({timeout:3000});
});
