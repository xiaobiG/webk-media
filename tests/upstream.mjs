// Optional public-assets smoke check. No cookies, sessions or execution of remote JS.
import {strict as assert} from 'node:assert';
const base = new URL('https://web.telegram.org/k/');
async function read(name) {
  const url = new URL(name, base);
  assert.equal(url.origin, base.origin);
  assert.ok(url.pathname.startsWith('/k/'));
  const response = await fetch(url, {
    credentials:'omit', redirect:'error', signal:AbortSignal.timeout(35000)
  });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + name);
  return response.text();
}
const home = await read('./');
const entry = home.match(/<script[^>]*\bsrc=["'](?:\.\/|\/k\/)?(index-[\w-]+\.js)["']/i)?.[1];
assert.ok(entry, 'Web K entry point has changed');
const index = await read(entry);
const modules = [...new Set(index.match(/\bapp\d+-[\w-]+\.js/g))];
assert.ok(modules.length && modules.length < 32, 'Check current Web K module names');
const js = [index, ...await Promise.all(modules.map(read))].join('\n');
console.log('Public entry:', entry, '+', modules.length, 'app chunks');
const checks = {
  globals: ['.appImManager=', '.appDownloadManager=', '.rootScope=', 'get chat(){return this.chats'],
  menu: ['bubble-contextmenu', '.contextMenu=new ', 'get contentNoForwards()', 'static canDownload(', 'MediaViewer.Context.Download'],
  selection: ['.selectedMids', '.getSelectedMessages()', '.selectionContainer', '.selectionCountEl', 'Message.Context.Selection.Download', 'selection-container-count'],
  viewer: ['.appMediaViewer=this', 'this.albumThumbCache', 'this.target.message=', 'this.content.mover', 'media-viewer-whole'],
  messages: ['getMessagesByGroupedId','getMessageByPeer','requestHistory','getRichMessage']
    .map(n => '.appMessagesManager.' + n + '('),
  transfers: ['downloadToDisc(', 'media:', 'sizes.slice().pop()']
};
for (const [name, tokens] of Object.entries(checks)) {
  const missing = tokens.filter(t => !js.includes(t));
  assert.deepEqual(missing, [], 'Review changed Web K symbols in ' + name + ': ' + missing.join(', '));
  console.log('PASS', name);
}
console.log('Static interface check only. No account signed in.');
