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
  let hold, release, offline = false;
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
      return route.fulfill({json: {filters: stored[auth]}});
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
  await selected('不限').waitFor();
  await quick.getByRole('button',{name:'R2+',exact:true}).click();
  await selected('R2+').waitFor();
  await waitStored('minRank',2);
  assert.equal(await more.getAttribute('aria-expanded'),'false');
  await more.click();
  const panel = page.getByRole('region',{name:'更多筛选条件'});
  await panel.getByLabel('最低 R 等级').fill('12');
  await selected('R12+').waitFor();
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
  assert.deepEqual(stored.two, base);
});
