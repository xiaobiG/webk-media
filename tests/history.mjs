import {strict as assert} from 'node:assert';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import path from 'node:path';

export default async function historyTests({
  page, test, get, right, action, single, saved, title, finish, launch,
  artifacts, downloads, launchProfile
}) {
  const button = name => page.locator('.wk-media-' + name);
  const detail = button('detail');
  const again = button('again');
  const control = button('control');
  const ids = ['71', '72', '73'];
  const shot = name => page.screenshot({path: path.join(artifacts, name + '.png')});
  const verify = async expected => {
    await finish();
    assert.deepEqual(await saved(), expected);
  };
  const select = async (...mids) => {
    await page.evaluate(list => fixture.select(...list), mids);
    await button('pick').click();
    await finish();
    await get(() => fixture.select());
  };

  await test('history: reload skips the entire album, trusted override is one-shot', async () => {
    await launch();
    await page.reload();
    const offset = downloads.length;
    await get(() => {fixture.emitDownloads = true;});
    await launch();
    await verify([]);
    assert.equal(downloads.length, offset);
    assert.match(await title.textContent(), /没有新文件/);
    assert.match(await detail.textContent(), /已跳过 3 项/);
    assert.equal(await button('progress').evaluate(e => e.value === e.max && e.max === 3), true);
    await shot('history');
    await again.evaluate(el => el.click());
    assert.deepEqual(await saved(), []);
    await again.click();
    await verify(ids);
    assert.equal(await again.isVisible(), false);
    for (let i = 0; i < 60 && downloads.length < offset + 3; i++) await page.waitForTimeout(30);
    assert.equal(downloads.length, offset + 3);
    await launch();
    await verify(ids);
    assert.equal(downloads.length, offset + 3);
  });

  await test('history: same file in another chat and message, new reference and caption', async () => {
    await select(12);
    await get(() => {
      const f = fixture;
      const copy = f.message(510, f.doc('72'), 202, 'another-group');
      copy.media.document.file_reference = new Uint8Array([9, 2, 3]);
      copy.media.document.file_name = 'renamed.mp4';
      copy.message = 'new caption';
      f.rows.push(copy);
      f.select(11, 13);
      appImManager.chat.selection.selectedMids.set(202, new Set([510]));
    });
    await right('#first');
    await button('selected').click();
    await verify(['72', '71', '73']);
    assert.match(await title.textContent(), /已交给浏览器 2 项/);
    assert.match(await detail.textContent(), /已跳过 1 项/);
    await again.click();
    await verify(['72', '71', '73', '72']);
  });

  await test('history: numeric string, 64-bit precision, type and filename independence', async () => {
    await get(() => {
      const f = fixture;
      f.rows[0].media.photo.id = '9007199254740992';
      f.rows[1].media.document.id = '9007199254740992';
      f.rows[2].media.photo.id = '9007199254740993';
    });
    await launch();
    await verify(['9007199254740992', '9007199254740992', '9007199254740993']);
    await get(() => {fixture.rows[1].media.document.id = '9007199254740994';});
    await launch();
    await verify(['9007199254740992', '9007199254740992', '9007199254740993', '9007199254740994']);
    assert.match(await detail.textContent(), /已跳过 2 项/);
    await get(() => {fixture.rows[0].media.photo.id = 123;});
    await select(11);
    await get(() => {fixture.rows[0].media.photo.id = '123';});
    await select(11);
    assert.match(await title.textContent(), /没有新文件/);
  });

  await test('history: accounts are independent and switching back restores skips', async () => {
    await launch();
    await get(() => {rootScope.myId++;});
    await launch();
    await verify([...ids, ...ids]);
    await get(() => {rootScope.myId--;});
    await launch();
    await verify([...ids, ...ids]);
    assert.match(await detail.textContent(), /已跳过 3 项/);
    await get(() => {rootScope.myId++;});
    await again.click();
    await verify([...ids, ...ids]);
    assert.match(await title.textContent(), /账号已切换/);
  });

  await test('history: cancellation records only an already-started successful handoff', async () => {
    await get(() => {fixture.loading = true; fixture.more();});
    await right();
    await action.click();
    await page.waitForFunction(() => fixture.inFlight === 1);
    await right('#b-one');
    await action.click();
    await control.click();
    await get(() => {fixture.loading = false; fixture.next();});
    await verify(['71']);
    await page.reload();
    await get(() => {fixture.more();});
    await select(11,12,13,21,22);
    await verify(['72','73','81','82']);
    assert.match(await detail.textContent(), /已跳过 1 项/);
  });

  await test('history: a late completion is recorded for the originating account only', async () => {
    await get(() => {fixture.loading = true;});
    await right();
    await action.click();
    await page.waitForFunction(() => fixture.inFlight === 1);
    await get(() => {rootScope.myId++; fixture.loading = false; fixture.next();});
    await verify(['71']);
    await launch();
    await verify(['71', ...ids]);
    await page.reload();
    await launch();
    await verify(['72','73']);
  });

  await test('history: failed first copy does not prevent a later queued copy from succeeding', async () => {
    await get(() => {
      fixture.rows[2].media = fixture.rows[0].media;
      fixture.failOnce = ['71'];
    });
    await launch();
    await verify(['72','71']);
    await button('retry').click();
    await verify(['72','71']);
    assert.match(await detail.textContent(), /本次重复 1 项/);
    assert.equal(await button('retry').isVisible(), false);
  });

  await test('history: rejected media is submitted next time, successes are skipped', async () => {
    await get(() => {fixture.failOnce = ['72'];});
    await launch();
    await verify(['71','73']);
    await control.click();
    await launch();
    await verify(['71','73','72']);
    assert.match(await detail.textContent(), /已跳过 2 项/);
    await shot('history-mixed');
    await page.reload();
    await launch();
    await verify([]);
    assert.match(await detail.textContent(), /已跳过 3 项/);
  });

  await test('history: failed and historical subsets stay separate, retries preserve override', async () => {
    await get(() => {fixture.more();});
    await select(11,21);
    await get(() => {fixture.failOnce = ['72'];});
    await select(11,12,13,21,22);
    await verify(['71','81','73','82']);
    assert.match(await detail.textContent(), /1 项失败.*已跳过 2 项/);
    await shot('history-failed');
    await button('retry').click();
    await verify(['71','81','73','82','72']);
    await get(() => {fixture.failOnce = ['81'];});
    await again.click();
    await verify(['71','81','73','82','72','71']);
    assert.equal(await again.isVisible(), false);
    await button('retry').click();
    await verify(['71','81','73','82','72','71','81']);
    assert.match(await title.textContent(), /已交给浏览器 5 项/);
  });

  await test('history: forwarded duplicates in multi-select are replayed only once', async () => {
    await get(() => {fixture.rows[2].media = fixture.rows[0].media;});
    await select(11);
    await select(11,12,13);
    await verify(['71','72']);
    assert.match(await detail.textContent(), /已跳过 1 项.*本次重复 1 项/);
    await again.click();
    await verify(['71','72','71']);
  });

  await test('history: viewer single, group and selection share records, replay revalidates edits', async () => {
    await get(() => {fixture.openViewer();});
    await page.locator('.media-viewer-mover').click({button:'right'});
    await single.click();
    await verify(['72']);
    await page.reload();
    await launch();
    await verify(['71','73']);
    assert.match(await detail.textContent(), /已跳过 1 项/);
    await get(() => {fixture.rows[1].media.document = fixture.doc('99');});
    await again.click();
    await verify(['71','73']);
    assert.match(await detail.textContent(), /1 项跳过/);
    await select(11,12);
    await verify(['71','73','99']);
  });

  await test('history: unavailable storage uses tab memory and reports degraded persistence', async () => {
    await get(() => {
      Object.defineProperty(window, 'indexedDB', {get() {throw Error('blocked');}});
      Object.defineProperty(navigator, 'locks', {value: undefined});
    });
    await launch();
    await verify(ids);
    assert.match(await detail.textContent(), /本地记录读写异常/);
    assert.equal(await button('retry').isVisible(), false);
    await launch();
    await verify(ids);
    assert.match(await detail.textContent(), /已跳过 3 项/);
    await page.reload();
    await launch();
    await verify(ids);
  });

  await test('history: write-only failure never converts a completed transfer to a failure', async () => {
    await get(() => {
      IDBObjectStore.prototype.put = () => {throw new DOMException('quota', 'QuotaExceededError');};
    });
    await launch();
    await verify(ids);
    assert.match(await detail.textContent(), /本地记录读写异常/);
    await launch();
    await verify(ids);
    assert.equal(await button('retry').isVisible(), false);
    assert.equal(await again.isVisible(), true);
  });

  for (const outcome of ['success', 'failure', 'cancel waiting']) {
    await test('history: two tabs, same file during transfer, ' + outcome, async () => {
      const other = await page.context().newPage();
      try {
        await other.goto(page.url());
        await get(() => {fixture.loading = true; appImManager.chat.noForwards = true;});
        await other.evaluate(() => {appImManager.chat.noForwards = true;});
        if (outcome === 'failure') await get(() => {fixture.failOnce = ['72'];});
        await right();
        await single.click();
        await page.waitForFunction(() => fixture.inFlight === 1);
        await other.locator('#middle').click({button:'right'});
        await other.locator('.wk-media-one').click();
        await other.waitForFunction(async () => (await navigator.locks.query()).pending
          .some(lock => lock.name.startsWith('wk-media:')));
        assert.deepEqual(await other.evaluate(() => fixture.saved), []);
        if (outcome === 'cancel waiting') {
          await other.locator('.wk-media-state').filter({hasText:'等待其他标签页'}).waitFor();
          await other.locator('.wk-media-control').click();
          await other.waitForFunction(() => document.querySelector('.wk-media-control')?.textContent === '关闭');
          assert.match(await other.locator('.wk-media-title').textContent(), /已停止/);
        }
        await get(() => {fixture.loading = false; fixture.next();});
        await verify(outcome === 'failure' ? [] : ['72']);
        await other.waitForFunction(() => document.querySelector('.wk-media-control')?.textContent === '关闭');
        assert.deepEqual(await other.evaluate(() => fixture.saved), outcome === 'failure' ? ['72'] : []);
        if (outcome === 'success') assert.match(await other.locator('.wk-media-detail').textContent(), /已跳过 1 项/);
      } finally {
        await other.close();
      }
    });
  }

  await test('history: persistent after Chromium restart, database contains only fingerprints', async () => {
    const parent = await realpath(artifacts);
    const profile = await mkdtemp(path.join(parent, 'history-profile-'));
    try {
      for (const restart of [false, true]) {
        const browser = await launchProfile(profile);
        try {
          const tab = browser.pages()[0];
          await tab.goto(page.url());
          await tab.locator('#first').click({button:'right'});
          await tab.locator('.wk-media-save').click();
          await tab.waitForFunction(() => document.querySelector('.wk-media-control')?.textContent === '关闭');
          assert.deepEqual(await tab.evaluate(() => fixture.saved), restart ? [] : ids);
          const records = await tab.evaluate(() => new Promise((resolve, reject) => {
            const open = indexedDB.open('wk-media-downloads');
            open.onerror = reject;
            open.onsuccess = () => {
              const db = open.result;
              const tx = db.transaction('sent');
              const keys = tx.objectStore('sent').getAllKeys();
              const values = tx.objectStore('sent').getAll();
              tx.oncomplete = () => resolve({keys: keys.result, values: values.result});
              tx.onabort = reject;
              db.close();
            };
          }));
          assert.deepEqual(records.values, [1,1,1]);
          assert.ok(records.keys.every(key => /^[A-Za-z0-9+/]{43}=$/.test(key)));
        } finally {
          await browser.close();
        }
      }
    } finally {
      const target = await realpath(profile);
      assert.equal(path.dirname(target), parent);
      assert.match(path.basename(target), /^history-profile-[a-zA-Z0-9]+$/);
      await rm(target, {recursive:true, maxRetries:3});
    }
  });
}
