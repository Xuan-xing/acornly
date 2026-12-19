import { DAY_MS, dayNumber } from './domain.js';

const calendarDate = day => day.replaceAll('-', '');
const calendarText = value => value.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n')
  .replace(/[,;]/g, character => '\\' + character);
const encoder = new TextEncoder();
export const defaultReminderTime = '09:00';

function fold(line) {
  const slices = [''];
  let bytes = 0;
  for (const character of line) {
    const length = encoder.encode(character).length;
    if (bytes + length > 75) {
      slices.push(' ');
      bytes = 1;
    }
    slices[slices.length - 1] += character;
    bytes += length;
  }
  return slices.join('\r\n');
}

function calendarDocument(event, uid, timing, now) {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z';
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Task Bunny//Deadline//EN', 'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT', 'UID:' + uid + '@task-bunny.local', 'DTSTAMP:' + stamp,
    'SUMMARY:' + calendarText(event.title), ...timing, 'END:VEVENT', 'END:VCALENDAR',
  ].map(fold).join('\r\n') + '\r\n';
}

export function calendarFile(event, now = new Date()) {
  const due = dayNumber(event.due);
  if (!Number.isFinite(due)) throw new Error('calendarDate');
  const timing = ['DTSTART;VALUE=DATE:' + calendarDate(event.due)];
  if (event.due !== '9999-12-31') {
    const next = new Date((due + 1) * DAY_MS).toISOString().slice(0, 10);
    timing.push('DTEND;VALUE=DATE:' + calendarDate(next));
  }
  return calendarDocument(event, event.id, timing, now);
}

export function reminderDay(event) {
  const day = dayNumber(event.due) - event.days;
  if (!Number.isInteger(event.days) || event.days < 0 || event.days > 365 ||
      !Number.isFinite(day) || day < dayNumber('0001-01-01')) return null;
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export const validReminderTime = time => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);

export function reminderFile(event, time, now = new Date()) {
  const day = reminderDay(event);
  if (!day || !validReminderTime(time)) throw new Error('calendarDate');
  return calendarDocument(event, event.id + '-urgent', [
    'DTSTART:' + calendarDate(day) + 'T' + time.replace(':', '') + '00',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:PT0M',
    'DESCRIPTION:' + calendarText(event.title), 'END:VALARM',
  ], now);
}
