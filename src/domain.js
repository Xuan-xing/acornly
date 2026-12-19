export const VERSION = 3;
export const DAY_MS = 86_400_000;
export const MAX_PHOTO_BYTES = 400_000;
export const MAX_BACKUP_BYTES = 16 * 1024 * 1024;
export const quadrants = ['q1', 'q2', 'q3', 'q4'];
export const repeatRules = ['none', 'daily', 'weekly', 'biweekly', 'monthly'];
export const styles = { plain: 1, bow: 2, star: 3 };
export const furColors = ['cream', 'peach', 'slate'];
export const faces = ['happy', 'curious', 'sleepy'];
export const MAX_TAGS = 5;
export const MAX_TAG_LENGTH = 20;
export const defaultLook = () => ({ name: '', fur: 'cream', face: 'happy', portrait: null, outfit: 'plain' });

export function localDate(now = new Date()) {
  return [String(now.getFullYear()).padStart(4, '0'), String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')].join('-');
}

export function dayNumber(value) {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) return NaN;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value ? +date / DAY_MS : NaN;
}

export function weekBounds(today, weeksAgo = 0) {
  const day = dayNumber(today);
  const weekday = new Date(day * DAY_MS).getUTCDay();
  const monday = day - (weekday + 6) % 7 - weeksAgo * 7;
  const format = index => new Date(index * DAY_MS).toISOString().slice(0, 10);
  return {
    start: format(Math.max(monday, dayNumber('0001-01-01'))),
    end: format(Math.min(monday + 6, dayNumber('9999-12-31'))),
  };
}

export function completedHistory(events, week) {
  return events.filter(({ completion }) => completion &&
    (!week || (completion.day >= week.start && completion.day <= week.end)))
    .sort((a, b) => b.completion.at.localeCompare(a.completion.at));
}

export function placement(event, today = localDate()) {
  const remaining = event.due ? dayNumber(event.due) - dayNumber(today) : Infinity;
  if (remaining < 0) return 'overdue';
  if (remaining <= event.days) return event.important ? 'q1' : 'q3';
  return event.important ? 'q2' : 'q4';
}

export const tagKey = value => value.normalize('NFKC').toLowerCase();

export function readTags(input) {
  const tags = [];
  const seen = new Set();
  for (const token of input.split(/[,，、]/)) {
    const label = token.trim();
    const key = tagKey(label);
    if (!key || seen.has(key)) continue;
    check(label.length <= MAX_TAG_LENGTH && !/[\u0000-\u001f\u007f]/.test(label), 'invalidTags');
    seen.add(key);
    tags.push(label);
  }
  check(tags.length <= MAX_TAGS, 'invalidTags');
  return tags;
}

export function boardTasks(events, today, { search = '', tag = '' } = {}) {
  const terms = tagKey(search).trim().split(/\s+/).filter(Boolean);
  const open = events.filter(event => !event.completion && !event.trashedAt);
  const matches = open.filter(event => {
    if (tag && !event.tags.some(label => tagKey(label) === tag)) return false;
    const fields = [event.title, event.details, ...event.tags].map(tagKey);
    return terms.every(term => fields.some(field => field.includes(term)));
  });
  matches.sort((a, b) => (a.due || '9999-12-31').localeCompare(b.due || '9999-12-31') ||
    Number(b.important) - Number(a.important) || a.createdAt.localeCompare(b.createdAt));
  return { open, matches, priority: matches.filter(event => event.due && event.due <= today) };
}

export function freshState() {
  return { schemaVersion: VERSION, events: [], pet: { exchanges: 0, feeds: 0, ...defaultLook() }, language: null };
}

export function completionStats(events) {
  let full = 0, fragments = 0, onTime = 0, late = 0, undated = 0;
  const distribution = { q1: 0, q2: 0, q3: 0, q4: 0, overdue: 0 };
  for (const { completion } of events) {
    if (!completion) continue;
    distribution[completion.place]++;
    if (completion.reward === 'fragment') { fragments++; late++; }
    else { full++; if (completion.due) onTime++; else undated++; }
  }
  return { onTime, late, undated, full, fragments, distribution };
}

export function totals(state) {
  const completed = completionStats(state.events);
  const { exchanges, feeds } = state.pet;
  return {
    ...completed,
    foods: completed.full + exchanges - feeds, pieces: completed.fragments - exchanges * 5,
    experienced: feeds % 3, level: 1 + Math.floor(feeds / 3),
  };
}

const check = (condition, code = 'invalidBackup') => {
  if (!condition) throw new Error(code);
};
const bounded = (value, limit) => typeof value === 'string' && value.length <= limit;
const count = (value, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const dateOrEmpty = value => value === '' || Number.isFinite(dayNumber(value));
const idOk = value => bounded(value, 36) && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) => object(value) && Object.keys(value).length === allowed.length &&
  allowed.every(key => Object.hasOwn(value, key));

export function readEventFields(input) {
  const title = input.title.trim();
  const details = input.details.trim();
  check(title && bounded(title, 120) && bounded(details, 1000), 'titleError');
  check(dateOrEmpty(input.due), 'badDate');
  const repeat = input.repeat && input.repeat !== 'none' ? input.repeat : null;
  check(repeat === null || (repeatRules.includes(repeat) && repeat !== 'none'), 'invalidBackup');
  check(!((input.important || repeat) && !input.due), 'needDate');
  check(count(input.days, 365), 'badDays');
  const out = { title, details, important: Boolean(input.important), due: input.due, days: input.days,
    tags: readTags(input.tagText ?? '') };
  if (repeat) out.repeat = repeat;
  return out;
}

export function nextRepeatDue(due, repeat) {
  if (!due || !repeat || repeat === 'none') return '';
  const num = dayNumber(due);
  if (!Number.isFinite(num)) return '';
  if (repeat === 'daily') return new Date((num + 1) * DAY_MS).toISOString().slice(0, 10);
  if (repeat === 'weekly') return new Date((num + 7) * DAY_MS).toISOString().slice(0, 10);
  if (repeat === 'biweekly') return new Date((num + 14) * DAY_MS).toISOString().slice(0, 10);
  if (repeat === 'monthly') {
    const [y, m, d] = due.split('-').map(Number);
    const nextMonthIndex = (m - 1) + 1;
    const ny = y + Math.floor(nextMonthIndex / 12);
    const nm = (nextMonthIndex % 12) + 1;
    const lastDay = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
    const clampedDay = Math.min(d, lastDay);
    return String(ny).padStart(4, '0') + '-' + String(nm).padStart(2, '0') + '-' + String(clampedDay).padStart(2, '0');
  }
  return '';
}

export function spawnNextOccurrence(state, completedEvent, now = new Date()) {
  if (!completedEvent?.repeat || !completedEvent.due) return null;
  const nextDue = nextRepeatDue(completedEvent.due, completedEvent.repeat);
  if (!nextDue) return null;
  const at = now.toISOString();
  const next = {
    id: newId(),
    title: completedEvent.title,
    details: completedEvent.details,
    important: completedEvent.important,
    due: nextDue,
    days: completedEvent.days,
    tags: [...completedEvent.tags],
    repeat: completedEvent.repeat,
    createdAt: at,
    changes: [],
    trashedAt: null,
    completion: null,
    photo: null,
  };
  state.events.push(next);
  return next;
}

export function saveEvent(state, id, input, now = new Date()) {
  const fields = readEventFields(input);
  const at = now.toISOString();
  if (!id) {
    state.events.push({ ...fields, id: newId(), createdAt: at, changes: [], trashedAt: null, completion: null, photo: null });
    return;
  }
  const event = requireEvent(state, id);
  if (input.tagText === undefined) fields.tags = event.tags;
  if (event.due !== fields.due || event.days !== fields.days) {
    event.changes.push({ at, oldDue: event.due, due: fields.due, oldDays: event.days, days: fields.days });
  }
  Object.assign(event, fields);
  if (!fields.repeat) delete event.repeat;
}

function newId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function requireEvent(state, id) {
  const event = state.events.find(item => item.id === id && !item.trashedAt);
  check(event, 'missingEvent');
  return event;
}

export function completeEvent(state, id, photo, now = new Date()) {
  const event = requireEvent(state, id);
  if (event.completion) return null;
  const day = localDate(now);
  const place = placement(event, day);
  const reward = place === 'overdue' ? 'fragment' : 'food';
  event.completion = { at: now.toISOString(), day, due: event.due, place, reward };
  event.photo = photo;
  return reward;
}

export function putPhoto(state, id, photo) {
  const event = requireEvent(state, id);
  check(event.completion, 'missingEvent');
  event.photo = photo;
}

export function moveToTrash(state, id) {
  const event = requireEvent(state, id);
  check(!event.completion, 'missingEvent');
  event.trashedAt = new Date().toISOString();
}

export function restoreEvent(state, id) {
  const event = state.events.find(item => item.id === id && item.trashedAt);
  check(event, 'missingEvent');
  event.trashedAt = null;
}

export function emptyTrash(state, id = null) {
  state.events = state.events.filter(item => !item.trashedAt || (id && item.id !== id));
}

export function exchangeFood(state) {
  check(totals(state).pieces >= 5, 'needFragments');
  state.pet.exchanges++;
}

export function feedPet(state) {
  check(totals(state).foods >= 1, 'needFood');
  state.pet.feeds++;
}

export function changeOutfit(state, outfit) {
  check(Object.hasOwn(styles, outfit) && totals(state).level >= styles[outfit], 'locked');
  state.pet.outfit = outfit;
}

function validPortrait(portrait) {
  return portrait === null || (keys(portrait, ['image', 'source']) &&
    ['local', 'gemini'].includes(portrait.source) && typeof portrait.image === 'string' && validPhoto(portrait.image));
}

export function customizePet(state, { name, fur, face, outfit, portrait }) {
  check(typeof name === 'string' && bounded(name.trim(), 32) && !/[\u0000-\u001f\u007f]/.test(name), 'petNameError');
  check(furColors.includes(fur) && faces.includes(face) && validPortrait(portrait), 'petLookError');
  changeOutfit(state, outfit);
  Object.assign(state.pet, { name: name.trim(), fur, face, portrait });
}

function validPhoto(photo) {
  if (photo === null) return true;
  if (!bounded(photo, 24 + Math.ceil(MAX_PHOTO_BYTES / 3) * 4) || !photo.startsWith('data:image/jpeg;base64,')) return false;
  const encoded = photo.slice(23);
  if (!encoded.startsWith('/9j/') || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;
  const bytes = atob(encoded);
  return bytes.length <= MAX_PHOTO_BYTES && bytes.endsWith('\xff\xd9');
}

export function validateBackup(state) {
  check(keys(state, ['schemaVersion', 'events', 'pet', 'language']));
  const legacyPet = state.schemaVersion === 1;
  const legacyEvents = legacyPet || state.schemaVersion === 2;
  check(legacyEvents || state.schemaVersion === VERSION, 'unsupportedVersion');
  const petFields = ['exchanges', 'feeds', 'outfit'];
  check(Array.isArray(state.events) && keys(state.pet,
    legacyPet ? petFields : [...petFields, 'name', 'fur', 'face', 'portrait']));
  if (legacyPet) state = { ...state, pet: { ...defaultLook(), ...state.pet } };
  check(bounded(state.pet.name, 32) && !/[\u0000-\u001f\u007f]/.test(state.pet.name) &&
    furColors.includes(state.pet.fur) && faces.includes(state.pet.face) && validPortrait(state.pet.portrait));
  check([null, 'zh-Hant', 'en'].includes(state.language));
  const ids = new Set();
  for (const event of state.events) {
    const eventFields = ['id', 'title', 'details', 'important', 'due', 'days', 'createdAt', 'changes', 'trashedAt', 'completion', 'photo'];
    const allowed = legacyEvents ? eventFields : (Object.hasOwn(event, 'repeat') ? [...eventFields, 'tags', 'repeat'] : [...eventFields, 'tags']);
    check(keys(event, allowed));
    if (Object.hasOwn(event, 'repeat')) {
      check(repeatRules.includes(event.repeat) && event.repeat !== 'none' && Boolean(event.due));
    }
    check(idOk(event.id) && !ids.has(event.id.toLowerCase()));
    ids.add(event.id.toLowerCase());
    check(bounded(event.title, 120) && event.title.trim() && bounded(event.details, 1000));
    check(typeof event.important === 'boolean' && dateOrEmpty(event.due) && (!event.important || event.due));
    check(count(event.days, 365) && iso(event.createdAt) && Array.isArray(event.changes));
    check(event.trashedAt === null || iso(event.trashedAt));
    for (const change of event.changes) {
      check(keys(change, ['at', 'oldDue', 'due', 'oldDays', 'days']) && iso(change.at));
      check(dateOrEmpty(change.oldDue) && dateOrEmpty(change.due) && count(change.oldDays, 365) && count(change.days, 365));
    }
    const done = event.completion;
    if (done !== null) {
      check(!event.trashedAt && keys(done, ['at', 'day', 'due', 'place', 'reward']));
      check(iso(done.at) && Number.isFinite(dayNumber(done.day)) && dateOrEmpty(done.due));
      check([...quadrants, 'overdue'].includes(done.place));
      const late = done.due !== '' && done.day > done.due;
      check(done.reward === (late ? 'fragment' : 'food') && (done.place === 'overdue') === late);
      check(done.due || done.place === 'q4');
    }
    check((event.photo === null || done !== null) && validPhoto(event.photo));
    if (!legacyEvents) {
      check(Array.isArray(event.tags) && event.tags.length <= MAX_TAGS);
      const names = new Set();
      for (const tag of event.tags) {
        check(bounded(tag, MAX_TAG_LENGTH) && tag && tag.trim() === tag && !/[,，、\u0000-\u001f\u007f]/.test(tag));
        const key = tagKey(tag);
        check(!names.has(key));
        names.add(key);
      }
    }
  }
  const { exchanges, feeds, outfit } = state.pet;
  check(count(exchanges, state.events.length) && count(feeds, state.events.length) && Object.hasOwn(styles, outfit));
  const { foods, pieces, level } = totals(state);
  check(foods >= 0 && pieces >= 0 && level >= styles[outfit]);
  return legacyEvents ? { ...state, schemaVersion: VERSION, events: state.events.map(event => ({ ...event, tags: [] })) } : state;
}
