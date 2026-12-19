import test from 'node:test';
import assert from 'node:assert/strict';
import * as app from '../src/domain.js';
import { readBackup, serializeBackup } from '../src/repository.js';
import { parseSuggestion, providers } from '../src/ai.js';
import { calendarFile, reminderDay, reminderFile } from '../src/calendar.js';
import { cropBounds, defaultCrop } from '../src/photo.js';

function event(state, fields = {}) {
  app.saveEvent(state, null, { title: 'Write a report', details: '', important: false, due: '', days: 3, ...fields });
  return state.events.at(-1);
}

test('all four quadrants, the deadline day, and separate overdue placement', () => {
  const today = '2026-12-13';
  const task = { due: '2026-12-16', days: 3, important: true };
  assert.equal(app.placement(task, today), 'q1');
  assert.equal(app.placement({ ...task, due: '2026-12-17' }, today), 'q2');
  assert.equal(app.placement({ ...task, important: false }, today), 'q3');
  assert.equal(app.placement({ ...task, important: false, due: '' }, today), 'q4');
  assert.equal(app.placement({ ...task, due: today, days: 0 }, today), 'q1');
  assert.equal(app.placement(task, '2026-12-17'), 'overdue');
});

test('calendar-day comparison is independent of daylight saving and validates dates', () => {
  assert.equal(app.dayNumber('2026-03-09') - app.dayNumber('2026-03-08'), 1);
  assert.equal(app.dayNumber('2026-11-02') - app.dayNumber('2026-11-01'), 1);
  assert.equal(app.dayNumber('2024-03-01') - app.dayNumber('2024-02-29'), 1);
  assert.ok(Number.isNaN(app.dayNumber('2026-02-29')));
  assert.ok(Number.isNaN(app.dayNumber('2026-04-31')));
  assert.ok(Number.isNaN(app.dayNumber('0000-01-01')));
});

test('important tasks require a date and edits record date/threshold changes', () => {
  const state = app.freshState();
  assert.throws(() => event(state, { important: true }), /needDate/);
  assert.throws(() => event(state, { days: 1.5 }), /badDays/);
  const task = event(state, { important: true, due: '2026-12-20' });
  app.saveEvent(state, task.id, { ...task, due: '2026-12-15', days: 5 });
  assert.equal(task.changes.length, 1);
  assert.equal(task.changes[0].oldDue, '2026-12-20');
  assert.equal(task.changes[0].oldDays, 3);
  assert.equal(app.placement(task, '2026-12-13'), 'q1');
});

test('completion is idempotent and freezes reward and placement', () => {
  const state = app.freshState();
  const task = event(state, { due: '2026-12-13' });
  const at = new Date(2026, 11, 13, 23, 59, 59);
  assert.equal(app.completeEvent(state, task.id, null, at), 'food');
  assert.equal(app.completeEvent(state, task.id, null), null);
  app.saveEvent(state, task.id, { ...task, due: '2026-12-12', important: true });
  assert.equal(task.completion.due, '2026-12-13');
  assert.equal(task.completion.place, 'q3');
  assert.equal(app.totals(state).foods, 1);
  assert.throws(() => app.moveToTrash(state, task.id), /missingEvent/);
});

test('weekly history uses the Monday boundary and the saved completion day and reward', () => {
  const state = app.freshState();
  const sunday = event(state, { due: '2027-01-03' });
  const monday = event(state, { due: '2027-01-03' });
  const undated = event(state);
  app.completeEvent(state, sunday.id, null, new Date(2027, 0, 3, 23, 59));
  app.completeEvent(state, monday.id, null, new Date(2027, 0, 4, 0, 1));
  app.completeEvent(state, undated.id, null, new Date(2027, 0, 4, 9));
  const before = app.totals(state);
  app.saveEvent(state, sunday.id, { ...sunday, due: '2027-01-01' });
  const thisWeek = app.weekBounds('2027-01-04');
  const lastWeek = app.weekBounds('2027-01-04', 1);
  assert.deepEqual(thisWeek, { start: '2027-01-04', end: '2027-01-10' });
  assert.deepEqual(lastWeek, { start: '2026-12-28', end: '2027-01-03' });
  assert.deepEqual(app.weekBounds('2027-01-03'), lastWeek);
  const savedThisWeek = app.completedHistory(state.events, thisWeek);
  const savedLastWeek = app.completedHistory(state.events, lastWeek);
  assert.deepEqual(savedThisWeek, [undated, monday]);
  assert.deepEqual(savedLastWeek, [sunday]);
  const thisStats = app.completionStats(savedThisWeek);
  const lastStats = app.completionStats(savedLastWeek);
  assert.deepEqual([thisStats.onTime, thisStats.late, thisStats.undated], [0, 1, 1]);
  assert.deepEqual([lastStats.onTime, lastStats.late, lastStats.undated], [1, 0, 0]);
  assert.deepEqual(app.totals(state), before);
});

test('late fragments exchange once and feeding spends food to unlock outfits', () => {
  const state = app.freshState();
  const at = new Date(2026, 11, 13);
  for (let i = 0; i < 5; i++) {
    const task = event(state, { due: '2026-12-12' });
    assert.equal(app.completeEvent(state, task.id, null, at), 'fragment');
  }
  assert.equal(app.totals(state).pieces, 5);
  app.exchangeFood(state);
  assert.throws(() => app.exchangeFood(state), /needFragments/);
  assert.throws(() => app.changeOutfit(state, 'bow'), /locked/);
  for (let i = 0; i < 2; i++) app.completeEvent(state, event(state).id, null, at);
  for (let i = 0; i < 3; i++) app.feedPet(state);
  assert.equal(app.totals(state).level, 2);
  assert.equal(app.totals(state).foods, 0);
  assert.throws(() => app.feedPet(state), /needFood/);
  app.changeOutfit(state, 'bow');
  assert.equal(state.pet.outfit, 'bow');
});

test('trash supports restore, per-item delete and clearing without deleting active tasks', () => {
  const state = app.freshState();
  const a = event(state), b = event(state), c = event(state);
  app.moveToTrash(state, a.id);
  app.moveToTrash(state, b.id);
  app.restoreEvent(state, a.id);
  app.emptyTrash(state, b.id);
  app.moveToTrash(state, c.id);
  app.emptyTrash(state);
  assert.deepEqual(state.events, [a]);
});

test('versioned backup round-trips and rejects duplicate IDs, bad rewards, image types and oversize', async () => {
  const state = app.freshState();
  app.completeEvent(state, event(state).id, null);
  const blob = serializeBackup(state);
  assert.deepEqual(readBackup(await blob.text()), state);
  assert.throws(() => readBackup('not JSON'), /invalidBackup/);
  assert.throws(() => app.validateBackup({ ...state, schemaVersion: 999 }), /unsupportedVersion/);
  assert.throws(() => app.validateBackup({ ...state, events: [...state.events, state.events[0]] }), /invalidBackup/);
  const change = structuredClone(state);
  change.events[0].completion.reward = 'fragment';
  assert.throws(() => app.validateBackup(change), /invalidBackup/);
  change.events[0].completion.reward = 'food';
  change.events[0].photo = 'data:image/svg+xml,<svg />';
  assert.throws(() => app.validateBackup(change), /invalidBackup/);
  assert.throws(() => serializeBackup('x'.repeat(app.MAX_BACKUP_BYTES)), /storageLimit/);
});

test('v1 backups preserve event, growth, language and accessory data when upgraded', () => {
  const old = app.freshState();
  for (let index = 0; index < 3; index++) app.completeEvent(old, event(old).id, null);
  for (let index = 0; index < 3; index++) app.feedPet(old);
  old.schemaVersion = 1;
  old.pet = { feeds: 3, exchanges: 0, outfit: 'bow' };
  old.language = 'en';
  for (const item of old.events) delete item.tags;
  const newer = readBackup(JSON.stringify(old));
  assert.equal(newer.schemaVersion, 3);
  assert.deepEqual(newer.events, old.events.map(item => ({ ...item, tags: [] })));
  assert.equal(newer.language, 'en');
  assert.deepEqual(newer.pet, { ...app.defaultLook(), ...old.pet });
  assert.equal(app.totals(newer).level, 2);
  assert.doesNotThrow(() => app.validateBackup(newer));
});

test('RC1 v2 backups retain custom pet, completions, and inventory and add empty tags', () => {
  const old = app.freshState();
  app.completeEvent(old, event(old).id, null);
  app.customizePet(old, { ...app.defaultLook(), name: 'Miso', fur: 'peach' });
  old.schemaVersion = 2;
  delete old.events[0].tags;
  const updated = readBackup(JSON.stringify(old));
  assert.equal(updated.schemaVersion, 3);
  assert.deepEqual(updated.pet, old.pet);
  assert.deepEqual(updated.events[0], { ...old.events[0], tags: [] });
  assert.deepEqual(app.totals(updated), app.totals(old));
  assert.equal(old.events[0].tags, undefined);
});

test('tag parsing, full-width search and priority respect due day and open state', () => {
  const state = app.freshState();
  const today = '2026-12-13';
  const task = event(state, { title: 'REPORT', details: 'Final project', due: today, tagText: '課業, ABC，ａｂｃ、報告' });
  const late = event(state, { title: 'Late paper', due: '2026-12-12', tagText: '課業' });
  event(state, { due: '2026-12-14', tagText: '課業' });
  assert.deepEqual(task.tags, ['課業', 'ABC', '報告']);
  assert.deepEqual(app.boardTasks(state.events, today).priority, [late, task]);
  assert.deepEqual(app.boardTasks(state.events, today, { search: 'ｒｅｐｏｒｔ final', tag: '課業' }).priority, [task]);
  app.moveToTrash(state, late.id);
  assert.deepEqual(app.boardTasks(state.events, today).priority, [task]);
  app.restoreEvent(state, late.id);
  app.completeEvent(state, task.id, null);
  assert.deepEqual(app.boardTasks(state.events, today).priority, [late]);
  assert.throws(() => app.readTags('1,2,3,4,5,6'), /invalidTags/);
  assert.throws(() => app.readTags('a'.repeat(21)), /invalidTags/);
  const bad = structuredClone(state);
  bad.events[0].tags = ['ABC', 'ａｂｃ'];
  assert.throws(() => app.validateBackup(bad), /invalidBackup/);
});

test('crop geometry stays square and reaches both sides on landscape and portrait photos', () => {
  assert.deepEqual(cropBounds(800, 400, defaultCrop()), { left: 200, top: 0, edge: 400 });
  assert.deepEqual(cropBounds(800, 400, { x: 100, y: 100, zoom: 200 }), { left: 600, top: 200, edge: 200 });
  assert.deepEqual(cropBounds(400, 800, { x: 0, y: 100, zoom: 100 }), { left: 0, top: 400, edge: 400 });
});

test('customization validates inputs and resetting the look preserves growth and food', () => {
  const state = app.freshState();
  assert.throws(() => app.customizePet(state, { ...app.defaultLook(), outfit: 'star' }), /locked/);
  assert.throws(() => app.customizePet(state, { ...app.defaultLook(), name: 'line\nbreak' }), /petNameError/);
  assert.throws(() => app.customizePet(state, { ...app.defaultLook(), portrait: { source: 'local', image: null } }), /petLookError/);
  for (let index = 0; index < 4; index++) app.completeEvent(state, event(state).id, null);
  for (let index = 0; index < 3; index++) app.feedPet(state);
  const points = app.totals(state);
  app.customizePet(state, { ...app.defaultLook(), name: '  Miso  ', fur: 'slate', face: 'sleepy', outfit: 'bow' });
  assert.equal(state.pet.name, 'Miso');
  assert.equal(state.pet.outfit, 'bow');
  app.customizePet(state, app.defaultLook());
  assert.deepEqual(app.totals(state), points);
});

test('calendar export is all-day and folds escaped Unicode and line breaks', () => {
  const ics = calendarFile({ ...event(app.freshState(), { due: '2026-12-31' }),
    title: '日'.repeat(30) + ', report; next\nEND:VEVENT' }, new Date('2026-12-13T10:11:12Z'));
  assert.match(ics, /\r\nDTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101\r\n/);
  assert.match(ics.replace(/\r\n /g, ''), /SUMMARY:日+\\, report\\; next\\nEND:VEVENT\r\n/);
  assert.equal(ics.split('\r\n').filter(line => line === 'END:VEVENT').length, 1);
  assert.ok(ics.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
});

test('urgency reminder follows the saved calendar date, threshold and selected wall-clock time', () => {
  const task = event(app.freshState(), { due: '2027-01-01', days: 3, title: 'Report, draft' });
  assert.equal(reminderDay(task), '2026-12-29');
  assert.equal(reminderDay({ ...task, days: 0 }), '2027-01-01');
  assert.equal(reminderDay({ ...task, due: '2026-03-01', days: 1 }), '2026-02-28');
  assert.equal(reminderDay({ ...task, due: '2024-03-01', days: 1 }), '2024-02-29');
  assert.equal(reminderDay({ ...task, due: '0001-01-01', days: 1 }), null);
  assert.equal(reminderDay({ ...task, due: '' }), null);
  const ics = reminderFile(task, '08:15');
  assert.match(ics, /\r\nDTSTART:20261229T081500\r\n/);
  assert.match(ics, /\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:PT0M\r\nDESCRIPTION:Report\\, draft\r\nEND:VALARM\r\n/);
  assert.ok(ics.includes('UID:' + task.id + '-urgent@task-bunny.local'));
  assert.ok(calendarFile(task).includes('UID:' + task.id + '@task-bunny.local'));
  assert.throws(() => reminderFile(task, '24:00'), /calendarDate/);
});

test('AI validation and demo require neither credentials nor a network', async () => {
  const result = { important: true, days: 3, reason: 'Deadline approaching.' };
  assert.deepEqual(parseSuggestion(JSON.stringify(result)), result);
  assert.throws(() => parseSuggestion('{"important":"yes","days":3}'), /aiFormat/);
  assert.throws(() => parseSuggestion(JSON.stringify({ ...result, days: -1 })), /aiFormat/);
  assert.equal((await providers.demo({ due: '2026-12-15', language: 'en' })).days, 3);
  await assert.rejects(providers.gemini({}), /aiNoKey/);
});

test('Gemini adapter requests only the task fields and handles response and abort errors', async context => {
  const signal = new AbortController().signal;
  const input = { apiKey: 'placeholder', model: 'gemini-test', title: 'Public task',
    due: '2026-12-20', today: '2026-12-13', language: 'en', signal, photo: 'private', details: 'private' };
  const answer = { important: true, days: 2, reason: 'Approaching deadline' };
  const fetchMock = context.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    assert.equal(endpoint, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent');
    assert.equal(options.headers['x-goog-api-key'], 'placeholder');
    const sent = JSON.parse(options.body);
    assert.deepEqual(JSON.parse(sent.contents[0].parts[0].text), {
      title: input.title, due: input.due, today: input.today, language: input.language,
    });
    assert.equal(options.signal, signal);
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }) };
  });
  assert.deepEqual(await providers.gemini(input), answer);
  fetchMock.mock.mockImplementation(async () => ({ ok: false }));
  await assert.rejects(providers.gemini(input), /aiNetwork/);
  fetchMock.mock.mockImplementation(async () => { throw new Error('fetch failed'); });
  await assert.rejects(providers.gemini({ ...input, signal: AbortSignal.abort() }), /aiTimeout/);
  await assert.rejects(providers.gemini({ ...input, model: '../../invalid' }), /aiModel/);
});
