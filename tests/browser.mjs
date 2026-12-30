import {strict as assert} from 'node:assert';
import queueTests from './queue.mjs';
import historyTests from './history.mjs';
import {readFile, mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const browsers = path.join(root, '.local', 'pw');
if (existsSync(browsers)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= browsers;
const {chromium} = await import('playwright');
const ext = path.join(root, 'extension');
const artifacts = path.join(root, '.local', 'artifacts');
await mkdir(artifacts, {recursive:true});
async function launchProfile(profile = '') {
  const browser = await chromium.launchPersistentContext(profile, {
    headless: true, channel: 'chromium', acceptDownloads: true,
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext],
    serviceWorkers:'block', viewport:{width:800, height:480}
  });
  browser.setDefaultTimeout(4500);
  await browser.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://web.telegram.org'
        || !['/k/', '/a/', '/k/fixture.js', '/a/fixture.js'].includes(url.pathname)) return route.abort();
    const script = url.pathname.endsWith('.js');
    return route.fulfill({
      path: path.join(root, 'tests', script ? 'fixture.js' : 'fixture.html'),
      contentType: (script ? 'application/javascript' : 'text/html') + '; charset=utf-8'
    });
  });
  return browser;
}
const context = await launchProfile();
const page = context.pages()[0] || await context.newPage();
const web = 'https://web.telegram.org/k/';
const errors = [];
page.on('pageerror', e => errors.push(e.message));
const downloads = [];
page.on('download', item => downloads.push(item));
const action = page.locator('.wk-media-save');
const single = page.locator('.wk-media-one');
const title = page.locator('.wk-media-title');
const get = fn => page.evaluate(fn);
const saved = () => get(() => fixture.saved);
const right = async (target = '#middle') => {
  await page.locator(target).click({button:'right'});
  await page.locator('#bubble-contextmenu.active').waitFor();
};
async function finish() {
  await page.waitForFunction(() => document.querySelector('.wk-media-control')?.textContent === '关闭');
}
async function launch(target = '#middle') {
  await right(target);
  await action.click();
  await finish();
}
async function checkFiles(start) {
  for (let i=0; i<50 && downloads.length < start + 3; ++i) await page.waitForTimeout(40);
  const files = downloads.slice(start);
  assert.deepEqual(files.map(d => d.suggestedFilename()).sort(), ['71.jpg','72.mp4','73.jpg']);
  for (const item of files) {
    const bytes = await readFile(await item.path(), 'utf8');
    assert.equal(bytes, 'original:' + item.suggestedFilename().split('.')[0]);
  }
}
let count = 0;
async function test(name, fn, url = web) {
  // Preserve one synthetic account across reloads without sharing records between tests.
  const target = new URL(url);
  target.searchParams.set('fixtureAccount', 10000 + count * 10);
  await page.goto(target.href, {waitUntil:'load'});
  await page.waitForFunction(() => window.fixture);
  await fn();
  assert.deepEqual(errors, []);
  console.log('PASS', ++count, name);
}

try {
  await test('real right-click, Web K menu and native browser file handoff', async () => {
    await get(() => {fixture.emitDownloads = true;});
    await right();
    assert.equal(await action.count(), 1);
    assert.equal(await action.locator('.wk-media-count').textContent(), '3');
    assert.equal(await page.locator('.btn-menu-item').count(), 4);
    await action.hover();
    await page.screenshot({path:path.join(artifacts, 'menu.png')});
    await action.click();
    await finish();
    assert.deepEqual(await saved(), ['71', '72', '73']);
    assert.equal(await page.locator('#bubble-contextmenu').count(), 0);
    await page.screenshot({path:path.join(artifacts, 'complete.png')});
    await checkFiles(0);
  });
  await test('protected channel: both actions, three browser files, no forwarding or history', async () => {
    const start = downloads.length;
    await get(() => {
      appImManager.chat.noForwards = true;
      fixture.emitDownloads = true;
    });
    await right();
    assert.equal(await single.textContent(), '下载此视频');
    assert.equal(await action.locator('.wk-media-count').textContent(), '3');
    assert.equal(await page.locator('.btn-menu-item').count(), 3);
    assert.deepEqual(await get(() => fixture.calls), []);
    await action.hover();
    await page.screenshot({path:path.join(artifacts,'protected.png')});
    await action.click();
    await finish();
    assert.deepEqual(await saved(), ['71','72','73']);
    assert.deepEqual(await get(() => fixture.calls), ['71','72','73'].map(id => ['transfer', id]));
    assert.equal(await get(() => appImManager.chat.noForwards), true);
    await checkFiles(start);
  });
  for (const [target, label, id] of [
    ['#first', '下载此图片', '71'], ['#middle', '下载此视频', '72'], ['#last', '下载此图片', '73']
  ]) {
    await test('protected single item from ' + target + ' leaves original flags intact', async () => {
      await get(() => {
        for (const row of fixture.rows) {
          row.pFlags = Object.freeze({noforwards: true});
          Object.freeze(row);
        }
      });
      await right(target);
      assert.equal(await single.textContent(), label);
      assert.equal(await action.count(), 1);
      await single.press('Enter');
      await finish();
      assert.deepEqual(await saved(), [id]);
      assert.deepEqual(await get(() => fixture.calls), [['transfer', id]]);
      assert.ok(await get(() => fixture.rows.every(row => row.pFlags.noforwards)));
    });
  }
  await test('protected caption selects only rendered members, not other cached messages', async () => {
    await get(() => {
      const f = fixture;
      f.rows.forEach(m => {m.pFlags.noforwards = true;});
      const extra = [f.message(14, f.photo('74')), f.message(13, f.photo('75'), 202),
        f.message(11, f.photo('76'), 101, 'another')];
      f.rows.push(...extra);
      f.group.push(...extra);
    });
    await right('.caption');
    assert.equal(await single.count(), 0);
    assert.equal(await action.locator('.wk-media-count').textContent(), '3');
    await action.click();
    await finish();
    assert.deepEqual(await saved(), ['71','72','73']);
  });
  await test('protected single message has exactly one action', async () => {
    await get(() => {
      delete fixture.rows[1].grouped_id;
      fixture.rows[1].pFlags.noforwards = true;
      document.querySelector('.bubble').dataset.mid = '12';
      document.querySelector('#middle').classList.remove('grouped-item');
    });
    await right();
    assert.equal(await page.locator('.wk-media-action').count(), 1);
    assert.equal(await single.textContent(), '下载此视频');
    await single.click();
    await finish();
    assert.deepEqual(await saved(), ['72']);
  });
  await test('incomplete protected album does not expand to surrounding history', async () => {
    await get(() => {
      appImManager.chat.noForwards = true;
      fixture.group = [fixture.rows[1]];
    });
    await launch();
    assert.deepEqual(await saved(), ['72']);
    assert.deepEqual(await get(() => fixture.calls), [['transfer', '72']]);
    assert.match(await page.locator('.wk-media-detail').textContent(), /仅处理已加载项/);
  });
  await test('protected retry skips a removed video', async () => {
    await get(() => {
      appImManager.chat.noForwards = true;
      fixture.failOnce = ['72'];
    });
    await launch();
    await get(() => {fixture.rows.splice(1, 1);});
    await page.locator('.wk-media-retry').click();
    await finish();
    assert.deepEqual(await saved(), ['71','73']);
    assert.match(await page.locator('.wk-media-detail').textContent(), /1 项跳过/);
  });
  await test('protected rich text selects the exact nested video without expanding the body', async () => {
    await get(() => {
      const f = fixture;
      const m = f.message(12);
      delete m.grouped_id;
      m.pFlags.noforwards = true;
      f.richMedia = f.doc('88');
      m.rich_message = {
        photos: [f.photo('81')], documents: [f.richMedia],
        blocks: [{_: 'pageBlockCollage', items: [
          {_: 'pageBlockPhoto', photo_id: '81'}, {_: 'pageBlockVideo', video_id: '88'}
        ]}]
      };
      f.rows = [m];
      document.querySelector('.bubble').dataset.mid = '12';
      delete document.querySelector('#middle').dataset.mid;
      document.querySelector('#middle').classList.remove('grouped-item');
    });
    await right();
    assert.equal(await action.locator('.wk-media-count').textContent(), '2');
    assert.equal(await single.textContent(), '下载此视频');
    await single.click();
    await finish();
    assert.deepEqual(await get(() => fixture.calls), [['transfer','88']]);
  });
  await test('protected menu retains the original media IDs across an edit', async () => {
    await get(() => {appImManager.chat.noForwards = true;});
    await right();
    await get(() => {fixture.rows[1].media.document = fixture.doc('99');});
    await action.click();
    await finish();
    assert.deepEqual(await saved(), ['71','73']);
    assert.match(await page.locator('.wk-media-detail').textContent(), /1 项跳过/);
  });
  const stage = page.locator('.media-viewer-mover');
  const viewerMenu = page.locator('.wk-viewer-menu');
  await test('viewer image and video single actions follow the current slide', async () => {
    await get(() => {fixture.openViewer();});
    await stage.click({button:'right'});
    assert.equal(await single.textContent(), '下载此视频');
    assert.equal(await action.locator('.wk-media-count').textContent(), '3');
    await action.hover();
    assert.equal(await action.evaluate(el => getComputedStyle(el).color), 'rgb(255, 255, 255)');
    await page.screenshot({path:path.join(artifacts,'viewer.png')});
    await get(() => {fixture.slide(2);});
    await viewerMenu.waitFor({state:'detached'});
    await stage.click({button:'right'});
    assert.equal(await single.textContent(), '下载此图片');
    await single.click();
    await finish();
    assert.deepEqual(await saved(), ['73']);
  });
  await test('viewer downloads only the same album in the thumbnail strip', async () => {
    await get(() => {
      const f = fixture;
      f.rows.push(f.message(14, f.photo('74'), 102), f.message(15, f.photo('75'), 101, 'different'));
      f.openViewer();
      f.rows.push(f.message(16, f.photo('76')));
    });
    await stage.click({button:'right'});
    await action.click();
    await finish();
    assert.deepEqual(await saved(), ['71','72','73']);
    assert.equal(await viewerMenu.count(), 0);
    assert.equal(await get(() => fixture.calls.some(c => c[0] === 'history')), false);
  });
  await test('protected viewer single photo, Escape and outside click', async () => {
    await get(() => {
      delete fixture.rows[0].grouped_id;
      fixture.openViewer(0);
    });
    await stage.click({button:'right'});
    assert.equal(await action.count(), 0);
    await page.keyboard.press('Escape');
    assert.equal(await viewerMenu.count(), 0);
    await stage.click({button:'right'});
    await stage.click({position:{x:18,y:18}});
    assert.equal(await viewerMenu.count(), 0);
    assert.deepEqual(await saved(), []);
    await stage.click({button:'right'});
    await single.press('Enter');
    await finish();
    assert.deepEqual(await saved(), ['71']);
  });
  await test('viewer rejects a stale action even before the slide changes visually', async () => {
    await get(() => {fixture.openViewer();});
    await stage.click({button:'right'});
    await get(() => {appMediaViewer.target = {message:fixture.rows[2], peerId:101, mid:13};});
    await single.click();
    assert.deepEqual(await saved(), []);
    assert.equal(await viewerMenu.count(), 0);
  });
  for (const [name, configure] of [
    ['view-once', () => {fixture.rows[1].media.ttl_seconds = 2147483647;}],
    ['paid', () => {fixture.rows[1].media.extended_media = [{}];}],
    ['advert', () => {fixture.rows[1].pFlags.sponsored = true;}],
    ['ordinary single with a native download', () => {delete fixture.rows[1].grouped_id;}]
  ]) {
    await test('viewer keeps its own behavior on ' + name, async () => {
      await get(configure);
      await page.evaluate(flag => fixture.openViewer(1,flag), !name.startsWith('ordinary'));
      await stage.click({button:'right'});
      assert.equal(await viewerMenu.count(), 0);
      assert.deepEqual(await saved(), []);
    });
  }
  for (const target of ['#first', '#last', '.caption']) {
    await test('album order from '+target, async () => {
      await launch(target);
      assert.deepEqual(await saved(), ['71', '72', '73']);
    });
  }
  await test('original single-item action remains independent', async () => {
    await right();
    await page.locator('.btn-menu-item').nth(1).click();
    assert.deepEqual(await get(() => fixture.calls), ['MediaViewer.Context.Download']);
    assert.deepEqual(await saved(), []);
  });
  await test('single photo, no group lookup or queue on right click', async () => {
    await get(() => {delete fixture.rows[0].grouped_id;});
    await right('#first');
    assert.deepEqual(await get(() => fixture.calls), []);
    await action.click();
    await finish();
    assert.deepEqual(await saved(), ['71']);
    assert.deepEqual(await get(() => fixture.calls), [['transfer', '71']]);
  });
  await test('fragment expanded on click, adjacent messages and cross-chat collisions excluded', async () => {
    await get(() => {
      const f = fixture;
      f.group = [f.rows[1]];
      f.refresh = f.history = [f.message(3, f.photo('96'), 104), f.rows[2],
        f.message(8, f.photo('97'), 101, 'different'), f.rows[0], f.rows[1], f.rows[1]];
      f.history = f.history.slice(0,5);
    });
    await right();
    assert.equal(await action.locator('.wk-media-count').textContent(), '…');
    await action.click();
    await finish();
    assert.deepEqual(await saved(), ['71', '72', '73']);
    assert.deepEqual(await get(() => fixture.calls[0]), ['history',101,12,22,-11]);
  });
  await test('limited history lookup explicitly reports incomplete result', async () => {
    await get(() => {fixture.group = [fixture.rows[1]]; fixture.offline = true;});
    await launch();
    assert.deepEqual(await saved(), ['72']);
    assert.match(await page.locator('.wk-media-detail').textContent(), /未能确认完整相册/);
  });
  await test('rich message resolves full body, nested albums, lists, deduplication and ignored covers', async () => {
    await get(() => {
      const f = fixture;
      const row = f.message(12);
      delete row.grouped_id;
      row.rich_message = { pFlags:{part:true}, blocks:[] };
      f.rows = [row];
      const p = id => ({_:'pageBlockPhoto',photo_id:id});
      const v = id => ({_:'pageBlockVideo',video_id:id});
      f.full = {
        photos:[f.photo('51'), f.photo('52'), f.photo('53'), f.photo('54')],
        documents:[f.doc('61'), f.doc('62')],
        blocks: [
          {_:'pageBlockCollage',items:[p(52), v(61)]},
          {_:'pageBlockList',items:[{blocks:[{_:'pageBlockDetails', blocks:[p(51), p(52)]}]}]},
          {_:'pageBlockSlideshow',items:[p(53), v(62)]},
          {_:'pageBlockRelatedArticles',articles:[p(54)]}
        ]
      };
    });
    await launch();
    assert.deepEqual(await saved(), ['52', '61', '51', '53', '62']);
  });
  await test('ordinary image and video files included, other attachments skipped', async () => {
    await get(() => {
      const f = fixture;
      const raw = name => f.doc(name, 'document', 'application/octet-stream', name);
      const files = [raw('A.PNG'), raw('a.MOV'), f.doc('round','round'), f.doc('gif','gif'),
        f.doc('voice','voice','audio/ogg'), f.doc('sticker','sticker','image/webp'),
        f.doc('emoji','document','image/webp'), f.doc('bad','video','video/mp4','bad.exe'),
        raw('memo.pdf'), f.doc('music','audio','audio/mp4')];
      files[6].attributes.push({_:'documentAttributeCustomEmoji'});
      f.rows = f.history = f.group = files.map((file, i) => f.message(i+11, file));
    });
    await launch();
    assert.deepEqual(await saved(), ['A.PNG', 'a.MOV', 'round', 'gif']);
  });
  await test('different messages with identical media submit only one copy', async () => {
    await get(() => {fixture.rows[2].media = fixture.rows[0].media;});
    await launch();
    assert.deepEqual(await saved(), ['71', '72']);
    assert.match(await page.locator('.wk-media-detail').textContent(), /本次重复 1 项/);
  });
  await test('failed transfer retried once without resaving successful items', async () => {
    await get(() => {fixture.failOnce = ['72'];});
    await launch('#first');
    assert.deepEqual(await saved(), ['71', '73']);
    await page.locator('.wk-media-retry').click();
    await finish();
    assert.deepEqual(await saved(), ['71','73','72']);
    assert.equal(await page.locator('.wk-media-retry').isVisible(), false);
  });
  await test('stop leaves the in-flight transfer alone and cancels remaining queue', async () => {
    await get(() => {fixture.loading = true;});
    await right();
    await action.click();
    await page.waitForFunction(() => fixture.next);
    await page.locator('.wk-media-control').first().click();
    await get(() => {fixture.loading = false; fixture.next();});
    await finish();
    assert.deepEqual(await saved(), ['71']);
    assert.match(await title.textContent(), /停止/);
  });
  await test('changed account stops the queue', async () => {
    await get(() => {fixture.loading = true;});
    await right();
    await action.click();
    await page.waitForFunction(() => fixture.next);
    await get(() => {rootScope.myId++; fixture.loading = false; fixture.next();});
    await finish();
    assert.deepEqual(await saved(), ['71']);
    assert.match(await title.textContent(), /账号已切换/);
  });
  await test('expired or replaced media skipped while queue is running', async () => {
    await get(() => {fixture.loading = true;});
    await right('#first');
    await action.click();
    await page.waitForFunction(() => fixture.next);
    await get(() => {
      fixture.rows[1].media.ttl_seconds = 10;
      fixture.rows[2].media = fixture.rows[0].media;
      fixture.loading = false;
      fixture.next();
    });
    await finish();
    assert.deepEqual(await saved(), ['71']);
    assert.match(await page.locator('.wk-media-detail').textContent(), /2 项跳过/);
  });
  for (const [name, configure] of [
    ['unavailable protected single', () => {
      delete fixture.rows[1].grouped_id;
      fixture.rows[1].pFlags.noforwards = true;
      fixture.rows[1].denied = true;
    }],
    ['ephemeral protected message', () => {
      appImManager.chat.noForwards = true;
      fixture.rows[1].pFlags.ephemeral_anchored = true;
    }],
    ['protected paid preview', () => {
      appImManager.chat.noForwards = true;
      fixture.rows[1].media._ = 'messageMediaPaidMedia';
    }],
    ['paid media', () => {fixture.rows[1].media.extended_media = [{}];}],
    ['view-once attachment', () => {fixture.rows[1].media.ttl_seconds = 2147483647;}],
    ['scheduled items', () => {appImManager.chat.selection.isScheduled = true;}],
    ['empty selection', () => {appImManager.chat.selection.isSelecting = true;}],
    ['unavailable downloader', () => {delete window.appDownloadManager;}],
    ['link preview', () => {
      delete fixture.rows[1].grouped_id;
      fixture.rows[1].media = {_:'messageMediaWebPage',webpage:{photo:fixture.photo('200')}};
    }],
    ['menu in another Web app', () => {}],
  ]) {
    await test('no extra action on '+name, async () => {
      await get(configure);
      await right();
      assert.equal(await page.locator('.wk-media-action').count(), 0);
      assert.deepEqual(await saved(), []);
    }, name === 'menu in another Web app' ? 'https://web.telegram.org/a/' : web);
  }
  await test('untrusted clicks cannot start downloads', async () => {
    await right();
    await action.evaluate(el => el.click());
    assert.deepEqual(await get(() => fixture.calls), []);
    assert.deepEqual(await saved(), []);
  });
  await test('empty server album does not download stale cached attachments', async () => {
    await get(() => {fixture.history = [];});
    await launch();
    assert.deepEqual(await saved(), []);
    assert.match(await title.textContent(), /没有找到原相册/);
  });
  await test('stop interrupts an outstanding history lookup', async () => {
    await get(() => {fixture.waitForHistory = true;});
    await right();
    await action.click();
    await page.waitForFunction(() => fixture.calls.length);
    await page.locator('.wk-media-control').first().click();
    await finish();
    assert.deepEqual(await saved(), []);
    assert.match(await title.textContent(), /停止/);
  });
  await test('preview-only image is not reported as downloaded', async () => {
    await get(() => {fixture.rows[0].media.photo.sizes = [{_: 'photoStrippedSize'}];});
    await launch();
    assert.deepEqual(await saved(), ['72', '73']);
    assert.match(await page.locator('.wk-media-detail').textContent(), /1 项失败/);
  });
  await test('per-message protection does not override other native restrictions', async () => {
    await get(() => {
      fixture.rows[0].pFlags.noforwards = true;
      fixture.rows[2].pFlags.noforwards = true;
      fixture.rows[2].denied = true;
    });
    await launch();
    assert.deepEqual(await saved(), ['71','72']);
  });
  await test('account-specific Web K URL and keyboard activation', async () => {
    await right();
    await action.press('Enter');
    await finish();
    assert.deepEqual(await saved(), ['71','72','73']);
  }, web + '?account=2#-10001');
  await queueTests({page, test, get, right, action, single, saved, title, finish, artifacts, downloads});
  await historyTests({page, test, get, right, action, single, saved, title, finish, launch,
    artifacts, downloads, launchProfile});
} catch (error) {
  console.error('Page errors:', errors);
  await page.screenshot({path:path.join(artifacts,'failure.png')}).catch(() => {});
  throw error;
} finally {
  await context.close();
}
console.log(count, 'offline browser tests passed.');
