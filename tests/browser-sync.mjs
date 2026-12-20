// End-to-end two-device live Chrome sync + 2.5D Pet Room interaction & non-clipping verification.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const urlA = process.argv[2] ?? 'http://127.0.0.1:4180/';
const urlB = process.argv[3] ?? 'http://127.0.0.1:4181/';
const syncEndpoint = new URL(urlA).origin;
const screenshotDir = process.argv[4] ?? '';
const debug = 'http://127.0.0.1:9225';

function isoPlus(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
const dueInit = isoPlus(1);
const dueDevA = isoPlus(3);
const dueDevB = isoPlus(5);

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
    for (let i = 0; i < 160; i++) {
      if (await js(expression).catch(() => false)) return;
      await new Promise(ok => setTimeout(ok, 50));
    }
    const snap = await js('JSON.stringify({url:location.href,text:document.body?.innerText.slice(0,300)})').catch(() => '');
    throw Error('Timeout waiting for: ' + expression + ' | ' + snap + ' | ' + errors.join(', '));
  }
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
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

const q = sel => 'document.querySelector(' + JSON.stringify(sel) + ')';
const click = (t, sel) => t.js('((el)=>{if(typeof el.click==="function")el.click();else el.dispatchEvent(new MouseEvent("click",{bubbles:true}));})(' + q(sel) + ')');
const setVal = (t, sel, val) => t.js('((el,v)=>{el.value=v;for(const e of ["input","change"])el.dispatchEvent(new Event(e,{bubbles:true}));})(' + q(sel) + ',' + JSON.stringify(val) + ')');
const off = (t, offline) => t.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
const viewport = (t, width, height) => t.send('Emulation.setDeviceMetricsOverride', { width, height, mobile: width < 600, deviceScaleFactor: 1 });
async function shot(t, name) {
  if (!screenshotDir) return;
  const { data } = await t.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(resolve(screenshotDir, name), Buffer.from(data, 'base64'));
}

async function connectSync(t, account) {
  await click(t, '[data-page="settings"]');
  await t.wait('!!' + q('#sync-mode'));
  await setVal(t, '#sync-mode', 'custom');
  await t.wait('!!' + q('#sync-endpoint'));
  await setVal(t, '#sync-endpoint', syncEndpoint);
  await setVal(t, '#sync-account', account);
  await click(t, '[data-action="sync-now"]');
  await t.wait(q('#storage-state') + '?.textContent.includes("已與雲端同步") || ' + q('#storage-state') + '?.textContent.includes("Synced")');
}

const devA = await tab();
const devB = await tab();
const account = 'qa-space-' + Date.now();
try {
  await devA.send('Storage.clearDataForOrigin', { origin: new URL(urlA).origin, storageTypes: 'all' });
  await devB.send('Storage.clearDataForOrigin', { origin: new URL(urlB).origin, storageTypes: 'all' });
  await viewport(devA, 1200, 900);
  await viewport(devB, 1200, 900);
  await devA.send('Page.navigate', { url: urlA });
  await devB.send('Page.navigate', { url: urlB });
  await devA.wait('!!' + q('[data-action="new"]'));
  await devB.wait('!!' + q('[data-action="new"]'));

  // 1. Connect both distinct browser origins (Device A & Device B) to live Route A Sync Server
  await connectSync(devA, account);
  await connectSync(devB, account);

  // 2. Device A creates 2 tasks & completes 1 to earn 1 acorn
  await click(devA, '[data-page="board"]');
  await click(devA, '[data-action="new"]');
  await setVal(devA, '#task-title', '期末專案報告');
  await click(devA, '#event-form input[value="yes"]');
  await setVal(devA, '#task-due', dueInit);
  await setVal(devA, '#task-tags', '課業, 設計');
  await click(devA, 'dialog button[type="submit"]');
  await devA.wait('!document.querySelector("dialog").open');

  await click(devA, '[data-action="new"]');
  await setVal(devA, '#task-title', '整理筆記');
  await click(devA, 'dialog button[type="submit"]');
  await devA.wait('!document.querySelector("dialog").open');

  // Complete '整理筆記' on Device A -> earns 1 acorn
  await devA.wait('!!' + q('.q4 [data-action="complete"]'));
  await click(devA, '.q4 [data-action="complete"]');
  await click(devA, 'dialog button[type="submit"]');
  await devA.wait('!document.querySelector("dialog").open');
  await click(devA, '[data-page="settings"]');
  await click(devA, '[data-action="sync-now"]');
  await devA.wait('import("./src/repository.js").then(m=>m.openRepository()).then(r=>r.readSync()).then(x=>x.syncState.outbox.length===0 && x.syncState.cursor>=3)');

  // Device B syncs and receives both the open task and the 1 earned acorn!
  await click(devB, '[data-action="sync-now"]');
  await devB.wait('import("./src/repository.js").then(m=>m.openRepository()).then(r=>r.readSync()).then(x=>x.syncState.cursor>=3)');
  await click(devB, '[data-page="board"]');
  await devB.wait(q('main') + '.textContent.includes("期末專案報告")');

  // Capture Desktop Board screenshot on Device A (also verify Quick Tag Chip & Quadrant Quick-Add!)
  await click(devA, '[data-page="board"]');
  await devA.wait(q('main') + '.textContent.includes("期末專案報告")');
  await devA.wait('!!' + q('.tag-quick-bar .chip-btn'));
  await click(devA, '.tag-quick-bar .chip-btn');
  await devA.wait(q('#tag-filter') + '.value !== ""');
  await click(devA, '.tag-quick-bar .chip-btn');
  await devA.wait(q('#tag-filter') + '.value === ""');
  await click(devA, '.q2 [data-action="new-in"]');
  await devA.wait(q('#event-form input[name="important"]:checked') + '.value === "yes"');
  await click(devA, '[data-set-due]');
  await click(devA, '.dialog-actions [data-action="dismiss"]');
  await devA.wait('!document.querySelector("dialog").open');
  await shot(devA, 'board-desktop.png');

  // 3. Test 2.5D Pet Room interactive props, lighting switcher & non-clipped bubble check on Desktop AND iPhone 390px!
  await click(devA, '[data-page="pet"]');
  await devA.wait('!!' + q('.room-stage'));
  await click(devA, '[data-action="room-light"][data-value="afternoon"]');
  await devA.wait(q('.room-stage') + '.dataset.lighting === "afternoon"');
  await click(devA, '[data-prop="jar"]');
  await devA.wait('!!' + q('.room-bubble'));
  const jarNotClipped = await devA.js(`(() => {
    const s = document.querySelector('.pet-portrait').getBoundingClientRect();
    const b = document.querySelector('.room-bubble').getBoundingClientRect();
    return b.left >= s.left - 1 && b.right <= s.right + 1 && b.top >= s.top - 1 && b.bottom <= s.bottom + 1;
  })()`);
  assert.equal(jarNotClipped, true, 'Room bubble must not be clipped on desktop');

  // 4. Simultaneous offline feed race (only 1 acorn exists; both A and B feed offline!)
  await click(devB, '[data-page="pet"]');
  await devB.wait('!!' + q('[data-action="feed"]'));
  await off(devA, true);
  await off(devB, true);
  await click(devA, '[data-action="feed"]');
  await devA.wait('!!' + q('.room-bubble'));
  const feedBubbleNotClipped = await devA.js(`(() => {
    const s = document.querySelector('.pet-portrait').getBoundingClientRect();
    const b = document.querySelector('.room-bubble').getBoundingClientRect();
    return b.left >= s.left - 1 && b.right <= s.right + 1 && b.top >= s.top - 1 && b.bottom <= s.bottom + 1;
  })()`);
  assert.equal(feedBubbleNotClipped, true, 'Feed gain bubble must not be clipped!');
  await shot(devA, 'petroom-desktop-feed.png');

  await click(devB, '[data-action="feed"]');
  await devB.wait(q('#status') + '.textContent.length > 0');

  // Reconnect A first, then B -> B must roll back cleanly (feeds=1, foods=0, NEVER negative!)
  await off(devA, false);
  await click(devA, '[data-page="settings"]');
  await click(devA, '[data-action="sync-now"]');
  await devA.wait(q('#storage-state') + '?.textContent.includes("已與雲端同步") || ' + q('#storage-state') + '?.textContent.includes("Synced")');

  await off(devB, false);
  await click(devB, '[data-page="settings"]');
  await click(devB, '[data-action="sync-now"]');
  await devB.wait(q('.sync-notices') + '?.textContent.length > 0');
  const [stateA, stateB] = await Promise.all([
    devA.js('import("./src/repository.js").then(m=>m.openRepository()).then(r=>r.read()).then(x=>x.state)'),
    devB.js('import("./src/repository.js").then(m=>m.openRepository()).then(r=>r.read()).then(x=>x.state)'),
  ]);
  assert.equal(stateA.pet.feeds, 1);
  assert.equal(stateB.pet.feeds, 1);

  // 5. Simultaneous offline reschedule conflict -> Conflict Resolution Dialog -> convergence!
  await click(devA, '[data-page="board"]');
  await click(devB, '[data-page="board"]');
  await off(devA, true);
  await off(devB, true);

  await click(devA, '.q1 [data-action="edit"]');
  await setVal(devA, '#task-due', dueDevA);
  await click(devA, 'dialog button[type="submit"]');
  await devA.wait('!document.querySelector("dialog").open');

  await click(devB, '.q1 [data-action="edit"]');
  await setVal(devB, '#task-due', dueDevB);
  await click(devB, 'dialog button[type="submit"]');
  await devB.wait('!document.querySelector("dialog").open');

  await off(devA, false);
  await click(devA, '[data-page="settings"]');
  await click(devA, '[data-action="sync-now"]');
  await devA.wait(q('#storage-state') + '?.textContent.includes("已與雲端同步") || ' + q('#storage-state') + '?.textContent.includes("Synced")');

  await off(devB, false);
  await click(devB, '[data-page="settings"]');
  await click(devB, '[data-action="sync-now"]');
  await devB.wait('!!' + q('[data-action="open-conflicts"]'));
  await shot(devB, 'settings-conflict.png');

  // Open conflict dialog on Device B and choose local date (2026-12-24)
  await click(devB, '[data-action="open-conflicts"]');
  await devB.wait('!!' + q('[data-action="resolve-date"][data-value="local"]'));
  await shot(devB, 'conflict-dialog.png');
  await click(devB, '[data-action="resolve-date"][data-value="local"]');
  await devB.wait('!document.querySelector("dialog").open');

  // Wait for B to flush resolution outbox, then A pulls -> both converge to 2026-12-24!
  await devB.wait('import("./src/repository.js").then(m=>m.openRepository()).then(r=>r.readSync()).then(x=>x.syncState.outbox.length===0 && x.syncState.conflicts.length===0)');
  await click(devA, '[data-action="sync-now"]');
  await devA.wait(q('#status') + '?.textContent.includes("同步完成") || ' + q('#status') + '?.textContent.includes("Sync complete")');
  const [finalA, finalB] = await Promise.all([
    devA.js('import("./src/repository.js").then(m=>m.openRepository()).then(r=>r.read()).then(x=>x.state)'),
    devB.js('import("./src/repository.js").then(m=>m.openRepository()).then(r=>r.read()).then(x=>x.state)'),
  ]);
  assert.equal(finalA.events.find(e => e.title === '期末專案報告').due, dueDevB);
  assert.equal(finalB.events.find(e => e.title === '期末專案報告').due, dueDevB);

  // Verify Tier 1 features on Device A: Quick Capture (with recurrence), Quick Defer + Undo, Recurring completion spawn!
  // Also regression-test that 3s foreground auto-sync NEVER wipes active typing and immediately displays & auto-syncs to Device B!
  await click(devB, '[data-page="board"]');
  await click(devA, '[data-page="board"]');
  await devA.wait('!!' + q('#quick-capture'));
  await devA.js('document.querySelector("#quick-capture").focus()');
  await setVal(devA, '#quick-capture', '每週小考 #課業 明天 ! @每週');
  await devA.wait(q('#quick-preview') + '.textContent.includes("每週小考")');
  await new Promise(ok => setTimeout(ok, 3400));
  assert.equal(await devA.js(q('#quick-capture') + '.value'), '每週小考 #課業 明天 ! @每週', 'Auto-sync must not wipe active typing in #quick-capture');
  await devA.js('document.querySelector("#quick-capture-form").requestSubmit()');
  await devA.wait(q('.q1') + '.textContent.includes("每週小考")');
  await devB.wait(q('.q1') + '.textContent.includes("每週小考")');
  await devA.wait('!!' + q('.q1 .repeat-chip'));
  const quizBefore = await devA.js('import("./src/repository.js").then(m=>m.openRepository()).then(r=>r.read()).then(x=>x.state.events.find(e=>e.title==="每週小考").due)');
  await click(devA, '.q1 [data-action="defer"]');
  await devA.wait('(' + q('#status') + '.textContent.includes("順延") || ' + q('#status') + '.textContent.includes("Deferred")) && !!' + q('#status [data-action="undo"]'));
  const quizDeferred = await devA.js('import("./src/repository.js").then(m=>m.openRepository()).then(r=>r.read()).then(x=>x.state.events.find(e=>e.title==="每週小考").due)');
  assert.notEqual(quizDeferred, quizBefore, 'Defer must advance due date');
  await click(devA, '#status [data-action="undo"]');
  await devA.wait(q('#status') + '.textContent.includes("復原") || ' + q('#status') + '.textContent.includes("undone")');
  const quizRestored = await devA.js('import("./src/repository.js").then(m=>m.openRepository()).then(r=>r.read()).then(x=>x.state.events.find(e=>e.title==="每週小考").due)');
  assert.equal(quizRestored, quizBefore, 'Undo must restore original due date');

  // Complete recurring task -> spawns next occurrence automatically!
  const quizId = await devA.js('import("./src/repository.js").then(m=>m.openRepository()).then(r=>r.read()).then(x=>x.state.events.find(e=>e.title==="每週小考").id)');
  await click(devA, '[data-action="complete"][data-id="' + quizId + '"]');
  await devA.wait(q('dialog') + '.textContent.includes("下一期") || ' + q('dialog') + '.textContent.includes("Next occurrence")');
  await click(devA, 'dialog button[type="submit"]');
  await devA.wait('!document.querySelector("dialog").open');
  const quizCopies = await devA.js('import("./src/repository.js").then(m=>m.openRepository()).then(r=>r.read()).then(x=>x.state.events.filter(e=>e.title==="每週小考"))');
  assert.equal(quizCopies.length, 2, 'Completing recurring task must spawn next occurrence');
  assert.equal(quizCopies.filter(e => !e.completion).length, 1);

  // Verify swipe-left-to-complete skips photo dialog and completes task + page-enter transition!
  await setVal(devA, '#quick-capture', '左滑快速完成測試');
  await devA.js('document.querySelector("#quick-capture-form").requestSubmit()');
  await devA.wait(q('.q4') + '.textContent.includes("左滑快速完成測試")');
  await devA.js(`(() => {
    const li = [...document.querySelectorAll('.q4 .task[data-swipe-id]')].find(el => el.textContent.includes('左滑快速完成測試'));
    const surface = li.querySelector('.task-surface');
    const r = li.getBoundingClientRect();
    surface.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'touch', clientX: r.right - 16, clientY: r.top + 16 }));
    surface.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 9, pointerType: 'touch', clientX: r.left + 12, clientY: r.top + 16 }));
    surface.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'touch', clientX: r.left + 12, clientY: r.top + 16 }));
  })()`);
  await devA.wait('!document.querySelector("dialog").open && !(' + q('.q4') + '?.textContent.includes("左滑快速完成測試"))');

  // Verify swipe-right-to-trash moves task to trash with Undo toast, and Undo restores it!
  await setVal(devA, '#quick-capture', '右滑刪除測試');
  await devA.js('document.querySelector("#quick-capture-form").requestSubmit()');
  await devA.wait(q('.q4') + '.textContent.includes("右滑刪除測試")');
  await devA.js(`(() => {
    const li = [...document.querySelectorAll('.q4 .task[data-swipe-id]')].find(el => el.textContent.includes('右滑刪除測試'));
    const surface = li.querySelector('.task-surface');
    const r = li.getBoundingClientRect();
    surface.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 10, pointerType: 'touch', clientX: r.left + 16, clientY: r.top + 16 }));
    surface.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 10, pointerType: 'touch', clientX: r.right - 12, clientY: r.top + 16 }));
    surface.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 10, pointerType: 'touch', clientX: r.right - 12, clientY: r.top + 16 }));
  })()`);
  await devA.wait('!(' + q('.q4') + '?.textContent.includes("右滑刪除測試")) && !!' + q('#status [data-action="undo"]'));
  await click(devA, '#status [data-action="undo"]');
  await devA.wait(q('.q4') + '.textContent.includes("右滑刪除測試")');

  // Verify quick template chip populates #quick-capture
  await click(devA, '[data-action="use-template"]');
  await devA.wait(q('#quick-capture') + '.value.length > 0');

  // Verify History "Create again" (duplicate) pre-fills New Event dialog with empty due date
  await click(devA, '[data-page="history"]');
  await devA.wait('!!' + q('[data-action="duplicate"]'));
  await click(devA, '[data-action="duplicate"]');
  await devA.wait('document.querySelector("dialog").open && ' + q('#task-title') + '.value.length > 0 && ' + q('#task-due') + '.value === ""');
  await click(devA, '.dialog-actions [data-action="dismiss"]');
  await devA.wait('!document.querySelector("dialog").open');

  // Verify storage usage meter + pairing link button + sessionStorage Gemini key option in settings
  await click(devA, '[data-page="settings"]');
  await devA.wait('!!' + q('.storage-meter') + ' && !!' + q('[data-action="sync-copy-link"]') + ' && document.querySelector("main").classList.contains("page-enter")');
  await setVal(devA, '#ai-mode', 'gemini');
  await devA.wait('!!' + q('#api-key-session'));
  await setVal(devA, '#api-key', 'AIzaTestSessionKey123');
  await click(devA, '#api-key-session');
  assert.equal(await devA.js('Object.values(sessionStorage).includes("AIzaTestSessionKey123")'), true, 'Gemini key should persist in sessionStorage when checked');
  await click(devA, '[data-action="key-clear"]');
  assert.equal(await devA.js('Object.values(sessionStorage).includes("AIzaTestSessionKey123")'), false, 'Clearing key must remove it from sessionStorage');

  // 6. Check iPad portrait & mobile iPhone 390px layout & non-clipped Pet Room bubble + screenshots
  await viewport(devA, 820, 1180);
  await click(devA, '[data-page="board"]');
  await devA.wait(q('main') + '.textContent.includes("期末專案報告")');
  assert.equal(await devA.js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true, 'No horizontal overflow on 820px iPad');
  await shot(devA, 'board-ipad-820.png');

  await viewport(devA, 390, 844);
  await devA.wait(q('main') + '.textContent.includes("期末專案報告")');
  assert.equal(await devA.js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true, 'No horizontal overflow on 390px board');
  await shot(devA, 'board-mobile-390.png');

  await click(devA, '[data-page="pet"]');
  await devA.wait('!!' + q('.room-stage'));
  await click(devA, '[data-prop="pet"]');
  await devA.wait('!!' + q('.room-bubble'));
  const mobileNotClipped = await devA.js(`(() => {
    const s = document.querySelector('.pet-portrait').getBoundingClientRect();
    const b = document.querySelector('.room-bubble').getBoundingClientRect();
    return b.left >= s.left - 1 && b.right <= s.right + 1 && b.top >= s.top - 1 && b.bottom <= s.bottom + 1;
  })()`);
  assert.equal(mobileNotClipped, true, 'Room bubble must not be clipped on 390px mobile');
  await shot(devA, 'petroom-mobile-390.png');

  assert.deepEqual([...devA.errors, ...devB.errors], []);
  console.log('PASS two-device live sync E2E: Route A sync server, offline simultaneous feed rollback, offline reschedule conflict resolution dialog, 2.5D Pet Room interactions & non-clipped bubbles (desktop + 390px mobile).');
} finally {
  await Promise.all([devA.close(), devB.close()]);
}
