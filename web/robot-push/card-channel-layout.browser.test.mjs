import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';

let chromium;
try { ({chromium} = createRequire(import.meta.url)('playwright')); }
catch (error) { if (process.env.RADAR_BROWSER_TESTS === '1') throw error; }

test('card defaults and horizontal channel headers retain each venue record', {skip: !chromium}, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('https://bot.test/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (!path) return route.fulfill({contentType:'text/html', body:'<header><h1>卡片推送</h1></header><main></main>'});
    const source = await readFile(new URL('./' + path, import.meta.url), 'utf8');
    return route.fulfill({contentType:'text/javascript', body:source});
  });
  await page.goto('https://bot.test/');
  const result = await page.evaluate(async () => {
    const {cardNode} = await import('./basispulse-card.js');
    const {createCardViews} = await import('./basispulse-views.js');
    const board = document.querySelector('main');
    createCardViews(board, document.querySelector('header'));
    const initialView = board.dataset.view;
    document.querySelector('.bp-views [value=list]').click();
    const row = {exchange:'GATE',coin:'EVAA',channels:[
      {name:'TON',pair:['open','closed']}, {name:'GRAM',pair:['closed','open']},
      {name:'GRAM',pair:['unknown','open']}, {name:'ETH',pair:['closed','open']}
    ]};
    const {card} = cardNode({data:{id:'test',asset:'EVAA',details:{legs:[]}}}, {rows:[
      row, row, {exchange:'BITGET',coin:'EVAA',channels:[{name:'GRAM',pair:['open','open']}, {name:'Ethereum (ERC20)',pair:['open','closed']}]}
    ]});
    board.append(card);
    return {
      initialView, view:board.dataset.view,
      table:Array.from(card.querySelector('table').rows, tr => Array.from(tr.cells, td => td.textContent))
    };
  });
  assert.deepEqual(result, {initialView:'cards',view:'list',table:[
    ['交易所','TON（memo）','GRAM','GRAM','ETH'],
    ['GATE','可充停提','停充可提','未知可提','停充可提'],
    ['BITGET','未知未知','可充可提','未知未知','可充停提']
  ]});
});
