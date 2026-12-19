import test from 'node:test';
import assert from 'node:assert/strict';
import * as rules from '../src/domain.js';
import {
  AuthoritativeSyncStore,
  buildBootstrapOps,
  createOp,
  freshSyncState,
  hashDataUrl,
  projectLocalState,
  pruneTombstones,
  reconcileReplica,
  resetSyncAfterRestore,
} from '../src/sync-engine.js';

function makeDevice(deviceId, seedState) {
  const syncState = freshSyncState(deviceId);
  syncState.confirmedState = structuredClone(seedState);
  for (const ev of seedState.events) syncState.revs[ev.id] = { rev: 1, updatedAt: ev.createdAt };
  return { state: structuredClone(seedState), syncState };
}

function enqueueLocal(device, op) {
  device.syncState.outbox.push(op);
  device.state = projectLocalState(device.syncState.confirmedState, device.syncState).state;
  return op;
}

function syncDeviceWith(device, server) {
  // Upload any un-uploaded media blobs first (Photo & Text Separation!)
  for (const [hash, rec] of Object.entries(device.syncState.media)) {
    if (!rec.uploaded) {
      server.putMedia(hash, { dataUrl: rec.dataUrl, mime: rec.mime, bytes: rec.bytes });
      rec.uploaded = true;
    }
  }
  const pushReply = server.push(device.syncState.outbox);
  const pullReply = server.pull(device.syncState.cursor);
  // Download any missing media hashes referenced in pulled entries
  for (const { op } of pullReply.entries) {
    const refs = [op.payload?.photoRef, op.payload?.portraitRef?.ref].filter(Boolean);
    for (const ref of refs) {
      if (!device.syncState.media[ref.hash]) {
        const blob = server.getMedia(ref.hash);
        if (blob) device.syncState.media[ref.hash] = { ...blob, uploaded: true };
      }
    }
  }
  const reconciled = reconcileReplica({
    confirmedState: device.syncState.confirmedState,
    syncState: device.syncState,
    pullEntries: pullReply.entries,
    pushResults: pushReply.results,
    mediaMap: device.syncState.media,
  });
  device.state = reconciled.state;
  device.syncState = reconciled.syncState;
  return pushReply;
}

test('Scenario 1: simultaneous offline completion converges to one reward (both orders) + retries + preserves second photo', async () => {
  for (const order of ['AB', 'BA']) {
    const seed = rules.freshState();
    rules.saveEvent(seed, null, { title: '期末報告', details: '', important: true, due: '2026-12-20', days: 3 });
    const taskId = seed.events[0].id;
    const server = new AuthoritativeSyncStore(seed);
    const devA = makeDevice('dev-A', seed);
    const devB = makeDevice('dev-B', seed);

    const photoB = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
    const photoRefB = await hashDataUrl(photoB);
    devB.syncState.media[photoRefB.hash] = { dataUrl: photoB, ...photoRefB, uploaded: false };

    const opA = enqueueLocal(devA, createOp({
      deviceId: 'dev-A', kind: 'event.complete', entityId: taskId, baseRev: 1,
      payload: { completion: { at: '2026-12-19T10:00:00.000Z', day: '2026-12-19', due: '2026-12-20', place: 'q1', reward: 'food' }, photoRef: null },
    }));
    const opB = enqueueLocal(devB, createOp({
      deviceId: 'dev-B', kind: 'event.complete', entityId: taskId, baseRev: 1,
      payload: { completion: { at: '2026-12-19T10:02:00.000Z', day: '2026-12-19', due: '2026-12-20', place: 'q1', reward: 'food' }, photoRef: photoRefB },
    }));

    const [first, second] = order === 'AB' ? [devA, devB] : [devB, devA];
    syncDeviceWith(first, server);
    // Simulate duplicate retry of first op (idempotency check)
    const retry = server.push([order === 'AB' ? opA : opB]);
    assert.equal(retry.results[0].status, 'duplicate');

    syncDeviceWith(second, server);
    syncDeviceWith(first, server);

    assert.equal(rules.totals(devA.state).foods, 1);
    assert.equal(rules.totals(devB.state).foods, 1);
    assert.deepEqual(devA.state.events[0].completion, devB.state.events[0].completion);
    if (order === 'AB') {
      // Device B lost the race but its photo was preserved as a conflict/attachment prompt!
      assert.equal(devB.syncState.conflicts.length, 1);
      assert.equal(devB.syncState.conflicts[0].kind, 'duplicateCompletionPhoto');
      assert.equal(devB.syncState.conflicts[0].photoRef.hash, photoRefB.hash);
    } else {
      assert.equal(devA.state.events[0].photo, photoB);
      assert.equal(devB.state.events[0].photo, photoB);
    }
  }
});

test('Scenario 2: simultaneous offline reschedule detects conflict and resolves cleanly in both orders', () => {
  for (const order of ['AB', 'BA']) {
    const seed = rules.freshState();
    rules.saveEvent(seed, null, { title: '專案簡報', details: '', important: true, due: '2026-12-20', days: 3 });
    const taskId = seed.events[0].id;
    const server = new AuthoritativeSyncStore(seed);
    const devA = makeDevice('dev-A', seed);
    const devB = makeDevice('dev-B', seed);

    enqueueLocal(devA, createOp({
      deviceId: 'dev-A', kind: 'event.update', entityId: taskId, baseRev: 1,
      payload: { due: '2026-12-22', days: 3 },
    }));
    enqueueLocal(devB, createOp({
      deviceId: 'dev-B', kind: 'event.update', entityId: taskId, baseRev: 1,
      payload: { due: '2026-12-24', days: 3 },
    }));

    const [first, second] = order === 'AB' ? [devA, devB] : [devB, devA];
    syncDeviceWith(first, server);
    syncDeviceWith(second, server);

    assert.equal(second.syncState.conflicts.length, 1);
    const conflict = second.syncState.conflicts[0];
    assert.equal(conflict.kind, 'reschedule');
    const candidates = new Set([conflict.local.due, conflict.remote.due]);
    assert.deepEqual(candidates, new Set(['2026-12-22', '2026-12-24']));

    // User resolves conflict by picking 2026-12-24 with forceResolve at currentRev
    const resolution = createOp({
      deviceId: second.syncState.deviceId, kind: 'event.update', entityId: taskId, baseRev: conflict.currentRev,
      payload: { due: '2026-12-24', days: 3, forceResolve: true },
    });
    second.syncState.conflicts = [];
    enqueueLocal(second, resolution);
    syncDeviceWith(second, server);
    syncDeviceWith(first, server);

    assert.equal(devA.state.events[0].due, '2026-12-24');
    assert.equal(devB.state.events[0].due, '2026-12-24');
    assert.ok(devA.state.events[0].changes.length >= 1);
  }
});

test('Scenario 3: permanent delete tombstone blocks stale offline edits, and completed events reject delete', () => {
  const seed = rules.freshState();
  rules.saveEvent(seed, null, { title: '草稿事件', details: '', important: false, due: '', days: 3 });
  rules.saveEvent(seed, null, { title: '已完成保護', details: '', important: false, due: '', days: 3 });
  const [draftId, doneId] = seed.events.map(e => e.id);
  const server = new AuthoritativeSyncStore(seed);
  const devA = makeDevice('dev-A', seed);
  const devB = makeDevice('dev-B', seed);

  // A deletes draftId permanently; B offline renames draftId
  enqueueLocal(devA, createOp({ deviceId: 'dev-A', kind: 'event.delete', entityId: draftId, baseRev: 1 }));
  enqueueLocal(devB, createOp({ deviceId: 'dev-B', kind: 'event.update', entityId: draftId, baseRev: 1, payload: { title: '舊編輯' } }));

  syncDeviceWith(devA, server);
  syncDeviceWith(devB, server);

  assert.equal(devA.state.events.some(e => e.id === draftId), false);
  assert.equal(devB.state.events.some(e => e.id === draftId), false);
  assert.ok(devB.syncState.tombstones[draftId]);
  assert.ok(devB.syncState.notices.some(n => n.reason === 'deleted'));

  // Now A completes doneId; B tries to permanently delete doneId offline
  enqueueLocal(devA, createOp({
    deviceId: 'dev-A', kind: 'event.complete', entityId: doneId, baseRev: 1,
    payload: { completion: { at: '2026-12-19T12:00:00.000Z', day: '2026-12-19', due: '', place: 'q4', reward: 'food' } },
  }));
  enqueueLocal(devB, createOp({ deviceId: 'dev-B', kind: 'event.delete', entityId: doneId, baseRev: 1 }));
  syncDeviceWith(devA, server);
  syncDeviceWith(devB, server);

  assert.equal(devA.state.events.some(e => e.id === doneId && e.completion), true);
  assert.equal(devB.state.events.some(e => e.id === doneId && e.completion), true);
  assert.ok(devB.syncState.notices.some(n => n.reason === 'completedProtected'));
});

test('Scenario 4: simultaneous feeding of last acorn never produces negative inventory (both orders)', () => {
  for (const order of ['AB', 'BA']) {
    const seed = rules.freshState();
    rules.saveEvent(seed, null, { title: '完成得橡果', details: '', important: false, due: '', days: 3 });
    rules.completeEvent(seed, seed.events[0].id, null, new Date(2026, 11, 19));
    assert.equal(rules.totals(seed).foods, 1);

    const server = new AuthoritativeSyncStore(seed);
    const devA = makeDevice('dev-A', seed);
    const devB = makeDevice('dev-B', seed);

    const opA = enqueueLocal(devA, createOp({ deviceId: 'dev-A', kind: 'pet.feed' }));
    const opB = enqueueLocal(devB, createOp({ deviceId: 'dev-B', kind: 'pet.feed' }));

    const [first, second] = order === 'AB' ? [devA, devB] : [devB, devA];
    syncDeviceWith(first, server);
    // Replay retry of winning feed op
    assert.equal(server.push([order === 'AB' ? opA : opB]).results[0].status, 'duplicate');

    syncDeviceWith(second, server);
    syncDeviceWith(first, server);

    assert.equal(rules.totals(devA.state).foods, 0);
    assert.equal(rules.totals(devB.state).foods, 0);
    assert.equal(devA.state.pet.feeds, 1);
    assert.equal(devB.state.pet.feeds, 1);
    assert.ok(second.syncState.notices.some(n => n.reason === 'needFood'));
  }
});

test('Photo & text separation: SHA-256 content-addressed media deduplicates and keeps op payloads tiny', async () => {
  const samplePhoto = 'data:image/jpeg;base64,' + 'A'.repeat(20000);
  const seed = rules.freshState();
  rules.saveEvent(seed, null, { title: '附照事件', details: '', important: false, due: '', days: 3 });
  rules.completeEvent(seed, seed.events[0].id, samplePhoto, new Date(2026, 11, 19));
  seed.pet.portrait = { source: 'local', image: samplePhoto };

  const mediaStore = {};
  const ops = await buildBootstrapOps(seed, 'dev-1', mediaStore);
  // Same image used in task photo & pet portrait deduplicates to 1 SHA-256 entry!
  assert.equal(Object.keys(mediaStore).length, 1);
  // Every serialized op is tiny (no inline base64 blob!)
  for (const op of ops) {
    assert.ok(JSON.stringify(op).length < 800, 'Op payload must not inline large photo base64');
  }
  const server = new AuthoritativeSyncStore(rules.freshState());
  for (const [hash, rec] of Object.entries(mediaStore)) server.putMedia(hash, rec);
  const pushed = server.push(ops);
  assert.ok(pushed.results.every(r => r.status === 'accepted'));
  assert.equal(server.state.events[0].photo, samplePhoto);
  assert.equal(server.state.pet.portrait.image, samplePhoto);
});

test('Tombstone GC prunes expired tombstones only when outbox is empty and resetSyncAfterRestore preserves device config', () => {
  const s = freshSyncState('dev-gc');
  s.config = { mode: 'custom', endpoint: 'http://127.0.0.1:4173', anonKey: '', account: 'main', email: '' };
  s.tombstones = {
    old: { deletedAt: '2026-01-01T00:00:00.000Z', rev: 2, opId: 'op-old' },
    recent: { deletedAt: '2026-12-10T00:00:00.000Z', rev: 2, opId: 'op-new' },
  };
  s.outbox.push(createOp({ deviceId: 'dev-gc', kind: 'pet.feed' }));
  // Must NOT prune while outbox is non-empty
  assert.equal(pruneTombstones(s, 90, new Date('2026-12-19T00:00:00.000Z')), 0);
  assert.ok(s.tombstones.old);
  s.outbox = [];
  assert.equal(pruneTombstones(s, 90, new Date('2026-12-19T00:00:00.000Z')), 1);
  assert.equal(s.tombstones.old, undefined);
  assert.ok(s.tombstones.recent);

  s.cursor = 42;
  s.conflicts = [{ id: 'c1' }];
  const reset = resetSyncAfterRestore(s);
  assert.equal(reset.cursor, 0);
  assert.deepEqual(reset.outbox, []);
  assert.deepEqual(reset.conflicts, []);
  assert.equal(reset.deviceId, 'dev-gc');
  assert.equal(reset.config.account, 'main');
});
