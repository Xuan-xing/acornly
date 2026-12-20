import test from 'node:test';
import assert from 'node:assert/strict';
import * as rules from '../src/domain.js';
import { readBackup, serializeBackup } from '../src/repository.js';
import { parseQuickInput, smartLocalParse } from '../src/quick-parse.js';

test('Quick Capture parses bilingual shorthand: tags, dates, importance, and recurrence', () => {
  const today = '2026-12-19';
  const a = parseQuickInput('微積分小考 #課業 #數學 明天 ! @每週', today);
  assert.equal(a.title, '微積分小考');
  assert.equal(a.important, true);
  assert.equal(a.due, '2026-12-20');
  assert.deepEqual(a.tags, ['課業', '數學']);
  assert.equal(a.repeat, 'weekly');

  const b = parseQuickInput('Submit proposal! +5d #Work @monthly', today);
  assert.equal(b.title, 'Submit proposal');
  assert.equal(b.important, true);
  assert.equal(b.due, '2026-12-24');
  assert.deepEqual(b.tags, ['Work']);
  assert.equal(b.repeat, 'monthly');

  // Important without date defaults safely to today
  const c = parseQuickInput('急件回信 !', today);
  assert.equal(c.important, true);
  assert.equal(c.due, today);

  // MM/DD wraps to next year if already passed
  const d = parseQuickInput('報稅 01/15', today);
  assert.equal(d.due, '2027-01-15');

  // Empty or token-only input returns null
  assert.equal(parseQuickInput('   ', today), null);
  assert.equal(parseQuickInput('#tag !', today), null);
});

test('Recurring task rules clamp month-end dates, preserve v3 backup compatibility, and spawn next occurrence', async () => {
  assert.equal(rules.nextRepeatDue('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(rules.nextRepeatDue('2024-01-31', 'monthly'), '2024-02-29');
  assert.equal(rules.nextRepeatDue('2026-12-19', 'daily'), '2026-12-20');
  assert.equal(rules.nextRepeatDue('2026-12-19', 'weekly'), '2026-12-26');
  assert.equal(rules.nextRepeatDue('2026-12-19', 'biweekly'), '2027-01-02');

  const state = rules.freshState();
  // Recurring task requires a due date
  assert.throws(() => rules.saveEvent(state, null, {
    title: '週報', details: '', important: false, due: '', days: 3, repeat: 'weekly',
  }), /needDate/);

  rules.saveEvent(state, null, {
    title: '每週讀書會', details: '帶筆記', important: true, due: '2026-12-20', days: 3, tagText: '課業', repeat: 'weekly',
  });
  const first = state.events[0];
  assert.equal(first.repeat, 'weekly');

  // Non-recurring event keeps exact 12 v3 keys (no repeat key attached)
  rules.saveEvent(state, null, { title: '普通事件', details: '', important: false, due: '', days: 3, repeat: 'none' });
  assert.equal(Object.hasOwn(state.events[1], 'repeat'), false);

  // Complete recurring task -> spawns next week occurrence cleanly
  const reward = rules.completeEvent(state, first.id, null, new Date(2026, 11, 19, 12, 0));
  assert.equal(reward, 'food');
  const spawned = rules.spawnNextOccurrence(state, first, new Date(2026, 11, 19, 12, 0));
  assert.equal(spawned.title, '每週讀書會');
  assert.equal(spawned.due, '2026-12-27');
  assert.equal(spawned.repeat, 'weekly');
  assert.deepEqual(spawned.tags, ['課業']);
  assert.equal(spawned.completion, null);

  // Full backup round-trip validates cleanly with mixed recurring and non-recurring tasks
  const blob = serializeBackup(state);
  const parsed = readBackup(await blob.text());
  assert.deepEqual(parsed, state);
});

test('smartLocalParse handles natural dates (12/21, 12月21日, 下週三), importance cues, and tags offline', () => {
  const a = smartLocalParse('12/21 記得上課', '2026-12-20');
  assert.equal(a.title, '記得上課');
  assert.equal(a.due, '2026-12-21');
  assert.equal(a.important, true);
  assert.deepEqual(a.tags, ['課業']);

  const b = smartLocalParse('12月25日交期末報告，記得順便錄製三分鐘介紹影片', '2026-12-20');
  assert.equal(b.due, '2026-12-25');
  assert.equal(b.important, true);
  assert.ok(b.details.includes('錄製三分鐘介紹影片'));
});
