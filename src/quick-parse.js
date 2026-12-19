import { dayNumber, DAY_MS, MAX_TAGS, MAX_TAG_LENGTH, tagKey } from './domain.js';

function shiftDate(baseDay, delta) {
  return new Date((dayNumber(baseDay) + delta) * DAY_MS).toISOString().slice(0, 10);
}

function nextWeekday(baseDay, targetDow) {
  const num = dayNumber(baseDay);
  const current = new Date(num * DAY_MS).getUTCDay();
  const offset = ((targetDow - current + 7) % 7) || 7;
  return shiftDate(baseDay, offset);
}

function validCalendarDate(isoDate) {
  return Number.isFinite(dayNumber(isoDate));
}

/**
 * Parses natural bilingual quick-capture input into structured task fields.
 * Supported tokens (anywhere in the string):
 *  - Tags: `#課業`, `#design` (up to 5 unique tags)
 *  - Importance: `!`, `！`, `!imp`, `重要` (standalone token)
 *  - Dates: `今天`/`today`, `明天`/`tomorrow`/`tmr`, `後天`, `+3天`/`+3d`,
 *           `下週一`/`下周一`/`next-mon`, `YYYY-MM-DD`, `MM/DD`
 *  - Recurrence: `@每天`/`@daily`, `@每週`/`@每周`/`@weekly`, `@每兩週`/`@biweekly`, `@每月`/`@monthly`
 */
export function parseQuickInput(raw, today) {
  const input = String(raw ?? '').trim();
  if (!input) return null;

  const tokens = input.split(/\s+/);
  const titleParts = [];
  const tags = [];
  const seenTags = new Set();
  let important = false;
  let due = '';
  let repeat = 'none';

  const year = Number(today.slice(0, 4));
  const todayNum = dayNumber(today);

  for (const token of tokens) {
    const norm = token.normalize('NFKC');
    const lower = norm.toLowerCase();

    // 1. Tag token: #label
    if (norm.startsWith('#') && norm.length > 1) {
      const label = norm.slice(1).replace(/[,，、]/g, '').trim();
      const k = tagKey(label);
      if (label && label.length <= MAX_TAG_LENGTH && !seenTags.has(k) && tags.length < MAX_TAGS) {
        seenTags.add(k);
        tags.push(label);
        continue;
      }
    }

    // 2. Importance token
    if (norm === '!' || norm === '!imp' || lower === '!important' || norm === '重要') {
      important = true;
      continue;
    }

    // 3. Recurrence token
    if (lower === '@daily' || norm === '@每天' || norm === '@每日') { repeat = 'daily'; continue; }
    if (lower === '@weekly' || norm === '@每週' || norm === '@每周') { repeat = 'weekly'; continue; }
    if (lower === '@biweekly' || norm === '@每兩週' || norm === '@每两周') { repeat = 'biweekly'; continue; }
    if (lower === '@monthly' || norm === '@每月') { repeat = 'monthly'; continue; }

    // 4. Date tokens (only capture first explicit date token)
    if (!due) {
      if (lower === 'today' || norm === '今天' || norm === '今日') { due = today; continue; }
      if (lower === 'tomorrow' || lower === 'tmr' || norm === '明天' || norm === '明日') { due = shiftDate(today, 1); continue; }
      if (norm === '後天' || norm === '后天') { due = shiftDate(today, 2); continue; }
      if (norm === '下週一' || norm === '下周一' || lower === 'next-mon') { due = nextWeekday(today, 1); continue; }

      const rel = lower.match(/^\+(\d{1,3})(?:d|day|days|天)$/);
      if (rel) {
        due = shiftDate(today, Number(rel[1]));
        continue;
      }

      if (/^\d{4}-\d{2}-\d{2}$/.test(norm) && validCalendarDate(norm)) {
        due = norm;
        continue;
      }

      const md = norm.match(/^(\d{1,2})\/(\d{1,2})$/);
      if (md) {
        const m = String(Number(md[1])).padStart(2, '0');
        const d = String(Number(md[2])).padStart(2, '0');
        let candidate = year + '-' + m + '-' + d;
        if (validCalendarDate(candidate)) {
          if (dayNumber(candidate) < todayNum) {
            const nextYr = (year + 1) + '-' + m + '-' + d;
            if (validCalendarDate(nextYr)) candidate = nextYr;
          }
          due = candidate;
          continue;
        }
      }
    }

    // Trailing `!` attached to a word like `交報告!`
    if (norm.endsWith('!') && norm.length > 1) {
      important = true;
      titleParts.push(token.slice(0, -1));
      continue;
    }

    titleParts.push(token);
  }

  const title = titleParts.join(' ').trim();
  if (!title) return null;

  // Important or recurring tasks require a due date: smartly default to today so 1-Enter works cleanly
  if ((important || repeat !== 'none') && !due) {
    due = today;
  }

  return {
    title: title.slice(0, 120),
    details: '',
    important,
    due,
    days: 3,
    tagText: tags.join(', '),
    tags,
    repeat,
  };
}
