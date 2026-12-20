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
      const wdMap = { '日': 0, '天': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6 };
      const nw = norm.match(/^下(?:週|周|禮拜|礼拜)([一二三四五六日天])$/);
      if (nw) { due = nextWeekday(today, wdMap[nw[1]]); continue; }
      if (lower === 'next-mon') { due = nextWeekday(today, 1); continue; }

      const rel = lower.match(/^\+?(\d{1,3})(?:d|day|days|天後|天后|天)$/);
      if (rel && (lower.startsWith('+') || /(?:天後|天后)$/.test(norm))) {
        due = shiftDate(today, Number(rel[1]));
        continue;
      }

      if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(norm)) {
        const [y, m, d] = norm.split(/[-/]/).map(n => String(Number(n)).padStart(2, '0'));
        const iso = y.padStart(4, '0') + '-' + m + '-' + d;
        if (validCalendarDate(iso)) { due = iso; continue; }
      }

      const md = norm.match(/^(\d{1,2})(?:\/|月)(\d{1,2})[日號号]?$/);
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

/**
 * Offline smart natural-language parser used both standalone and as a zero-failure
 * graceful fallback whenever Gemini is unavailable, rate-limited, or times out.
 */
export function smartLocalParse(raw, today, language = 'zh-Hant') {
  const spaced = String(raw ?? '').trim()
    // Insert spaces around inline date expressions without whitespace (e.g. "12/21記得上課")
    .replace(/(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}\/\d{1,2}|\d{1,2}月\d{1,2}[日號号]?|下(?:週|周|禮拜|礼拜)[一二三四五六日天]|\d{1,3}天[後后])/g, ' $1 ')
    .replace(/\s+/g, ' ').trim();
  const base = parseQuickInput(spaced, today);
  if (!base) return null;

  let { title, details, important, due, days, tags, repeat } = base;
  const fullText = title;

  // Split natural clause into concise title + details when user wrote a longer sentence
  if (title.length > 14 && /[，,；;：:]/.test(title)) {
    const idx = title.search(/[，,；;：:]/);
    if (idx >= 4) {
      details = title.slice(idx + 1).trim();
      title = title.slice(0, idx).trim();
    }
  }

  const urgentCue = /(考試|小考|期末|期中|報告|簡報|繳交|截止|面試|上課|開會|會議|看診|看醫生|繳費|重要|緊急|必做|exam|quiz|report|submit|deadline|interview|class|meeting|doctor|urgent|important)/i;
  if (!important && urgentCue.test(fullText)) {
    important = true;
    if (!due) due = today;
  }

  if (tags.length === 0) {
    const en = language === 'en';
    const inferred = [];
    if (/(考試|小考|期末|期中|報告|簡報|作業|上課|課|論文|exam|quiz|report|class|homework|paper|study)/i.test(fullText)) inferred.push(en ? 'school' : '課業');
    if (/(開會|會議|面試|簡報|專案|工作|客戶|meeting|interview|project|work)/i.test(fullText)) inferred.push(en ? 'work' : '工作');
    if (/(採買|買|繳費|寄信|整理|洗衣|打掃|buy|shop|bill|mail|errand)/i.test(fullText)) inferred.push(en ? 'life' : '生活');
    if (/(看診|看醫生|牙醫|運動|健身|藥|doctor|dentist|gym|health)/i.test(fullText)) inferred.push(en ? 'health' : '健康');
    tags = inferred.slice(0, 2);
  }

  if (due && dayNumber(due) - dayNumber(today) <= 1) days = Math.min(days, 2);
  const reason = language === 'en'
    ? (important ? 'Detected key task cues and deadline automatically.' : 'Parsed deadline and category locally.')
    : (important ? '已依日期與關鍵字自動辨識為重要事件。' : '已依語句自動整理日期與標籤。');

  return {
    title: title.slice(0, 120),
    details: details.slice(0, 1000),
    important,
    due,
    days,
    tags,
    tagText: tags.join(', '),
    repeat,
    reason,
  };
}
