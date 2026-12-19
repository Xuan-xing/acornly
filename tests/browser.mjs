// Run against a dedicated Chrome profile with remote debugging, never a daily browser profile.
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:4175/task-bunny/').href;
const downloads = resolve(process.argv[3] ?? '.local-qa/downloads');
const debug = 'http://127.0.0.1:9225';
const upgradeRoot = process.argv[4];
const cleanRestoreUrl = process.env.TASK_BUNNY_CLEAN_URL;
const secure = ['localhost', '127.0.0.1'].includes(new URL(base).hostname) || base.startsWith('https:');
async function tab() {
  const target = await (await fetch(debug + '/json/new?about:blank', { method: 'PUT' })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = fail; });
  const pending = new Map();
  const errors = [];
  let next = 0;
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    const call = pending.get(message.id);
    if (!call) return;
    pending.delete(message.id);
    if (message.error) call.fail(Error(message.error.message));
    else call.ok(message.result);
  };
  function send(method, params = {}) {
    return new Promise((ok, fail) => { const id = ++next; pending.set(id, { ok, fail }); socket.send(JSON.stringify({ id, method, params })); });
  }
  async function js(expression) {
    const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  }
  async function wait(expression) {
    for (let attempt = 0; attempt < 140; attempt++) {
      if (await js(expression).catch(() => false)) return;
      await new Promise(ok => setTimeout(ok, 50));
    }
    const pageState = await js('JSON.stringify({url:location.href,text:document.body?.innerText.slice(0,350)})').catch(() => '');
    throw Error('Browser wait timed out: ' + expression + ' | ' + pageState + ' | ' + errors.join(', '));
  }
  await send('Runtime.enable');
  await send('Page.enable');
  let closed = false;
  return {
    send, js, wait, errors,
    close: async () => {
      if (closed) return;
      closed = true;
      await fetch(debug + '/json/close/' + target.id).catch(() => {});
      socket.close();
    },
  };
}

const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
const action = name => '[data-action="' + name + '"]';
const page = name => '[data-page="' + name + '"]';
const click = (t, selector) => t.js(q(selector) + '.click()');
const visible = (t, selector) => t.wait('!!' + q(selector));
const contains = (t, selector, value) => t.wait(q(selector) + '?.textContent.includes(' + JSON.stringify(value) + ')');
const elementSet = (t, selector, value) => t.js('((el, value) => {' +
  'el.value=value; for(const name of ["input", "change"]) el.dispatchEvent(new Event(name,{bubbles:true}));' +
  '})(' + q(selector) + ',' + JSON.stringify(value) + ')');
const noDialog = t => t.wait('!document.querySelector("dialog").open');
const submit = t => click(t, 'dialog button[type="submit"]');
const repo = t => t.js('import("./src/repository.js").then(m=>m.openRepository()).then(m=>m.read()).then(r=>r.state)');
const off = (t, offline) => t.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
const viewport = (t, width, height) => t.send('Emulation.setDeviceMetricsOverride', {
  width, height, mobile: true, deviceScaleFactor: 1, screenOrientation: {
    type: width > height ? 'landscapePrimary' : 'portraitPrimary', angle: width > height ? 90 : 0,
  },
});
async function reachable(t, selector) {
  assert.equal(await t.js('(() => {' +
    'const button=' + q(selector) + '; if (!button || button.disabled) return false;' +
    'button.scrollIntoView({block:"nearest"});const rect=button.getBoundingClientRect();' +
    'return button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));})()'), true, selector);
}

async function browserUpload(selector, data) {
  const image = data === null;
  let contents = data;
  if (image) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 128;
    const pen = canvas.getContext('2d');
    pen.fillStyle = '#ff0000';
    pen.fillRect(0, 0, 128, 128);
    pen.fillStyle = '#0000ff';
    pen.fillRect(128, 0, 128, 128);
    contents = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  }
  const file = new File([contents], image ? 'example.png' : 'backup.json', { type: image ? 'image/png' : 'application/json' });
  const files = new DataTransfer();
  files.items.add(file);
  const input = document.querySelector(selector);
  input.files = files.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}
const upload = (t, selector, data) => t.js('(' + browserUpload + ')(' + JSON.stringify(selector) + ',' + JSON.stringify(data) + ')');

async function create(t, title, due = '', important = false, tags = '') {
  await click(t, action('new'));
  await elementSet(t, '#task-title', title);
  if (important) await click(t, '#event-form input[value="yes"]');
  if (due) await elementSet(t, '#task-due', due);
  if (tags) await elementSet(t, '#task-tags', tags);
  await submit(t);
  await noDialog(t);
}

async function editAt(t, selector) { await click(t, selector + ' ' + action('edit')); }
async function choose(t, field, value) { await click(t, '#pet-editor [name="' + field + '"][value="' + value + '"]'); }

// Fake network replies in the test browser only. No request uses authorized credentials.
function mockGoogle() {
  const directFetch = window.fetch;
  window.demoRemote = 'ok';
  window.googleCalls = 0;
  window.fetch = async function (url, options) {
    if (typeof url !== 'string' || !url.startsWith('https://generativelanguage.googleapis.com/')) return directFetch(url, options);
    window.googleCalls++;
    if (window.demoRemote === 'timeout') return new Promise((_, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    if (window.demoRemote === 'quota') return new Response('{}', { status: 429 });
    const payload = JSON.parse(options.body);
    if (payload.generationConfig.responseModalities) {
      window.portraitRequest = payload.contents[0].parts[1].inline_data.data;
      if (window.demoRemote === 'invalid') return Response.json({ candidates: [] });
      if (!payload.contents[0].parts[1].inline_data.data.startsWith('/9j/')) throw Error('Missing compressed JPEG');
      const image = await directFetch('./assets/icon-192.png').then(response => response.blob());
      const encoded = await new Promise(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.readAsDataURL(image);
      });
      return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: encoded } }] } }] });
    }
    const value = window.demoRemote === 'invalid' ? '{' : JSON.stringify({ important: true, days: 2, reason: 'Upcoming deadline.' });
    return Response.json({ candidates: [{ content: { parts: [{ text: value }] } }] });
  };
}

async function verifyUpgrade(root, legacyVersion, oldCache) {
  const safeRoot = resolve('.local-qa');
  assert.ok(resolve(root).startsWith(safeRoot + (process.platform === 'win32' ? '\\' : '/')),
    'The update test requires an extracted copy under .local-qa.');
  const one = await tab();
  const sw = resolve(root, 'sw.js');
  const index = resolve(root, 'index.html');
  const currentWorker = await readFile(sw, 'utf8');
  const currentHtml = await readFile(index, 'utf8');
  const currentVersion = currentWorker.match(/cacheName.*'(v\d+)'/)?.[1];
  assert.ok(currentVersion && currentVersion !== oldCache);
  const legacyWorker = currentWorker.replace("'" + currentVersion + "'", "'" + oldCache + "'");
  const legacyData = JSON.parse(await readFile(resolve(root, 'demo/task-bunny-demo.json'), 'utf8'));
  legacyData.schemaVersion = legacyVersion;
  for (const event of legacyData.events) {
    if (legacyVersion < 3) delete event.tags;
    else event.tags = ['Upgrade fixture'];
  }
  if (legacyVersion === 1) {
    legacyData.pet = { exchanges: legacyData.pet.exchanges, feeds: legacyData.pet.feeds, outfit: legacyData.pet.outfit };
  }
  try {
    await writeFile(sw, legacyWorker);
    await writeFile(index, '<!doctype html><title>Legacy test tab</title>');
    await one.send('Storage.clearDataForOrigin', { origin: new URL(base).origin, storageTypes: 'all' });
    await one.send('Page.navigate', { url: base });
    await one.wait('document.title === "Legacy test tab"');
    const storageName = 'pet-quadrant:' + new URL(base).pathname;
    await one.js('new Promise((resolve,reject)=>{' +
      'const req=indexedDB.open(' + JSON.stringify(storageName) + ',' + legacyVersion + ');req.onerror=reject;' +
      'req.onupgradeneeded=()=>req.result.createObjectStore("workspace");req.onsuccess=()=>{' +
      'const db=req.result;const tx=db.transaction("workspace","readwrite");tx.onabort=reject;' +
      'tx.objectStore("workspace").put(' + JSON.stringify(legacyData) + ',"state");tx.oncomplete=()=>{db.close();resolve()}}})');
    await one.js('navigator.serviceWorker.register("./sw.js").then(()=>navigator.serviceWorker.ready).then(()=>true)');
    await one.wait('Boolean(navigator.serviceWorker.controller)');
    assert.ok(await one.js('caches.keys().then(keys=>keys.some(key=>key.endsWith(' + JSON.stringify(oldCache) + ')))'));
    await writeFile(sw, currentWorker);
    await writeFile(index, currentHtml);
    await one.js('navigator.serviceWorker.getRegistration().then(reg=>reg.update()).then(()=>true)');
    await one.wait('navigator.serviceWorker.getRegistration().then(reg=>reg.waiting?.state==="installed")');
    await one.close();
    const replacement = await tab();
    try {
      const neutral = new URL('/__qa-outside-app-scope', base).href;
      await replacement.send('Page.navigate', { url: neutral });
      await replacement.wait('location.href === ' + JSON.stringify(neutral));
      await replacement.wait('caches.keys().then(keys=>keys.some(key=>key.endsWith(' +
        JSON.stringify(currentVersion) + ')) && !keys.some(key=>key.endsWith(' + JSON.stringify(oldCache) + ')))');
      await replacement.send('Page.navigate', { url: base + '?upgrade=1' });
      await visible(replacement, action('new'));
      const migrated = await repo(replacement);
      assert.equal(migrated.schemaVersion, 3);
      assert.deepEqual(migrated.events, legacyData.events.map(event => ({ tags: [], ...event })));
      if (legacyVersion >= 2) assert.deepEqual(migrated.pet, legacyData.pet);
      assert.equal(migrated.pet.outfit, 'bow');
      assert.equal(migrated.pet.feeds, 3);
      await replacement.send('Network.enable');
      await off(replacement, true);
      await replacement.send('Page.reload');
      await visible(replacement, action('new'));
      assert.deepEqual(await repo(replacement), migrated);
      console.log('PASS release update: ' + oldCache + ' cache retired, IndexedDB v' + legacyVersion + ' data preserved offline.');
    } finally { await replacement.close(); }
  } finally {
    await writeFile(sw, currentWorker);
    await writeFile(index, currentHtml);
    await one.close();
  }
}

if (upgradeRoot) {
  await verifyUpgrade(upgradeRoot, 1, 'v3');
  await verifyUpgrade(upgradeRoot, 2, 'v5');
  await verifyUpgrade(upgradeRoot, 3, 'v6');
  await verifyUpgrade(upgradeRoot, 3, 'v7');
}

const a = await tab();
let b, fresh;
try {
  await a.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Taipei' });
  await a.send('Storage.clearDataForOrigin', { origin: new URL(base).origin, storageTypes: 'all' });
  await a.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + mockGoogle + ')()' });
  await viewport(a, 820, 1180);
  await a.send('Page.navigate', { url: base });
  await visible(a, action('new'));
  if (secure) await a.wait('Boolean(navigator.serviceWorker.controller)');
  else assert.equal(await a.js('isSecureContext'), false);
  if (await a.js('document.documentElement.lang !== "en"')) await click(a, '#language');
  await a.wait('document.documentElement.lang === "en"');
  const [today, yesterday, future] = await a.js('import("./src/domain.js").then(d=>[0,-1,10].map(days=>d.localDate(new Date(Date.now()+days*86400000))))');
  await create(a, 'Q1 report', today, true, '課業, School');
  await create(a, 'Q2 planning', future, true, 'School');
  await create(a, 'Q3 call', today, false, '生活');
  await create(a, 'Q4 reading', '', false, '生活');
  await create(a, 'Late notes', yesterday, false, '課業');
  for (const [box, title] of Object.entries({ q1: 'Q1 report', q2: 'Q2 planning', q3: 'Q3 call', q4: 'Q4 reading', overdue: 'Late notes' })) {
    await contains(a, '.' + box, title);
  }
  await contains(a, '.priority', 'Late notes');
  await contains(a, '.priority', 'Q1 report');
  assert.equal(await a.js(q('.priority') + '.textContent.includes("Q2 planning")'), false);
  await click(a, '#language');
  await a.wait('document.documentElement.lang === "zh-Hant"');
  await contains(a, '.priority h2', '今天優先');
  await contains(a, 'label[for="tag-filter"]', '標籤');
  await click(a, '#language');
  await a.wait('document.documentElement.lang === "en"');
  await click(a, '.priority ' + action('view'));
  await contains(a, 'dialog', 'Late notes');
  await click(a, 'dialog ' + action('edit'));
  await contains(a, '#dialog-title', 'Edit');
  await elementSet(a, '#task-tags', '1,2,3,4,5,6');
  await submit(a);
  await contains(a, '.form-error', 'five tags');
  await click(a, '.dialog-actions ' + action('dismiss'));
  await elementSet(a, '#task-search', 'ｒｅｐｏｒｔ');
  await contains(a, '#board-count', '1 of 5');
  await contains(a, '.priority', 'Q1 report');
  assert.equal(await a.js('document.querySelectorAll(".quadrant").length'), 4);
  await elementSet(a, '#tag-filter', '生活');
  await contains(a, '.no-matches', 'No matching tasks');
  await click(a, action('clear-filters'));
  await contains(a, '.q4', 'Q4 reading');
  await elementSet(a, '#tag-filter', 'school');
  await contains(a, '#board-count', '2 of 5');
  await click(a, action('clear-filters'));
  await editAt(a, '.q2');
  await elementSet(a, '#task-due', today);
  await submit(a);
  await contains(a, '.q1', 'Q2 planning');
  await contains(a, '.priority', 'Q2 planning');
  for (const [width, height] of [[820,1180], [1180,820], [500,820], [390,580]]) {
    await viewport(a, width, height);
    assert.equal(await a.js('document.documentElement.scrollWidth === innerWidth'), true);
    await reachable(a, '.priority ' + action('view'));
  }
  await click(a, page('pet'));
  await click(a, action('customize'));
  assert.equal(await a.js(q('#pet-editor [value="star"]') + '.disabled'), true);
  await elementSet(a, '#pet-name', 'Miso <safe>');
  await choose(a, 'fur', 'slate');
  await choose(a, 'face', 'sleepy');
  await contains(a, '.pet-preview .pet-caption', 'Miso <safe>');
  for (const [width, height] of [[820,1180], [1180,820], [500,820], [390,580]]) {
    await viewport(a, width, height);
    assert.equal(await a.js('document.documentElement.scrollWidth === innerWidth && ' +
      'document.querySelector(".dialog-body").scrollWidth <= document.querySelector(".dialog-body").clientWidth + 1'), true);
  }
  await upload(a, '#pet-editor input[type="file"]', null);
  await a.wait('!' + q(action('portrait-local')) + '.disabled');
  await reachable(a, '#pet-editor input[type="file"]');
  await reachable(a, '#crop-x');
  await reachable(a, action('portrait-local'));
  await reachable(a, '#pet-editor button[type="submit"]');
  await a.js(q('#pet-name') + '.focus()');
  await a.js('Object.defineProperty(visualViewport, "height", {configurable:true, value:innerHeight-240});' +
    'visualViewport.dispatchEvent(new Event("resize"));');
  try {
    await visible(a, 'dialog.keyboard-shown');
    await reachable(a, '#pet-editor input[type="file"]');
    await reachable(a, action('portrait-local'));
    await reachable(a, '#pet-editor button[type="submit"]');
  } finally {
    await a.js('delete visualViewport.height;visualViewport.dispatchEvent(new Event("resize"));');
  }
  await elementSet(a, '#crop-x', '0');
  const [red, green, blue, alpha] = await a.js('[...document.querySelector(".crop-preview").getContext("2d").getImageData(132,132,1,1).data]');
  assert.ok(red > 240 && green < 15 && blue < 15 && alpha === 255);
  if (secure) {
    await click(a, action('portrait-gemini'));
    await contains(a, '.portrait-status', 'API key');
  } else assert.equal(await a.js(q(action('portrait-gemini')) + '.disabled'), true);
  await click(a, action('portrait-local'));
  await contains(a, '.portrait-source', 'On-device');
  const firstResult = await a.js(q('.preview-art .generated-pet') + '.src');
  await click(a, '.portrait-comparison summary');
  assert.equal(await a.js(q('.portrait-comparison') + '.open'), true);
  await elementSet(a, '#crop-x', '100');
  await contains(a, '.portrait-status', 'Crop updated');
  await click(a, action('portrait-local'));
  await contains(a, '.portrait-status', 'Character ready');
  assert.notEqual(await a.js(q('.preview-art .generated-pet') + '.src'), firstResult);
  await click(a, action('portrait-discard'));
  assert.equal(await a.js(q('.preview-art .generated-pet') + ' === null'), true);
  await click(a, action('portrait-local'));
  await contains(a, '.portrait-status', 'Character ready');
  await submit(a);
  await noDialog(a);
  await contains(a, '.pet-portrait', 'Miso <safe>');
  const appearance = (await repo(a)).pet;
  assert.ok(appearance.portrait.image.startsWith('data:image/jpeg;base64,'));
  assert.equal(await a.js(q('.pet-portrait .generated-pet') + '.src'), appearance.portrait.image);
  await click(a, action('customize'));
  await click(a, action('reset-pet'));
  await click(a, '.dialog-actions ' + action('dismiss'));
  await noDialog(a);
  assert.deepEqual((await repo(a)).pet, appearance);
  await click(a, page('board'));
  await contains(a, '.hero-art', 'Miso <safe>');
  assert.equal(await a.js(q('.hero-art .generated-pet') + '.src'), appearance.portrait.image);

  const firstTask = (await repo(a)).events.find(event => event.title === 'Q1 report');
  const firstPriorityAction = '.priority ' + action('complete') + '[data-id="' + firstTask.id + '"]';
  await click(a, firstPriorityAction);
  await click(a, '.dialog-actions ' + action('dismiss'));
  await noDialog(a);
  assert.equal((await repo(a)).events[0].completion, null);
  await click(a, firstPriorityAction);
  b = await tab();
  await b.send('Page.navigate', { url: base });
  await visible(b, '.q1 ' + action('complete'));
  await click(b, '.q1 ' + action('complete'));
  await Promise.all([submit(a), submit(b)]);
  await Promise.all([noDialog(a), noDialog(b)]);
  assert.equal((await repo(a)).events.filter(event => event.completion).length, 1);
  assert.equal(await a.js(q('.priority') + '.textContent.includes("Q1 report")'), false);
  await click(a, page('history'));
  await click(a, action('photo'));
  await upload(a, '#photo-form input[type=file]', null);
  await visible(a, '.photo-preview img');
  await submit(a);
  await noDialog(a);
  await click(a, action('photo'));
  await click(a, action('remove-photo'));
  await submit(a);
  await noDialog(a);
  assert.equal((await repo(a)).events[0].photo, null);
  await click(a, action('photo'));
  await upload(a, '#photo-form input[type=file]', null);
  await visible(a, '.photo-preview img');
  await submit(a);
  await noDialog(a);
  await click(a, page('board'));
  for (let i = 0; i < 4; i++) await create(a, 'Late ticket ' + i, yesterday);
  for (let i = 0; i < 5; i++) {
    await click(a, '.overdue ' + action('complete'));
    await submit(a);
    await noDialog(a);
  }
  await click(a, page('pet'));
  await click(a, action('exchange'));
  await contains(a, '#status', 'Exchanged');
  await click(a, action('feed'));
  await contains(a, '#status', 'enjoyed');
  await click(a, page('board'));
  await click(a, '.q3 ' + action('complete'));
  await submit(a);
  await noDialog(a);
  await editAt(a, '.q4');
  await click(a, action('trash'));
  await noDialog(a);
  await click(a, page('settings'));
  await click(a, action('restore'));
  await contains(a, '#status', 'restored');
  await click(a, page('board'));
  await create(a, 'Restore a priority item', today, false, '生活');
  const restoreId = (await repo(a)).events.find(event => event.title === 'Restore a priority item').id;
  await click(a, '.priority ' + action('edit') + '[data-id="' + restoreId + '"]');
  await click(a, action('trash'));
  await noDialog(a);
  assert.equal(await a.js(q('.priority') + '.textContent.includes("Restore a priority item")'), false);
  await click(a, page('settings'));
  await click(a, action('restore') + '[data-id="' + restoreId + '"]');
  await contains(a, '#status', 'restored');
  await click(a, page('board'));
  await contains(a, '.priority', 'Restore a priority item');
  await contains(a, '.q3', 'Restore a priority item');
  await click(a, page('settings'));

  if (secure) {
    await elementSet(a, '#ai-mode', 'gemini');
    await click(a, page('board'));
    await click(a, action('new'));
    await elementSet(a, '#task-title', 'Missing key permits manual entry');
    await click(a, action('ask-ai'));
    await contains(a, '.ai-result', 'API key');
    await click(a, '.dialog-actions ' + action('dismiss'));
    await click(a, page('settings'));
    await elementSet(a, '#api-key', 'browser-test-placeholder');
    await click(a, page('board'));
    await click(a, action('new'));
    await elementSet(a, '#task-title', 'Fictitious project proposal');
    await elementSet(a, '#task-due', future);
    for (const [mode, message] of [['quota', 'unavailable'], ['invalid', 'invalid'], ['timeout', 'timed out'], ['ok', 'Upcoming deadline']]) {
      await a.js('window.demoRemote=' + JSON.stringify(mode));
      await click(a, action('ask-ai'));
      if (mode === 'timeout') {
        await new Promise(ok => setTimeout(ok, 8500));
      }
      await contains(a, '.ai-result', message);
      assert.equal(await a.js(q('#task-title') + '.value'), 'Fictitious project proposal');
    }
    await elementSet(a, '#task-days', '5');
    assert.equal(await a.js(q('.ai-result button') + ' === null'), true);
    await click(a, action('ask-ai'));
    await visible(a, '.ai-result button');
    await click(a, '.ai-result button');
    await elementSet(a, '#task-days', '4');
    await submit(a);
    await noDialog(a);
    const recorded = (await repo(a)).events.find(event => event.title === 'Fictitious project proposal');
    assert.equal(recorded.days, 4);
    assert.equal(recorded.important, true);
    await click(a, page('pet'));
    for (let i = 0; i < 2; i++) await click(a, action('feed')), await a.wait('!document.querySelector("dialog").hasAttribute("aria-busy")'), await new Promise(ok=>setTimeout(ok,100));
    assert.equal((await repo(a)).pet.feeds, 3);
    await click(a, action('customize'));
    await upload(a, '#pet-editor input[type="file"]', null);
    await a.wait('!' + q(action('portrait-local')) + '.disabled');
    await elementSet(a, '#crop-x', '100');
    await a.js('window.demoRemote="timeout"');
    await click(a, action('portrait-gemini'));
    await contains(a, '.portrait-status', 'Creating');
    await click(a, action('portrait-stop'));
    await contains(a, '.portrait-status', 'stopped');
    await a.js('window.demoRemote="invalid"');
    await click(a, action('portrait-gemini'));
    await contains(a, '.portrait-status', 'no usable image');
    await a.js('window.demoRemote="ok"');
    await click(a, action('portrait-gemini'));
    await contains(a, '.portrait-source', 'Google Gemini');
    assert.equal(await a.js('import("./src/photo.js").then(async m => {' +
      'const image=await m.decodePhoto("data:image/jpeg;base64,"+window.portraitRequest);' +
      'const canvas=document.createElement("canvas");canvas.width=canvas.height=16;m.drawCrop(canvas,image,m.defaultCrop());' +
      'const [r,,b]=canvas.getContext("2d").getImageData(8,8,1,1).data;return image.naturalWidth===image.naturalHeight&&b>240&&r<15;})'), true);
    await choose(a, 'outfit', 'bow');
    await submit(a);
    await noDialog(a);
    const savedPet = (await repo(a)).pet;
    assert.equal(savedPet.outfit, 'bow');
    await click(a, action('customize'));
    await upload(a, '#pet-editor input[type="file"]', null);
    await a.wait('!' + q(action('portrait-local')) + '.disabled');
    await click(a, action('portrait-local'));
    await contains(a, '.portrait-source', 'On-device');
    await click(a, '.dialog-actions ' + action('dismiss'));
    await noDialog(a);
    assert.deepEqual((await repo(a)).pet, savedPet);
  }

  await a.send('Page.bringToFront');
  const lastWeekDay = await a.js('import("./src/domain.js").then(async rules => {' +
    'const {openRepository}=await import("./src/repository.js");const repo=await openRepository();' +
    'const day=rules.weekBounds(rules.localDate(),1).end;' +
    'await repo.update(state=>{rules.saveEvent(state,null,{title:"Last week review fixture",details:"",due:day,important:false,days:0});' +
    'rules.completeEvent(state,state.events.at(-1).id,null,new Date(day+"T12:00:00"));});return day;})');
  await a.send('Page.reload');
  await visible(a, action('new'));
  await click(a, page('history'));
  await elementSet(a, '#history-period', 'lastWeek');
  await contains(a, '.history-range', new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(lastWeekDay)));
  await contains(a, '.rows', 'Last week review fixture');
  assert.deepEqual(await a.js('[...document.querySelectorAll(".stats:first-of-type dd")].slice(0,4).map(el=>Number(el.textContent))'), [1, 1, 0, 0]);
  await click(a, '.rows ' + action('edit'));
  await elementSet(a, '#task-due', '2025-01-01');
  await submit(a);
  await noDialog(a);
  assert.equal((await repo(a)).events.find(event => event.title === 'Last week review fixture').completion.reward, 'food');
  await contains(a, '.rows', 'Last week review fixture');
  await elementSet(a, '#history-period', 'thisWeek');
  await contains(a, '.rows', 'Q1 report');
  assert.equal(await a.js(q('.rows') + '.textContent.includes("Last week review fixture")'), false);
  await elementSet(a, '#history-period', 'all');
  await contains(a, '.rows', 'Last week review fixture');
  const snapshot = await repo(a);
  await a.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await click(a, page('board'));
  const calendarButton = '.priority ' + action('calendar-options') + '[data-id="' +
    snapshot.events.find(event => event.title === 'Q2 planning').id + '"]';
  await click(a, calendarButton);
  await contains(a, '.calendar-preview', '(all day)');
  await submit(a);
  await noDialog(a);
  await click(a, calendarButton);
  await click(a, '#calendar-form [value="reminder"]');
  await contains(a, '.calendar-preview', '09:00');
  await elementSet(a, '#reminder-time', '08:15');
  await contains(a, '.calendar-preview', '08:15');
  const reminderDate = await a.js('import("./src/calendar.js").then(m=>m.reminderDay(' +
    JSON.stringify(snapshot.events.find(event => event.title === 'Q2 planning')) + '))');
  await contains(a, '.calendar-preview', new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(reminderDate)));
  await submit(a);
  await noDialog(a);
  await click(a, page('settings'));
  await click(a, action('export'));
  await contains(a, '#status', 'prepared');
  let backup;
  for (let i = 0; i < 40; i++) {
    const name = (await readdir(downloads).catch(() => [])).find(item => /^pet-quadrant-.*\.json$/.test(item));
    if (name) { backup = await readFile(resolve(downloads, name), 'utf8'); break; }
    await new Promise(ok => setTimeout(ok, 100));
  }
  assert.deepEqual(JSON.parse(backup), snapshot);
  const calendar = await readFile(resolve(downloads, 'task-bunny-deadline.ics'), 'utf8');
  assert.ok(calendar.includes('DTSTART;VALUE=DATE:' + today.replaceAll('-', '')));
  const reminder = await readFile(resolve(downloads, 'task-bunny-urgent-reminder.ics'), 'utf8');
  assert.ok(reminder.includes('DTSTART:' + reminderDate.replaceAll('-', '') + 'T081500'));
  assert.ok(reminder.includes('TRIGGER:PT0M'));
  assert.ok(!backup.includes('browser-test-placeholder') && !backup.includes('reference'));
  await upload(a, '#backup-file', '{}');
  await contains(a, '#status', 'Invalid backup');
  assert.deepEqual(await repo(a), snapshot);
  await upload(a, '#backup-file', backup);
  await visible(a, 'dialog[open]');
  await contains(a, '.backup-filename', 'backup.json');
  const compared = t => t.js('[...document.querySelectorAll(".backup-comparison tbody tr")].map(row=>[...row.querySelectorAll("td")].map(cell=>cell.textContent))');
  const counts = [
    String(snapshot.events.length), String(snapshot.events.filter(event => event.completion).length),
    String(snapshot.events.filter(event => event.photo).length + Number(Boolean(snapshot.pet.portrait))),
    snapshot.pet.name, String(1 + Math.floor(snapshot.pet.feeds / 3)),
  ];
  assert.deepEqual(await compared(a), counts.map(count => [count, count]));
  await reachable(a, action('save-before-restore'));
  await click(a, '.dialog-actions ' + action('dismiss'));
  await noDialog(a);
  assert.deepEqual(await repo(a), snapshot);
  await upload(a, '#backup-file', backup);
  await visible(a, 'dialog[open]');
  await click(b, page('board'));
  await create(b, 'Changed elsewhere');
  await click(a, action('save-before-restore'));
  await contains(a, '.backup-download-status', 'prepared');
  let beforeRestore;
  for (let i = 0; i < 40; i++) {
    const name = (await readdir(downloads)).find(item => /^pet-quadrant-before-restore-.*\.json$/.test(item));
    if (name) { beforeRestore = await readFile(resolve(downloads, name), 'utf8'); break; }
    await new Promise(ok => setTimeout(ok, 100));
  }
  assert.deepEqual(JSON.parse(beforeRestore), await repo(b));
  await submit(a);
  await contains(a, '.form-error', 'changed');
  await click(a, '.dialog-actions ' + action('dismiss'));
  await noDialog(a);
  assert.ok((await repo(a)).events.some(event => event.title === 'Changed elsewhere'));

  // Clear a separate origin before checking the restore path.
  fresh = await tab();
  const cleanUrl = new URL(cleanRestoreUrl ?? base);
  if (!cleanRestoreUrl) {
    cleanUrl.hostname = cleanUrl.hostname === '127.0.0.1' ? 'localhost' : '127.0.0.1';
    if (!secure) cleanUrl.href = 'http://localhost:4175/task-bunny/';
  }
  assert.notEqual(cleanUrl.origin, new URL(base).origin);
  await fresh.send('Storage.clearDataForOrigin', { origin: cleanUrl.origin, storageTypes: 'all' });
  await fresh.send('Page.navigate', { url: cleanUrl.href });
  await visible(fresh, action('new'));
  assert.equal((await repo(fresh)).events.length, 0);
  await click(fresh, page('settings'));
  await upload(fresh, '#backup-file', backup);
  await visible(fresh, 'dialog[open]');
  const preview = await compared(fresh);
  assert.deepEqual(preview.map(row => row[1]), counts);
  assert.deepEqual(preview.map(row => row[0]).filter((_, index) => index !== 3), ['0', '0', '0', '1']);
  assert.notEqual(preview[3][0], preview[3][1]);
  await submit(fresh);
  await noDialog(fresh);
  assert.deepEqual(await repo(fresh), snapshot);
  const oldBackup = JSON.parse(backup);
  oldBackup.schemaVersion = 2;
  for (const event of oldBackup.events) delete event.tags;
  await upload(fresh, '#backup-file', JSON.stringify(oldBackup));
  await visible(fresh, 'dialog[open]');
  await submit(fresh);
  await noDialog(fresh);
  assert.deepEqual(await repo(fresh), {
    ...snapshot, events: snapshot.events.map(event => ({ ...event, tags: [] })),
  });

  if (secure) {
    await a.send('Network.enable');
    await off(a, true);
    await a.send('Page.reload');
    await visible(a, action('new'));
    await contains(a, '#offline-state', 'Offline');
    await create(a, 'Offline task');
    await contains(a, '.q4', 'Offline task');
    const id = (await repo(a)).events.find(event => event.title === 'Offline task').id;
    await click(a, action('complete') + '[data-id="' + id + '"]');
    await submit(a);
    await noDialog(a);
    await click(a, page('pet'));
    await click(a, action('customize'));
    await elementSet(a, '#pet-name', 'Offline Miso');
    await a.send('Page.bringToFront');
    await a.send('DOM.enable');
    const { root } = await a.send('DOM.getDocument');
    const { nodeId } = await a.send('DOM.querySelector', {
      nodeId: root.nodeId, selector: '#pet-editor input[type="file"]',
    });
    await a.send('DOM.setFileInputFiles', { nodeId, files: [resolve('assets/icon-192.png')] });
    await a.wait('!' + q(action('portrait-local')) + '.disabled');
    await click(a, action('portrait-local'));
    await contains(a, '.portrait-source', 'On-device');
    await submit(a);
    await noDialog(a);
    await a.send('Page.reload');
    await visible(a, action('new'));
    assert.equal((await repo(a)).pet.name, 'Offline Miso');
    assert.ok((await repo(a)).events.find(event => event.id === id).completion);
    await off(a, false);
  }
  assert.deepEqual([...a.errors, ...b.errors, ...fresh.errors], []);
  console.log('PASS browser flow (' + base + '): layouts, priority, search and tags, quadrants, two-tab reward, square crop, photo character, accessories, calendar reminder, weekly history, backup comparison and download before restore, new and old backup restore, import conflict' + (secure ? ', offline edits, and mocked Gemini' : ', LAN HTTP storage') + '.');
} finally {
  await Promise.all([a.close(), b?.close(), fresh?.close()]);
}
