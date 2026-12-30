// Synthetic Web K messages. No client session, Telegram servers or account data.
(() => {
  const by = selector => document.querySelector(selector);
  const album = '9007199254740993'; // Synthetic group ID beyond Number.MAX_SAFE_INTEGER.
  function photo(id) {
    return { _: 'photo', id, sizes: [{ type: 's' }, { type: 'y' }] };
  }
  function doc(id, type = 'video', mime_type = 'video/mp4', file_name = 'film.mp4') {
    return { _: 'document', id, type, mime_type, file_name, attributes: [] };
  }
  function message(mid, file, peerId = 101, grouped_id = album) {
    const media = !file ? undefined : file._ === 'photo'
      ? { _: 'messageMediaPhoto', photo: file }
      : { _: 'messageMediaDocument', document: file };
    return { _: 'message', mid, id: mid, peerId, grouped_id, media, pFlags: {} };
  }
  const rows = [message(11, photo('71')), message(12, doc('72')), message(13, photo('73'))];
  const f = window.fixture = {
    rows, doc, message, photo, group: [...rows].reverse(), history: [...rows], full: null,
    saved: [], calls: [], failOnce: [], loading: false, emitDownloads: false,
    inFlight: 0, peak: 0
  };
  const messages = {
    async canForward(m) { return !chat.noForwards && !m.pFlags.noforwards; },
    async getMessageByPeer(peer, mid) { return f.rows.find(m => m.peerId === peer && m.mid === mid); },
    async getMessagesByGroupedId() { return f.group; },
    async getRichMessage() { f.calls.push('rich'); return f.full; },
    async requestHistory(opts) {
      f.calls.push(['history', opts.peerId, opts.offsetId, opts.limit, opts.addOffset]);
      if (f.waitForHistory) return new Promise(() => {});
      if (f.offline) throw Error('offline');
      if (f.refresh) f.group = f.refresh;
      return { messages: f.history };
    }
  };
  class ContextMenu {
    constructor(chat) {
      this.chat = chat;
      this.managers = {appMessagesManager: messages};
    }
    get contentNoForwards() { return !!this.noForwards || !!this.chat.noForwards; }
    static canDownload(m, target, noForwards) {
      return !!m.media && !noForwards && !m.pFlags.noforwards && !m.denied;
    }
    async onContextMenu(e) {
      e.preventDefault();
      this.target = e.target;
      this.bubble = e.target.closest('.bubble');
      const target = e.target.closest('.grouped-item');
      const mid = +(target || this.bubble).dataset.mid;
      this.message = f.rows.find(m => m.mid === mid && m.peerId === +this.bubble.dataset.peerId);
      if (!this.message) return;
      this.groupedMessages = this.message.grouped_id ? await messages.getMessagesByGroupedId() : undefined;
      this.noForwards = !(await messages.canForward(this.message));
      this.richMedia = f.richMedia;
      this.bubble.classList.toggle('no-forwards', this.contentNoForwards);
      this.selectedMessages = this.chat.selection.isSelecting ? await this.chat.selection.getSelectedMessages() : undefined;
      await new Promise(r => setTimeout(r, 15));
      const menu = this.element = document.createElement('div');
      menu.id = 'bubble-contextmenu';
      menu.className = 'btn-menu contextmenu';
      menu.setAttribute('role','menu');
      const buttons = [['Reply', '↩', '回复']];
      if (this.selectedMessages?.length) {
        if (!this.contentNoForwards) buttons.push(['Message.Context.Selection.Download', '↓', '下载所选']);
      } else if (!this.contentNoForwards) {
        buttons.push(['MediaViewer.Context.Download','↓','下载'], ['Forward', '↗', '转发']);
      }
      this.buttons = buttons.map(([text, icon, label]) => {
        const element = document.createElement('div');
        element.className = 'btn-menu-item';
        element.innerHTML = '<span class="btn-menu-item-icon"></span><span class="btn-menu-item-text"></span>';
        element.firstChild.textContent = icon;
        element.lastChild.textContent = label;
        element.onclick = () => { f.calls.push(text); close(); };
        menu.append(element);
        return {text, element};
      });
      document.body.append(menu);
      await Promise.resolve();
      const overlay = document.createElement('div');
      overlay.className = 'btn-menu-overlay';
      menu.before(overlay);
      const close = () => {
        this.target = null;
        this.bubble = null;
        menu.classList.remove('active');
        menu.remove();
        overlay.remove();
      };
      overlay.onclick = close;
      menu.classList.add('active');
    }
  }
  const selection = {
    selectedMids: new Map(),
    async getSelectedMessages() {
      const list = [];
      for (const [peer, mids] of this.selectedMids) {
        for (const mid of mids) list.push(f.rows.find(m => m.peerId === peer && m.mid === mid));
      }
      if (f.holdSelection) await new Promise(resolve => {f.selectionReady = resolve;});
      return [...list, ...(f.extraSelection || [])];
    }
  };
  const chat = { selection, noForwards: false, container: document.body };
  f.more = () => {
    const more = [message(21, doc('81'),101,'92000000000000001'),
      message(22, photo('82'),101,'92000000000000001'),
      message(31, doc('91')), message(32), message(33,photo('93'))];
    more.slice(2).forEach(m => {delete m.grouped_id;});
    more[4].media.ttl_seconds = 30;
    f.rows.push(...more);
    f.group.push(...more);
    f.history.push(...more);
    by('.bubble').insertAdjacentHTML('afterend',
      '<div class="bubble second" data-peer-id="101" data-mid="22">' +
      '<button class="grouped-item" data-mid="21" id="b-one">视频 04</button>' +
      '<button class="grouped-item" data-mid="22" id="b-two">图片 05</button></div>' +
      '<div class="bubble third" data-peer-id="101" data-mid="31"><button id="c-one">视频 06</button></div>');
  };
  f.select = (...mids) => {
    selection.selectedMids = new Map([[101,new Set(mids)]]);
    selection.isSelecting = !!mids.length;
    selection.selectionContainer?.remove();
    if (!mids.length) return;
    const bar = selection.selectionContainer = document.createElement('div');
    bar.className = 'selection-container';
    const counter = document.createElement('button');
    counter.className = 'chat-input-plate-button';
    counter.onclick = () => f.select();
    const count = selection.selectionCountEl = document.createElement('span');
    count.textContent = '已选 ' + mids.length;
    count.className = 'selection-container-count';
    counter.append(count);
    const center = document.createElement('div');
    center.className = 'chat-input-plate-center';
    center.append(counter);
    bar.append(center);
    document.body.append(bar);
  };
  chat.contextMenu = new ContextMenu(chat);
  const myId = Number(new URLSearchParams(location.search).get('fixtureAccount')) || 2001;
  window.rootScope = { myId, managers: chat.contextMenu.managers };
  window.appImManager = {chat, chats: [chat]};
  f.openViewer = (index = 1, protectedMode = true) => {
    const wholeDiv = document.createElement('div');
    wholeDiv.className = 'media-viewer-whole active' + (protectedMode ? ' no-forwards' : '');
    const mover = document.createElement('div');
    mover.className = 'media-viewer-mover center';
    wholeDiv.append(mover);
    document.body.append(wholeDiv);
    const viewer = window.appMediaViewer = {
      wholeDiv, content: {mover},
      albumThumbCache: new Map(f.rows.map(message =>
        [message.mid, {message, media: message.media?.photo || message.media?.document}]))
    };
    f.slide = n => {
      const message = f.rows[n];
      viewer.target = {mid:message.mid, peerId:message.peerId, message};
      mover.textContent = message.media?.photo ? '图片 ' + (n + 1) : '视频 ' + (n + 1);
    };
    f.slide(index);
  };
  window.appDownloadManager = {
    async downloadToDisc({media}) {
      f.calls.push(['transfer', media.id]);
      f.peak = Math.max(f.peak, ++f.inFlight);
      if (f.loading) await new Promise(resolve => { f.next = resolve; });
      f.inFlight--;
      if (f.failOnce.includes(media.id)) {
        f.failOnce = f.failOnce.filter(id => id !== media.id);
        throw new Error('failed');
      }
      f.saved.push(media.id);
      if (f.emitDownloads) {
        const a = document.createElement('a');
        a.download = media.id + (media._ === 'photo' ? '.jpg' : '.mp4');
        a.href = URL.createObjectURL(new Blob(['original:' + media.id]));
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      }
    }
  };
  document.addEventListener('contextmenu', e => {
    if (e.target.closest('.bubble')) chat.contextMenu.onContextMenu(e);
  });
})();
