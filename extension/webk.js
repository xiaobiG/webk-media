// Runs in Web K's main world to call its existing message and download managers.
// Download history contains only account-scoped media fingerprints in IndexedDB.
(() => {
  'use strict';

  if (window !== window.top || location.origin !== 'https://web.telegram.org'
      || !location.pathname.startsWith('/k/')) return;

  const MAX_ALBUM = 10;
  const key = value => String(value ?? '');
  const equal = (a, b) => a != null && key(a) === key(b);
  const memberId = message => message?.mid ?? message?.id;
  const groupId = message => key(message?.grouped_id);
  const array = value => Array.isArray(value) ? value : [];
  const isMessage = m => m?._ === 'message' && m.peerId != null && memberId(m) != null;
  const icon = 'M12 3v11m-4-4 4 4 4-4M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3M3 5h4M17 5h4';
  let queue;
  let releaseWatch;

  function isUnavailable(m) {
    const f = m?.pFlags ?? {};
    return !isMessage(m) || f.is_outgoing || f.sponsored || f.ephemeral_anchored
      || f.ephemeral || m.ephemeral_id != null || m.ttl_period || m.media?.ttl_seconds
      || m.media?.extended_media || m.media?._ === 'messageMediaPaidMedia'
      || m.media?._ === 'messageMediaInvoice' || m.media?.pFlags?.ttl_seconds;
  }

  function visualDocument(doc) {
    if (doc?._ !== 'document' || !doc.id || doc.sticker
        || ['sticker', 'voice', 'audio', 'emoji', 'pdf'].includes(doc.type)) return false;
    const attrs = array(doc.attributes);
    if (attrs.some(a => ['documentAttributeSticker', 'documentAttributeCustomEmoji',
      'documentAttributeAudio'].includes(a?._))) return false;
    const name = doc.file_name || attrs.find(a => a?._ === 'documentAttributeFilename')?.file_name || '';
    if (/\.(?:exe|com|bat|cmd|msi|scr|url|lnk|js|ps1|hta|scf|vbs)\s*$/i.test(name)) return false;
    const mime = String(doc.mime_type || '').toLowerCase();
    if (mime.startsWith('audio/')) return false;
    return ['video', 'round', 'gif', 'photo'].includes(doc.type)
      || /^(?:image|video)\//.test(mime)
      || attrs.some(a => a?._ === 'documentAttributeVideo')
      || ((!mime || mime === 'application/octet-stream')
          && /\.(?:jpe?g|jfif|png|gif|avif|heic|heif|bmp|webp|tiff?|mp4|m4v|mov|mkv|webm|avi|mpg|mpeg|wmv|flv|3gp)$/i.test(name));
  }

  // Walk only media blocks in the message body. References, linked articles,
  // avatars, Web previews and document thumbnails are not attachments.
  function richMedia(page, append) {
    const photos = new Map(array(page.photos).map(p => [key(p.id), p]));
    const docs = new Map(array(page.documents).map(d => [key(d.id), d]));
    const visit = block => {
      switch (block?._) {
        case 'pageBlockPhoto':
          append(photos.get(key(block.photo_id)), 'photo', block.photo_id);
          break;
        case 'pageBlockVideo':
          append(docs.get(key(block.video_id)), 'document', block.video_id);
          break;
        case 'pageBlockCollage':
        case 'pageBlockSlideshow':
          array(block.items).forEach(visit);
          break;
        case 'pageBlockList':
        case 'pageBlockOrderedList':
          array(block.items).forEach(item => array(item.blocks).forEach(visit));
          break;
        case 'pageBlockCover':
          visit(block.cover);
          break;
        case 'pageBlockDetails':
        case 'pageBlockBlockquoteBlocks':
        case 'pageBlockEmbedPost':
          array(block.blocks).forEach(visit);
          break;
      }
    };
    array(page.blocks).forEach(visit);
  }

  function attachments(m) {
    const files = new Map();
    const add = (media, kind, id = media?.id) => {
      if (id == null || (kind === 'document' && media && !visualDocument(media))) return;
      const identity = key(memberId(m)) + '/' + kind + '/' + key(id);
      if (!files.has(identity)) files.set(identity, { identity, message: m, media, kind, mediaId: key(id) });
    };
    if (m.media?._ === 'messageMediaPhoto') add(m.media.photo, 'photo');
    if (m.media?._ === 'messageMediaDocument') add(m.media.document, 'document');
    if (m.rich_message) richMedia(m.rich_message, add);
    return [...files.values()];
  }

  function sameAlbum(m, anchor) {
    return isMessage(m) && equal(m.peerId, anchor.peerId)
      && groupId(m) === groupId(anchor)
      && (groupId(anchor) || equal(memberId(m), memberId(anchor)));
  }

  function ordered(rows, anchor) {
    const found = new Map();
    for (const row of rows) {
      if (sameAlbum(row, anchor)) found.set(key(memberId(row)), row);
    }
    return [...found.values()].sort((a, b) => Number(memberId(a)) - Number(memberId(b)));
  }

  function canOffer(scope, m) {
    if (isUnavailable(m)) return false;
    if (m.rich_message) return !array(m.restriction_reason).length;
    if (typeof scope.nativeCheck !== 'function') return false;
    // Keep Web K's type and revealed-media checks. This temporary view is
    // never written back to the chat, message store or forwarding controls.
    const view = m.pFlags?.noforwards
      ? { ...m, pFlags: { ...m.pFlags, noforwards: false } } : m;
    return scope.nativeCheck(view, undefined, false, scope.chat.container) === true;
  }

  function menuFiles(scope) {
    const files = scope.rows.filter(row => canOffer(scope, row)).flatMap(attachments);
    scope.files = scope.loadedOnly ? files.filter(file => file.media?._ === file.kind) : files;
    scope.partial ||= scope.loadedOnly && (scope.files.length < files.length
      || scope.rows.some(m => m.rich_message?.pFlags?.part));
    return scope.files;
  }

  function makeScope(chat, anchor, members, loadedOnly, selection = false) {
    const ctx = chat?.contextMenu;
    const managers = ctx?.managers || chat?.managers || window.rootScope?.managers;
    const messages = managers?.appMessagesManager;
    const account = window.rootScope?.myId;
    const downloader = window.appDownloadManager;
    if (!ctx || !account || !messages || !downloader?.downloadToDisc || !messages.getMessageByPeer
        || (!selection && chat.selection?.isSelecting) || chat.selection?.isScheduled
        || chat.selection?.isReportSelection
        || isUnavailable(anchor)) return;
    const rows = ordered([...members, anchor], anchor);
    return {
      chat, messages, account, downloader, anchor, rows,
      loadedOnly: loadedOnly || chat.noForwards || rows.some(m => m.pFlags?.noforwards),
      nativeCheck: ctx.constructor.canDownload?.bind(ctx.constructor),
      partial: false
    };
  }

  function capture(chat, ctx) {
    if (ctx.isSponsored || ctx.avatarPeerId || ctx.selectedMessages?.length
        || ctx.isTextSelected || ctx.isWidgetTextSelected) return;
    const anchor = ctx.message;
    const scope = makeScope(chat, anchor, array(ctx.groupedMessages),
      ctx.noForwards || ctx.contentNoForwards || ctx.bubble?.classList.contains('no-forwards'));
    if (scope?.loadedOnly && groupId(anchor)) {
      // Save just the members of the selected bubble, never adjacent history.
      const tiles = ctx.bubble?.querySelectorAll('.grouped-item[data-mid]') || [];
      const ids = new Set([...tiles].filter(tile =>
        !tile.dataset.peerId || equal(tile.dataset.peerId, anchor.peerId))
        .map(tile => tile.dataset.mid));
      if (ids.size) scope.rows = scope.rows.filter(m => ids.has(key(memberId(m))));
      else scope.rows = [anchor];
      scope.partial = scope.rows.length < Math.max(ids.size, 2);
    }
    return scope;
  }

  class Unavailable extends Error {}
  class Cancelled extends Error {}
  class AccountChanged extends Error {}
  function sessionMatches(scope) {
    return equal(window.rootScope?.myId, scope.account)
      && window.appDownloadManager === scope.downloader;
  }
  function checkSession(batch) {
    if (batch.stopping) throw new Cancelled();
    if (!sessionMatches(batch.scope)) throw new AccountChanged();
  }

  // Limit only the extra history lookup. Never put a size-independent timeout
  // on the actual transfer of a large file.
  async function historyWindow(batch, options) {
    let timer;
    try {
      return await Promise.race([
        batch.scope.messages.requestHistory(options),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('history timeout')), 15000);
          batch.stopLookup = () => reject(new Cancelled());
        })
      ]);
    } finally {
      clearTimeout(timer);
      batch.stopLookup = null;
    }
  }

  async function resolveRows(batch) {
    const { anchor, messages } = batch.scope;
    if (!groupId(anchor)) return [anchor];

    const gid = anchor.grouped_id;
    const freshGroup = async () => ordered(
      array(await messages.getMessagesByGroupedId(gid)), anchor);
    let rows = await freshGroup();
    checkSession(batch);
    const includesAnchor = list => list.some(m => equal(memberId(m), memberId(anchor)));
    if (!includesAnchor(rows)) throw new Unavailable('相册已变更，请重新右键下载');

    // Web K can initially know only the fragment at a history boundary.
    // Use its own history window on explicit click, never while browsing.
    if (rows.length < MAX_ALBUM) {
      try {
        const range = MAX_ALBUM + 1;
        const result = await historyWindow(batch, {
          peerId: anchor.peerId, offsetId: memberId(anchor),
          addOffset: -range, limit: range * 2
        });
        checkSession(batch);
        const server = array(result?.messages).filter(m => m?._ === 'message'
          && groupId(m) === groupId(anchor)
          && (m.peerId == null || equal(m.peerId, anchor.peerId)));
        if (!server.length) throw new Unavailable('没有找到原相册，请刷新消息后重试');
        const refreshed = await freshGroup();
        const confirmed = refreshed.filter(m => server.some(row =>
          equal(row.mid, m.mid) || equal(row.id, m.id)));
        if (!includesAnchor(confirmed) || confirmed.length < server.length
            || confirmed.length < rows.length) {
          throw new Unavailable('相册内容已变化，请重新打开消息');
        }
        rows = confirmed;
      } catch (error) {
        if (error instanceof Unavailable || error instanceof Cancelled || error instanceof AccountChanged) throw error;
        batch.partial = true;
      }
    }
    return rows;
  }

  // Queue entries are message-specific. History below follows the media itself.
  function scopeKey(message) {
    return key(message.peerId) + '/' + (groupId(message) ? 'a' + groupId(message) : 'm' + memberId(message));
  }

  function taskFor(scope, single = null) {
    const files = single ? [single] : scope.files;
    const expand = !single && !scope.loadedOnly
      && Boolean(groupId(scope.anchor) || scope.anchor.rich_message?.pFlags?.part);
    return {
      scope, key: scopeKey(scope.anchor), single, expand, skipped: 0,
      partial: !single && scope.partial, stopping: false,
      jobs: files.map(f => ({ ...f, status: 'queued' })), excluded: new Set()
    };
  }

  async function plan(batch) {
    const { scope } = batch;
    const rows = await resolveRows(batch);
    const jobs = [];
    const byMessage = new Map();
    for (const job of batch.jobs) {
      const mid = key(memberId(job.message));
      if (!byMessage.has(mid)) byMessage.set(mid, []);
      byMessage.get(mid).push(job);
    }
    for (let row of rows) {
      checkSession(batch);
      if (!canOffer(scope, row)) {
        batch.skipped++;
        continue;
      }
      const mid = key(memberId(row));
      // Keep identities already shown to the user. Only add unknown album
      // members and full rich bodies when the normal Web K lookup completes.
      if (byMessage.has(mid) && !row.rich_message?.pFlags?.part) {
        jobs.push(...byMessage.get(mid));
        continue;
      }
      if (row.rich_message?.pFlags?.part) {
        const body = await scope.messages.getRichMessage(row.peerId, memberId(row));
        checkSession(batch);
        if (!body || body.pFlags?.part) throw new Unavailable('图文没有加载完整，请打开正文后重试');
        row = { ...row, rich_message: body };
      }
      for (const file of attachments(row)) {
        if (!batch.excluded.has(file.identity)) jobs.push({ ...file, status: 'queued' });
      }
    }
    if (!jobs.length) throw new Unavailable('没有可下载的图片和视频');
    batch.jobs = jobs;
    batch.expand = false;
  }

  // Never convert Telegram's 64-bit IDs to Number or use a filename, transient
  // file_reference, message ID or chat ID as the identity of a saved file.
  const memoryHistory = new Set();
  async function fingerprint(account, job) {
    const value = JSON.stringify([key(account), job.kind, job.mediaId]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return btoa(String.fromCharCode(...new Uint8Array(digest)));
  }

  // Use a separate database on the Web K origin. One short transaction per
  // lookup or commit. Never keep a database transaction open over a transfer.
  function historyEntry(id, write = false) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('wk-media-downloads', 1);
      let expired = false;
      const fail = () => {
        expired = true;
        clearTimeout(timeout);
        reject(new Error('history unavailable'));
      };
      const timeout = setTimeout(fail, 3000);
      open.onblocked = open.onerror = fail;
      open.onupgradeneeded = () => open.result.createObjectStore('sent');
      open.onsuccess = () => {
        const db = open.result;
        try {
          if (expired) return;
          const tx = db.transaction('sent', write ? 'readwrite' : 'readonly');
          const store = tx.objectStore('sent');
          const request = write ? store.put(1, id) : store.get(id);
          tx.onabort = fail;
          tx.oncomplete = () => {
            clearTimeout(timeout);
            resolve(request.result === 1);
          };
        } catch {
          fail();
        } finally {
          db.close();
        }
      };
    });
  }

  async function savedBefore(q, id) {
    if (memoryHistory.has(id)) {
      q.historyWarning = true;
      return true;
    }
    try {
      return await historyEntry(id);
    } catch {
      q.historyWarning = true;
      return false;
    }
  }

  async function remember(q, id) {
    try {
      await historyEntry(id, true);
      memoryHistory.delete(id);
    } catch {
      // A storage failure must not turn a successful handoff into a retry.
      q.historyWarning = true;
      memoryHistory.add(id);
    }
  }

  async function transfer(q, batch, job) {
    checkSession(batch);
    const id = await fingerprint(q.account, job);
    checkSession(batch);
    if (q.paused) return;
    // Serialize only identical media across tabs. A failed first transfer
    // leaves no entry, so the next requester still gets a chance to save it.
    const controller = new AbortController();
    batch.stopLookup = () => controller.abort();
    let entered = false;
    const timer = setTimeout(() => {
      batch.waitingForTab = true;
      render(q);
    }, 500);
    const run = () => {
      entered = true;
      clearTimeout(timer);
      batch.stopLookup = null;
      if (batch.waitingForTab) {
        batch.waitingForTab = false;
        render(q);
      }
      return submit(q, batch, job, id);
    };
    try {
      await navigator.locks.request('wk-media:' + id, {signal: controller.signal}, run);
    } catch (error) {
      if (entered) throw error;
      // Locks may be disabled. submit checks cancellation before doing any work.
      await run();
    }
  }

  async function submit(q, batch, job, id) {
    checkSession(batch);
    if (q.paused) return;
    const duplicate = !job.redownload && q.seen.has(id);
    const known = !duplicate && !job.redownload && await savedBefore(q, id);
    checkSession(batch);
    if (q.paused) return;
    const { messages, downloader } = batch.scope;
    const source = job.message;
    const latest = await messages.getMessageByPeer(source.peerId, memberId(source));
    checkSession(batch);
    if (!sameAlbum(latest, source) || !equal(memberId(latest), memberId(source))
        || !canOffer(batch.scope, latest)) {
      job.status = 'skipped';
      return;
    }
    // A complete rich body may be held in a separate cache from the short row.
    let row = latest;
    if (latest.rich_message?.pFlags?.part && !batch.scope.loadedOnly) {
      const body = await messages.getRichMessage(latest.peerId, memberId(latest));
      if (!body || body.pFlags?.part) throw new Error('partial');
      row = { ...latest, rich_message: body };
    }
    const file = attachments(row).find(f => f.identity === job.identity);
    if (!file || (file.media && !equal(file.media.id, job.mediaId))) {
      job.status = 'skipped';
      return;
    }
    const { media } = file;
    if (media?._ !== job.kind || (job.kind === 'photo' && !array(media.sizes).some(size =>
      size && !['photoStrippedSize', 'photoPathSize', 'photoSizeEmpty'].includes(size._)))) {
      throw new Error('media unavailable');
    }
    checkSession(batch);
    if (q.paused) return;
    if (duplicate || known) {
      q.seen.add(id);
      job.status = duplicate ? 'duplicate' : 'known';
      return;
    }
    const pending = downloader.downloadToDisc({ media });
    if (typeof pending?.then !== 'function') throw new Error('download rejected');
    await pending;
    job.status = 'sent';
    q.seen.add(id);
    await remember(q, id);
  }

  function node(tag, name, text) {
    const el = document.createElement(tag);
    el.className = name;
    if (text) el.textContent = text;
    return el;
  }

  function busy(q = queue) {
    return !!(q && (q.current || q.waiting.length));
  }

  function newQueue(scope) {
    const q = {
      account: scope.account, downloader: scope.downloader, current: null,
      waiting: [], failures: [], sent: 0, skipped: 0, sequence: 0,
      seen: new Set(), previous: [], duplicates: 0, historyWarning: false,
      running: false, paused: false, stopped: false, folded: false,
      partial: '', notice: '', error: '', lastError: ''
    };
    q.view = openPanel(q);
    return q;
  }

  function dispose(q) {
    clearTimeout(q.timer);
    clearInterval(q.sessionWatch);
    q.view.box.remove();
    if (queue === q) queue = null;
  }

  function stopQueue(q, changed = false) {
    q.paused = false;
    q.stopped = true;
    q.waiting.length = 0;
    q.notice = '';
    if (changed) {
      q.failures.length = 0;
      q.previous.length = 0;
      q.error = '账号已切换，原队列已停止';
    }
    if (q.current) {
      q.current.stopping = true;
      q.current.stopLookup?.();
    }
    render(q);
    void drain(q);
  }

  function enqueue(tasks, retry = false) {
    if (!tasks.length) return;
    const { scope } = tasks[0];
    if (!sessionMatches(scope)) return;
    if (queue && !sessionMatches(queue)) {
      stopQueue(queue, true);
      if (busy()) return; // Wait for the in-flight transfer to settle.
    }
    if (queue && !busy() && !retry && (!queue.failures.length || queue.error)) dispose(queue);
    const q = queue ??= newQueue(scope);
    clearTimeout(q.timer);
    q.stopped = false;
    q.lastError = '';
    let duplicates = 0;
    for (const task of tasks) {
      const overlapping = [q.current, ...q.waiting].filter(b =>
        b && !b.stopping && b.key === task.key);
      // An album awaiting its initial lookup already covers all its members.
      if (overlapping.some(b => b.expand)) {
        duplicates += task.jobs.length || 1;
        continue;
      }
      for (const other of overlapping) {
        for (const job of other.jobs) task.excluded.add(job.identity);
        for (const id of other.excluded) task.excluded.add(id);
      }
      const before = task.jobs.length;
      task.jobs = task.jobs.filter(job => !task.excluded.has(job.identity));
      duplicates += before - task.jobs.length;
      if (!task.jobs.length && (before || !task.expand)) continue;
      // Manually re-adding a failed item replaces its old retry entry.
      if (q.failures.length) {
        const added = new Set(task.jobs.map(j => j.identity));
        for (const failed of q.failures) {
          if (failed.key === task.key) failed.jobs = failed.jobs.filter(job => !added.has(job.identity));
        }
        q.failures = q.failures.filter(failed => failed.jobs.length);
      }
      task.num = ++q.sequence;
      q.waiting.push(task);
    }
    q.notice = duplicates ? '已忽略 ' + duplicates + ' 个重复项' : '';
    if (!q.sessionWatch) q.sessionWatch = setInterval(() => {
      if (queue === q && !q.error && !sessionMatches(q)) stopQueue(q, true);
    }, 750);
    render(q);
    void drain(q);
  }

  function finishBatch(q, batch) {
    const failed = [];
    const previous = [];
    for (const job of batch.jobs) {
      if (job.status === 'sent') q.sent++;
      if (job.status === 'failed') failed.push(job);
      if (job.status === 'skipped') q.skipped++;
      if (job.status === 'known') previous.push(job);
      if (job.status === 'duplicate') q.duplicates++;
    }
    q.skipped += batch.skipped;
    if (batch.partial) q.partial = batch.scope.anchor.rich_message
      ? '图文未加载完整，仅处理已加载项' : '未能确认完整相册，仅处理已加载项';
    if (!q.error) {
      const subset = jobs => ({ ...batch, row: null, jobs, expand: false, skipped: 0, stopping: false });
      if (failed.length) q.failures.push(subset(failed));
      if (previous.length) q.previous.push(subset(previous));
    }
    q.current = null;
  }

  // There is one consumer per tab. Appending work never replaces the active
  // transfer. Pausing keeps the cursor, including during an async lookup.
  async function drain(q) {
    if (q.running) return;
    q.running = true;
    try {
      while (busy(q) && !q.paused) {
        const batch = q.current ??= q.waiting.shift();
        try {
          checkSession(batch);
          if (batch.expand) {
            render(q);
            await plan(batch);
          }
          for (const job of batch.jobs) {
            if (job.status !== 'queued') continue;
            checkSession(batch);
            if (q.paused) return;
            render(q);
            try {
              await transfer(q, batch, job);
            } catch (error) {
              if (error instanceof Cancelled || error instanceof AccountChanged) throw error;
              job.status = 'failed';
            }
            if (job.status === 'queued' && q.paused) return;
            checkSession(batch);
          }
        } catch (error) {
          if (error instanceof AccountChanged) {
            stopQueue(q, true);
          } else if (!(error instanceof Cancelled)) {
            q.lastError = error instanceof Unavailable ? error.message : '读取消息失败，请重新打开消息后再试';
            q.skipped += batch.jobs.length || 1;
          }
        }
        finishBatch(q, batch);
      }
    } finally {
      q.running = false;
      if (!busy(q)) {
        q.paused = false;
        clearInterval(q.sessionWatch);
        q.sessionWatch = null;
        if (!q.failures.length && !q.partial && !q.error && !q.lastError && !q.stopped && !q.historyWarning) {
          q.timer = setTimeout(() => { if (queue === q && !busy(q)) dispose(q); }, q.previous.length ? 20000 : 8500);
        }
      }
      render(q);
    }
  }

  function requeue(q, redownload = false) {
    const list = redownload ? q.previous : q.failures;
    if (busy(q) || !list.length) return;
    if (!sessionMatches(q)) return stopQueue(q, true);
    const batches = list.splice(0);
    for (const batch of batches) {
      for (const job of batch.jobs) {
        job.status = 'queued';
        if (redownload) job.redownload = true;
      }
    }
    enqueue(batches, true);
  }

  function button(name, label, action) {
    const el = node('button', name, label);
    el.type = 'button';
    el.onclick = event => {
      if (!event.isTrusted || el.disabled) return;
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    return el;
  }

  function openPanel(q) {
    const box = node('section', 'wk-media-panel');
    box.setAttribute('aria-label', '下载队列');
    const header = node('div', 'wk-media-head');
    const title = node('span', 'wk-media-title');
    title.setAttribute('role', 'status');
    const fold = button('wk-media-fold', '', () => {
      q.folded = !q.folded;
      render(q);
    });
    const control = button('wk-media-control', '停止排队', () => {
      if (!busy(q)) dispose(q);
      else stopQueue(q);
    });
    const progress = node('progress', 'wk-media-progress');
    progress.setAttribute('aria-label', '已处理的附件数');
    const detail = node('div', 'wk-media-detail');
    const list = node('div', 'wk-media-list');
    const actions = node('div', 'wk-media-actions');
    const pause = button('wk-media-pause', '暂停队列', () => {
      if (!sessionMatches(q)) return stopQueue(q, true);
      q.paused = !q.paused;
      render(q);
      if (!q.paused) void drain(q);
    });
    const clear = button('wk-media-clear', '清空等待', () => {
      q.waiting.length = 0;
      q.notice = '已清空等待任务';
      if (!q.current) q.paused = false;
      render(q);
      void drain(q);
    });
    const retry = button('wk-media-retry', '重试失败项', () => requeue(q));
    const again = button('wk-media-again', '重新下载已跳过项', () => requeue(q, true));
    header.append(title, fold, control);
    actions.append(pause, clear, retry, again);
    box.append(header, progress, list, detail, actions);
    document.body.append(box);
    return { box, title, fold, control, progress, detail, list, actions, pause, clear, retry, again };
  }

  function render(q) {
    const { box, title, progress, detail, list, fold, control, pause, clear, retry, again, actions } = q.view;
    const running = busy(q);
    const current = q.current;
    const failed = q.failures.reduce((n, batch) => n + batch.jobs.length, 0);
    const previous = q.previous.reduce((n, batch) => n + batch.jobs.length, 0);
    const completed = q.sent + failed + q.skipped + previous + q.duplicates;
    const done = current?.jobs.filter(j => j.status !== 'queued').length || 0;
    const total = completed + (current?.jobs.length || 0)
      + q.waiting.reduce((n, b) => n + b.jobs.length, 0);
    const pending = q.waiting.length;
    const status = q.stopped ? '正在停止' : q.paused ? '队列已暂停'
      : current?.expand ? '正在检查消息' : '下载队列';
    title.textContent = running
      ? status + '  ' + (completed + done) + ' / ' + (total || '…')
        + (pending && q.folded ? ' · 等待 ' + pending : '')
      : q.error || (!q.sent && q.lastError) || (q.stopped ? '已停止排队'
        : previous && !q.sent && !failed && !q.skipped ? '没有新文件'
        : '已交给浏览器 ' + q.sent + ' 项');
    box.classList.toggle('wk-folded', q.folded);
    fold.textContent = q.folded ? '展开' : '收起';
    fold.setAttribute('aria-expanded', String(!q.folded));
    control.textContent = running ? '停止排队' : '关闭';
    control.disabled = running && q.stopped;
    control.hidden = running && q.folded;
    progress.max = Math.max(total, 1);
    progress.value = completed + done;
    progress.classList.toggle('wk-running', running);
    progress.hidden = !total;
    pause.textContent = q.paused ? '继续下载' : '暂停队列';
    pause.hidden = !running || q.stopped;
    clear.hidden = !pending;
    retry.hidden = running || !failed || !!q.error;
    again.hidden = running || !previous || !!q.error;
    again.textContent = '重新下载已跳过的 ' + previous + ' 项';
    actions.hidden = pause.hidden && clear.hidden && retry.hidden && again.hidden;
    const notices = [];
    if (q.notice) notices.push(q.notice);
    if (q.lastError && (running || q.sent)) notices.push(q.lastError);
    if (failed) notices.push(failed + ' 项失败');
    const known = previous + (current?.jobs.filter(j => j.status === 'known').length || 0);
    if (known) notices.push('已跳过 ' + known + ' 项（已有下载记录）');
    if (q.duplicates) notices.push('本次重复 ' + q.duplicates + ' 项');
    if (q.skipped) notices.push(q.skipped + ' 项跳过');
    if (q.historyWarning) notices.push('本地记录读写异常，刷新后可能重复下载');
    if (q.partial) notices.push(q.partial);
    if (running) {
      if (current?.waitingForTab && !q.paused && !q.stopped) notices.push('其他标签页正在下载同一文件，完成后会自动检查记录');
      else if (q.paused || q.stopped) notices.push('已发起的传输会继续');
      else if (pending) notices.push(pending + ' 条等待中');
    } else if (q.sent) {
      notices.push(q.sent > 1 ? '请核对浏览器下载记录。如只保存了一个文件，请允许本站下载多个文件'
        : '请在浏览器下载记录中核对保存结果');
    } else if (!previous) notices.push('未提交新文件');
    detail.textContent = notices.join('，') + (notices.length ? '。' : '');
    detail.hidden = !notices.length;
    // Reuse waiting rows so progress updates don't move focus or the scroll position.
    const rows = [];
    for (const batch of current ? [current, ...q.waiting] : q.waiting) {
      if (!batch.row) {
        const el = node('div', 'wk-media-row');
        const name = node('span', 'wk-media-name', (batch.single ? '单项' : groupId(batch.scope.anchor)
          ? '相册' : '消息') + ' #' + batch.num);
        const state = node('span', 'wk-media-state');
        const remove = button('wk-media-remove', '移除', () => {
          const at = q.waiting.indexOf(batch);
          if (at < 0) return;
          q.waiting.splice(at, 1);
          q.notice = '已移除第 ' + batch.num + ' 条任务';
          if (!busy(q)) q.paused = false;
          render(q);
          void drain(q);
        });
        remove.setAttribute('aria-label', '移除第 ' + batch.num + ' 条等待任务');
        el.append(name, state, remove);
        batch.row = { el, state, remove };
      }
      const { el, state, remove } = batch.row;
      const isCurrent = current === batch;
      el.classList.toggle('wk-current', isCurrent);
      remove.hidden = isCurrent;
      const size = batch.jobs.length || '…';
      state.textContent = isCurrent
        ? (q.paused ? '暂停' : batch.expand ? '检查中' : batch.waitingForTab ? '等待其他标签页' : '下载中')
          + '  ' + done + ' / ' + size
        : size + ' 项 · 等待';
      rows.push(el);
    }
    const keep = new Set(rows);
    for (const child of [...list.children]) if (!keep.has(child)) child.remove();
    for (const el of rows) if (el.parentNode !== list) list.append(el);
    list.hidden = !rows.length;
  }

  function menuIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', icon);
    svg.append(path);
    const wrap = node('span', 'btn-menu-item-icon');
    wrap.append(svg);
    return wrap;
  }

  function currentFile(ctx, files) {
    const mid = ctx.target.closest('.grouped-item[data-mid]')?.dataset.mid;
    if (mid) return files.find(file => equal(memberId(file.message), mid));
    const media = ctx.richMedia;
    if (media) return files.find(file => file.kind === media._ && equal(file.media?.id, media.id));
  }

  function singleLabel({ kind, media }) {
    const video = kind === 'document' && (['video', 'round'].includes(media?.type)
      || media?.mime_type?.startsWith('video/') || /\.(?:mp4|m4v|mov|mkv|webm|avi|mpg|mpeg|wmv|flv|3gp)$/i.test(media?.file_name)
      || array(media?.attributes).some(a => a?._ === 'documentAttributeVideo'));
    return video ? '下载此视频' : '下载此图片';
  }

  function actionItem(name, text, count, accept) {
    const item = node('div', 'wk-media-action ' + name);
    item.tabIndex = 0;
    item.setAttribute('role', 'menuitem');
    const label = node('span', 'btn-menu-item-text', text);
    if (count != null) label.append(node('span', 'wk-media-count', String(count)));
    item.append(menuIcon(), label);
    const activate = event => {
      if (!event.isTrusted) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!item.isConnected || item.hasAttribute('aria-disabled')) return;
      item.setAttribute('aria-disabled', 'true');
      accept();
    };
    item.addEventListener('click', activate);
    item.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') activate(event);
    });
    return item;
  }

  function menuAction(scope, single, count, accept) {
    const text = busy() ? (single ? '加入下载队列 · 此项' : '加入下载队列 · 整组')
      : single ? singleLabel(single) : '下载全部图片和视频';
    return actionItem(single ? 'wk-media-one' : 'wk-media-save', text, count, () => {
      if (!scope.chat.selection?.isSelecting && !scope.chat.selection?.isScheduled
          && sessionMatches(scope) && accept()) enqueue([taskFor(scope, single)]);
    });
  }

  function closeMenu(ctx, menu) {
    if (!menu.classList.contains('active') || ctx.element !== menu) return false;
    const overlay = menu.previousElementSibling;
    if (overlay?.classList.contains('btn-menu-overlay')) overlay.click();
    if (menu.isConnected && menu.classList.contains('active')) {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    }
    return true;
  }

  function attachActions(ctx, menu, items) {
    const native = array(ctx.buttons).find(b =>
      ['MediaViewer.Context.Download', 'Message.Context.Selection.Download'].includes(b.text)
      && b.element?.parentNode === menu);
    const after = native?.element || menu.querySelector(':scope > .btn-menu-item');
    for (const item of items) item.classList.add('btn-menu-item', 'rp-overflow');
    if (after) after.after(...items);
    else menu.append(...items);
  }

  function insertAction(scope, ctx, menu) {
    if (menu.querySelector('.wk-media-action')) return;
    const files = menuFiles(scope);
    const pending = scope.anchor.rich_message?.pFlags?.part
      || (groupId(scope.anchor) && scope.rows.length < 2);
    if (!files.length && (!pending || scope.loadedOnly)) return;
    const native = array(ctx.buttons).some(b =>
      b.text === 'MediaViewer.Context.Download' && b.element?.parentNode === menu);
    const accept = () => ctx.chat === scope.chat && sameAlbum(ctx.message, scope.anchor)
      && equal(memberId(ctx.message), memberId(scope.anchor)) && closeMenu(ctx, menu);
    const items = [];
    const onlyOne = !groupId(scope.anchor) && !pending && files.length === 1;
    if (!native || busy()) {
      const single = onlyOne ? files[0] : currentFile(ctx, files);
      if (single) items.push(menuAction(scope, single, null, accept));
    }
    if (!onlyOne || !items.length) {
      items.push(menuAction(scope, null, pending ? '…' : files.length, accept));
    }
    attachActions(ctx, menu, items);
  }

  function pickerNotice(text) {
    document.querySelector('.wk-media-toast')?.remove();
    const toast = node('div', 'wk-media-toast', text);
    toast.setAttribute('role', 'status');
    document.body.append(toast);
    setTimeout(() => toast.remove(), 3500);
  }

  function selectionKeys(selection) {
    if (!selection?.isSelecting || selection.isScheduled || selection.isReportSelection
        || !(selection.selectedMids instanceof Map)) return [];
    const result = [];
    for (const [peer, mids] of selection.selectedMids) {
      for (const mid of mids) result.push(key(peer) + '/' + key(mid));
    }
    return result;
  }

  // A selection is an exact set of message IDs. Never grow a partial selection
  // into an entire album or look up neighboring messages.
  function selectionTasks(chat, rows, keys) {
    const wanted = new Set(keys);
    const groups = new Map();
    for (const row of array(rows)) {
      if (isUnavailable(row) || !wanted.has(key(row.peerId) + '/' + key(memberId(row)))) continue;
      const id = scopeKey(row);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(row);
    }
    const tasks = [];
    for (const members of groups.values()) {
      const scope = makeScope(chat, members[0], members, true, true);
      if (scope && menuFiles(scope).length) tasks.push(taskFor(scope));
    }
    return tasks;
  }

  function sameSelection(chat, keys) {
    const now = selectionKeys(chat.selection);
    return now.length === keys.length && now.every((k, i) => k === keys[i]);
  }

  function insertSelection(chat, ctx, menu) {
    if (ctx.isSponsored || ctx.avatarPeerId || menu.querySelector('.wk-media-action')) return;
    const keys = selectionKeys(chat.selection);
    if (!keys.length) return;
    const tasks = selectionTasks(chat, ctx.selectedMessages, keys);
    if (!tasks.length) return;
    const count = tasks.reduce((n, task) => n + task.jobs.length, 0);
    const item = actionItem('wk-media-selected', busy() ? '选中项加入队列' : '下载选中图片和视频', count, () => {
      if (ctx.chat !== chat || !closeMenu(ctx, menu)) return;
      if (!sameSelection(chat, keys)) return pickerNotice('选择已变化，请重新确认');
      enqueue(tasks);
    });
    attachActions(ctx, menu, [item]);
  }

  // Also expose the action in Web K's bottom selection bar. The counter
  // itself cancels selection, so the new button must be its sibling.
  function syncSelectionBar() {
    const chat = window.appImManager?.chat;
    const selection = chat?.selection;
    const bar = selection?.selectionContainer;
    if (!bar?.isConnected || !selection.isSelecting || selection.isScheduled
        || selection.isReportSelection || typeof selection.getSelectedMessages !== 'function'
        || bar.querySelector('.wk-media-pick')) return;
    const counter = selection.selectionCountEl?.closest('button, .chat-input-plate-button');
    if (!counter || !bar.contains(counter)) return;
    const pick = button('wk-media-pick', '加入下载队列', async () => {
      const keys = selectionKeys(selection);
      const session = {account: window.rootScope?.myId, downloader: window.appDownloadManager};
      if (!keys.length || chat !== window.appImManager?.chat) return;
      pick.disabled = true;
      try {
        const rows = await selection.getSelectedMessages();
        if (!sessionMatches(session) || chat !== window.appImManager?.chat
            || !sameSelection(chat, keys)) return pickerNotice('选择已变化，请重新确认');
        const tasks = selectionTasks(chat, rows, keys);
        if (tasks.length) enqueue(tasks);
        else pickerNotice('选中的消息没有可下载的图片或视频');
      } catch {
        pickerNotice('无法读取所选消息，请重新选择');
      } finally {
        pick.disabled = false;
      }
    });
    pick.title = '仅下载选中的图片和视频';
    counter.after(pick);
  }

  // The full-screen viewer is separate from the chat menu. Use its current
  // slide and thumbnail strip, not the last message clicked in the chat.
  function viewerMenu(event, viewer) {
    const { target, wholeDiv, content, albumThumbCache } = viewer;
    const anchor = target?.message;
    const mover = content?.mover;
    if (!mover?.contains(event.target) || !wholeDiv?.contains(mover)
        || event.target.closest('.ckin__controls, button, input, a')
        || viewer.live || viewer.searchContext?.isScheduled || !isMessage(anchor)
        || !equal(target.mid, memberId(anchor)) || !equal(target.peerId, anchor.peerId)) return;
    const thumbs = albumThumbCache instanceof Map ? [...albumThumbCache.values()] : [];
    const scope = makeScope(window.appImManager?.chat, anchor, thumbs.map(t => t.message), true);
    if (!scope || !canOffer(scope, anchor)) return;
    const files = menuFiles(scope);
    const here = files.filter(f => equal(memberId(f.message), target.mid));
    const shown = thumbs.find(t => t.message === anchor)?.media;
    const single = here.length === 1 ? here[0]
      : here.find(f => f.kind === shown?._ && equal(f.media?.id, shown?.id));
    if (!single || (!busy() && files.length < 2 && !wholeDiv.classList.contains('no-forwards')
        && !anchor.pFlags?.noforwards && !scope.chat.noForwards)) return;

    const menu = node('div', 'wk-viewer-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '下载图片和视频');
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    const current = () => window.appMediaViewer === viewer && viewer.target === target
      && viewer.content?.mover === mover && mover.isConnected;
    const observer = new MutationObserver(() => { if (!current()) close(); });
    function close() {
      observer.disconnect();
      listeners.abort();
      menu.remove();
      if (releaseWatch === close) releaseWatch = null;
    }
    const accept = () => {
      const valid = current();
      close();
      return valid;
    };
    menu.append(menuAction(scope, single, null, accept));
    if (files.length > 1) menu.append(menuAction(scope, null, files.length, accept));
    wholeDiv.append(menu);
    menu.style.left = Math.max(6, Math.min(event.clientX, innerWidth - menu.offsetWidth - 6)) + 'px';
    menu.style.top = Math.max(6, Math.min(event.clientY, innerHeight - menu.offsetHeight - 6)) + 'px';
    event.preventDefault();
    event.stopImmediatePropagation();
    releaseWatch = close;
    observer.observe(wholeDiv, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    observer.observe(wholeDiv.parentNode, { childList: true });
    window.addEventListener('pointerdown', e => { if (!menu.contains(e.target)) close(); }, options);
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      } else if (!['Tab', 'Enter', ' '].includes(e.key)) close();
    }, options);
    for (const type of ['blur', 'resize', 'wheel']) {
      window.addEventListener(type, close, { signal: listeners.signal });
    }
    menu.firstElementChild.focus({ preventScroll: true });
  }

  // Observe only while the menu from a real right-click is being assembled.
  // Web K appends it before measuring it, so its own positioning can include our row.
  function watchMenu(event) {
    releaseWatch?.();
    if (!event.isTrusted || !(event.target instanceof Element)
        || !location.pathname.startsWith('/k/')) return;
    if (window.appMediaViewer?.wholeDiv?.contains(event.target)) {
      try { viewerMenu(event, window.appMediaViewer); } catch { /* Keep Web K's own controls. */ }
      return;
    }
    const bubble = event.target.closest('.bubble[data-mid]');
    if (!bubble) return;
    const target = event.target;
    const old = new Set(document.querySelectorAll('#bubble-contextmenu'));
    const observer = new MutationObserver(() => {
      try {
        const im = window.appImManager;
        const chats = [im?.chat, ...array(im?.chats)];
        for (const chat of chats) {
          const ctx = chat?.contextMenu;
          const menu = ctx?.element;
          if (!menu?.isConnected || menu.id !== 'bubble-contextmenu' || old.has(menu)
              || ctx.target !== target || (ctx.bubble && ctx.bubble !== bubble)) continue;
          stop();
          if (chat.selection?.isSelecting) {
            insertSelection(chat, ctx, menu);
            return;
          }
          const scope = capture(chat, ctx);
          if (scope) insertAction(scope, ctx, menu);
          return;
        }
      } catch {
        // Unknown Web K version: leave its own menu untouched.
        stop();
      }
    });
    const timer = setTimeout(stop, 6000);
    function stop() {
      clearTimeout(timer);
      observer.disconnect();
      releaseWatch = null;
    }
    releaseWatch = stop;
    observer.observe(document.body, { subtree: true, childList: true });
  }

  window.addEventListener('contextmenu', watchMenu, true);
  const barObserver = new MutationObserver(syncSelectionBar);
  barObserver.observe(document.body, { childList: true, subtree: true });
  syncSelectionBar();
})();
