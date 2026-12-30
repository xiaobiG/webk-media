import {strict as assert} from 'node:assert';
import path from 'node:path';

export default async function queueTests({
  page, test, get, right, action, single, saved, title, finish, artifacts, downloads
}) {
  const button = name => page.locator('.wk-media-' + name);
  const rows = button('row');
  const selected = button('selected');
  const pick = button('pick');
  const detail = button('detail');
  const sentIds = ['71','72','73','81','82','91'];
  const begin = async (protectedMode = false) => {
    await page.evaluate(flag => {
      fixture.more();
      fixture.loading = true;
      appImManager.chat.noForwards = flag;
    }, protectedMode);
    await right('#first');
    await action.click();
    await page.waitForFunction(() => fixture.inFlight === 1);
  };
  const release = () => get(() => {fixture.loading = false; fixture.next();});
  const append = async (target, one = false) => {
    await right(target);
    const item = one ? single : action;
    assert.match(await item.innerText({timeout:1300}), /加入下载队列/);
    assert.equal(await item.getAttribute('aria-disabled'), null);
    await item.click();
  };
  const appendBC = async () => {
    await append('#b-one');
    await append('#c-one',true);
    assert.equal(await rows.count(), 3);
  };
  const shot = name => page.screenshot({path:path.join(artifacts,name+'.png')});
  const verifyOrder = async ids => {
    await finish();
    assert.deepEqual(await saved(), ids);
    assert.equal(await get(() => fixture.peak), 1);
    assert.equal(await rows.count(), 0);
  };

  await test('queue: continuous right-click A/B/C, FIFO and six Chromium file events', async () => {
    const offset = downloads.length;
    await get(() => {fixture.emitDownloads = true;});
    await begin();
    await appendBC();
    assert.match(await title.textContent(), /0 \/ 6/);
    assert.deepEqual(await saved(), []);
    await shot('queue');
    await button('fold').click();
    assert.equal(await rows.first().isVisible(), false);
    assert.match(await title.textContent(), /等待 2/);
    await shot('fold');
    await button('fold').click();
    await release();
    await verifyOrder(sentIds);
    await page.waitForFunction(() => !document.querySelector('.wk-media-row'));
    for (let i=0; i<60 && downloads.length<offset+6; i++) await page.waitForTimeout(30);
    assert.deepEqual(downloads.slice(offset).map(d => d.suggestedFilename()).sort(),
      ['71.jpg','72.mp4','73.jpg','81.mp4','82.jpg','91.mp4']);
  });

  await test('queue: pause while a file is in flight, append while paused, resume', async () => {
    await begin();
    await button('pause').click();
    await release();
    await page.waitForFunction(() => fixture.saved.length === 1);
    await appendBC();
    assert.deepEqual(await saved(), ['71']);
    assert.match(await title.textContent(), /暂停/);
    await button('pause').click();
    await verifyOrder(sentIds);
  });

  await test('queue: remove only B from the waiting list', async () => {
    await begin(true);
    await appendBC();
    await button('remove').filter({visible:true}).first().click();
    assert.equal(await rows.count(), 2);
    await release();
    await verifyOrder(['71','72','73','91']);
  });

  await test('queue: clear waiting tasks without cancelling A, allow later additions', async () => {
    await begin();
    await appendBC();
    await button('clear').click();
    assert.equal(await rows.count(), 1);
    await append('#b-two');
    await release();
    await verifyOrder(sentIds.slice(0,5));
  });

  await test('queue: stop all does not interrupt the already submitted file', async () => {
    await begin(true);
    await appendBC();
    await button('control').click();
    await release();
    await verifyOrder(['71']);
    assert.match(await title.textContent(), /已停止/);
  });

  await test('queue: duplicate current group, pending group and pending single are ignored', async () => {
    await begin(true);
    await append('#last');
    await append('#b-one');
    await append('#b-two');
    await append('#b-one', true);
    assert.equal(await rows.count(), 2);
    assert.match(await detail.textContent(), /重复/);
    await release();
    await verifyOrder(sentIds.slice(0,5));
  });

  await test('queue: single followed by its album only adds the remaining items', async () => {
    await begin();
    await append('#b-two',true);
    await append('#b-one');
    await release();
    await verifyOrder(['71','72','73','82','81']);
  });

  await test('queue: viewer shares the chat queue and deduplicates albums', async () => {
    await begin(true);
    await get(() => {fixture.openViewer(3);});
    const stage = page.locator('.media-viewer-mover');
    await stage.click({button:'right'});
    assert.match(await action.innerText({timeout:1300}), /加入下载队列/);
    await action.click();
    assert.equal(await rows.count(), 2);
    await stage.click({button:'right'});
    await single.click();
    await release();
    await verifyOrder(sentIds.slice(0,5));
  });

  await test('queue: an unavailable album cannot block later messages', async () => {
    await begin();
    await appendBC();
    await get(() => {fixture.history = fixture.history.filter(m => m.mid < 20);});
    await release();
    await verifyOrder(['71','72','73','91']);
    assert.match(await detail.textContent(), /没有找到原相册/);
  });

  await test('queue: failures across messages retry independently of successful files', async () => {
    await begin(true);
    await appendBC();
    await get(() => {fixture.failOnce = ['72','81'];});
    await release();
    await verifyOrder(['71','73','82','91']);
    assert.match(await detail.textContent(), /2 项失败/);
    await button('retry').click();
    await verifyOrder(['71','73','82','91','72','81']);
    assert.match(await title.textContent(), /已交给浏览器 6 项/);
    assert.equal(await button('retry').isVisible(),false);
  });

  await test('queue: changing chats does not cancel or confuse matching message IDs', async () => {
    await begin(true);
    await get(() => {
      const f = fixture;
      const node = document.querySelector('.bubble');
      const original = appImManager.chat;
      const another = { ...original, selection: {}, peerId: 202 };
      another.contextMenu = new original.contextMenu.constructor(another);
      appImManager.chat = another;
      appImManager.chats.push(another);
      const newer = [f.message(11,f.doc('101'),202),f.message(12,f.photo('102'),202)];
      f.rows.push(...newer);
      f.group.push(...newer);
      node.dataset.peerId = '202';
      node.dataset.mid = '12';
      node.querySelector('#last').remove();
      node.addEventListener('contextmenu', e => {
        e.stopPropagation();
        another.contextMenu.onContextMenu(e);
      });
    });
    await append('#first');
    await release();
    await verifyOrder(['71','72','73','101','102']);
  });

  await test('queue: re-adding a failed single removes the obsolete retry button', async () => {
    await begin(true);
    await get(() => {fixture.failOnce = ['72'];});
    await release();
    await verifyOrder(['71','73']);
    await right('#middle');
    await single.click();
    await verifyOrder(['71','73','72']);
    assert.equal(await button('retry').isVisible(), false);
    assert.match(await title.textContent(), /已交给浏览器 3 项/);
  });

  await test('queue: edits to a regular waiting album never submit replacement files', async () => {
    await begin();
    await append('#b-two');
    await get(() => {fixture.rows.find(m => m.mid === 22).media.photo = fixture.photo('999');});
    await release();
    await verifyOrder(['71','72','73','81']);
    assert.match(await detail.textContent(), /1 项跳过/);
  });

  await test('queue: account change while paused clears waiting tasks', async () => {
    await begin();
    await appendBC();
    await button('pause').click();
    await release();
    await page.waitForFunction(() => fixture.saved.length === 1);
    await get(() => {rootScope.myId++;});
    await verifyOrder(['71']);
    assert.match(await title.textContent(), /账号已切换/);
  });

  await test('queue: switching accounts stops current and future requests', async () => {
    await begin(true);
    await appendBC();
    await get(() => {rootScope.myId++;});
    await release();
    await verifyOrder(['71']);
    assert.match(await title.textContent(), /账号已切换/);
    assert.equal(await button('retry').isVisible(),false);
  });

  await test('multi-select: group selected members only, deduplicate and skip text and timers', async () => {
    await get(() => {
      fixture.more();
      fixture.select(13,11,21,31,32,33);
      fixture.extraSelection = [fixture.rows[0],fixture.rows[1]];
    });
    await right('#first');
    assert.equal(await selected.locator('.wk-media-count').textContent(), '4');
    assert.equal(await action.count(), 0);
    await shot('selection');
    await selected.press('Enter');
    await verifyOrder(['71','73','81','91']);
    assert.equal(await get(() => fixture.calls.some(c => c[0] === 'history')),false);
  });

  await test('multi-select: protected selection toolbar, frozen at click after deselection', async () => {
    await get(() => {
      fixture.more();
      appImManager.chat.noForwards = true;
      fixture.loading = true;
      fixture.select(22,21,12,33);
    });
    assert.equal(await pick.count(), 1);
    await pick.click();
    await page.waitForFunction(() => fixture.inFlight === 1);
    await get(() => {fixture.select();});
    await release();
    await verifyOrder(['81','82','72']);
    assert.equal(await get(() => fixture.calls.some(c => c[0] === 'history')),false);
  });

  await test('multi-select: append an overlapping selection while downloading', async () => {
    await begin(true);
    await get(() => {fixture.select(11,13,22,31);});
    await right('#b-two');
    assert.match(await selected.textContent(), /加入队列/);
    await selected.click();
    assert.equal(await rows.count(), 3);
    await pick.click();
    assert.equal(await rows.count(), 3);
    await release();
    await verifyOrder(['71','72','73','82','91']);
  });

  await test('multi-select: selection changes during async lookup invalidate the action', async () => {
    await get(() => {fixture.more();fixture.select(11,21);fixture.holdSelection=true;});
    await pick.click();
    await page.waitForFunction(() => fixture.selectionReady);
    await get(() => {fixture.select(31);fixture.selectionReady();});
    await button('toast').waitFor();
    assert.deepEqual(await saved(), []);
    assert.match(await button('toast').textContent(), /选择已变化/);
  });

  await test('multi-select: ignore menu actions on a stale selection', async () => {
    await get(() => {fixture.more(); fixture.select(12,21);});
    await right('#middle');
    await get(() => {fixture.select(11,31);});
    await selected.click();
    await button('toast').waitFor();
    assert.deepEqual(await saved(), []);
  });

  await test('multi-select: identical message and group IDs in different chats stay separate', async () => {
    await get(() => {
      const f = fixture;
      f.rows.push(f.message(11,f.photo('500'),202));
      f.select(11,12);
      appImManager.chat.selection.selectedMids.set(202,new Set([11]));
    });
    await pick.click();
    await verifyOrder(['71','72','500']);
  });

  await test('multi-select: no eligible media and no synthetic clicks', async () => {
    await get(() => {fixture.more();fixture.select(11,12);});
    await pick.evaluate(el => el.click());
    assert.deepEqual(await saved(), []);
    await get(() => {fixture.select(32,33);});
    await pick.click();
    await button('toast').waitFor();
    assert.deepEqual(await saved(), []);
    assert.equal(await button('panel').count(),0);
  });

  await test('multi-select: long queue keeps the controls visible and transfers in order', async () => {
    await get(() => {
      const mids = Array.from({length:100}, (_, i) => i+100);
      for (const mid of mids) {
        const row = fixture.message(mid,fixture.photo('bulk-' + mid));
        delete row.grouped_id;
        fixture.rows.push(row);
      }
      fixture.loading = true;
      fixture.select(...mids);
    });
    await pick.click();
    await page.waitForFunction(() => fixture.inFlight === 1);
    assert.equal(await rows.count(),100);
    assert.ok(await button('list').evaluate(e => e.scrollHeight > e.clientHeight));
    assert.ok(await button('pause').evaluate(e => {
      const r=e.getBoundingClientRect();
      return e.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
    }));
    await button('fold').click();
    await release();
    await verifyOrder(Array.from({length:100}, (_, i) => 'bulk-' + (100 + i)));
  });

  await test('queue: paused between messages can be cleared without losing the completed count', async () => {
    await get(() => { fixture.more(); fixture.loading=true; appImManager.chat.noForwards=true; });
    await right('#c-one');
    await single.click();
    await page.waitForFunction(() => fixture.inFlight === 1);
    await append('#b-two');
    await button('pause').click();
    await release();
    await page.waitForFunction(() => fixture.saved.length === 1 && !document.querySelector('.wk-current'));
    await button('clear').click();
    await verifyOrder(['91']);
    assert.match(await title.textContent(), /已交给浏览器 1 项/);
  });

  for (const field of ['isScheduled','isReportSelection']) {
    await test('multi-select: disabled in ' + field, async () => {
      await page.evaluate(field => {appImManager.chat.selection[field] = true; fixture.select(11,12);}, field);
      await right('#first');
      assert.equal(await pick.count(),0);
      assert.equal(await selected.count(),0);
      assert.deepEqual(await saved(), []);
    });
  }
}
