import { HttpError } from './httpError.js';

export function isRealDate(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [year, month, day] = iso.split('-').map(Number);
  if (year < 1970 || year > 2100) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function assertRange(from, to) {
  if (!isRealDate(from) || !isRealDate(to) || from > to) {
    throw new HttpError(400, 'That date range is not valid.');
  }
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  const days = (end - start) / 86400000;
  if (days > 62) throw new HttpError(400, 'Ask for at most 62 days at a time.');
}

export function assertYear(year) {
  if (!Number.isInteger(year) || year < 1970 || year > 2100) {
    throw new HttpError(400, 'That year is not available.');
  }
}

export function normalizeEmail(email) {
  if (typeof email !== 'string') throw new HttpError(400, 'Enter a valid email address.');
  const value = email.trim().toLowerCase();
  if (value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    throw new HttpError(400, 'Enter a valid email address.');
  }
  return value;
}

export function normalizeName(name) {
  if (typeof name !== 'string') throw new HttpError(400, 'Enter your name.');
  const value = name.replace(/[\u0000-\u001F]/g, '').trim().replace(/\s+/g, ' ');
  if (!value || value.length > 80) throw new HttpError(400, 'Enter a name up to 80 characters.');
  return value;
}

export function assertPassword(password) {
  if (typeof password !== 'string' || password.length < 10) {
    throw new HttpError(400, 'Use at least 10 characters for the password.');
  }
  if (Buffer.byteLength(password) > 200) throw new HttpError(400, 'That password is too long.');
}

export function normalizeAllowance(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new HttpError(400, 'Enter a leave allowance as a number.');
  }
  const rounded = Math.round(value * 100) / 100;
  if (rounded < 0 || rounded > 366) {
    throw new HttpError(400, 'Leave allowance must be between 0 and 366 days.');
  }
  return rounded;
}

function cleanBody(value, kind) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw new HttpError(400, 'Use text for the description.');
  const text = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (kind === 'note') {
    if (!text) throw new HttpError(400, 'Write a note for this day.');
    if (text.length > 2000) throw new HttpError(400, 'Notes can be at most 2000 characters.');
  } else if (kind === 'holiday') {
    if (!text) throw new HttpError(400, 'Name this holiday.');
    if (text.length > 80) throw new HttpError(400, 'Holiday names can be at most 80 characters.');
  } else if (text.length > 500) {
    throw new HttpError(400, 'Leave reasons can be at most 500 characters.');
  }
  return text;
}

export function normalizeEntryFields(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'Invalid request.');
  }
  const kind = input.kind;
  if (kind !== 'note' && kind !== 'leave' && kind !== 'holiday') {
    throw new HttpError(400, 'Choose a note, leave, or holiday.');
  }
  let portion = null;
  let halfDay = null;
  if (kind === 'leave') {
    portion = input.portion;
    if (portion !== 'full' && portion !== 'half') {
      throw new HttpError(400, 'Choose a full day or a half day.');
    }
    if (portion === 'half') {
      halfDay = input.halfDay;
      if (halfDay !== 'morning' && halfDay !== 'afternoon') {
        throw new HttpError(400, 'Choose morning or afternoon for a half day.');
      }
    }
  }
  return { kind, portion, halfDay, body: cleanBody(input.body, kind) };
}

export function normalizeNewEntry(input) {
  const fields = normalizeEntryFields(input);
  const date = input && typeof input.date === 'string' ? input.date : '';
  if (!isRealDate(date)) throw new HttpError(400, 'Pick a real date.');
  return { date, ...fields };
}

export function assertNoLeaveConflict(existing, incoming) {
  if (incoming.kind !== 'leave') return;
  const hasFull = existing.some((row) => row.portion === 'full');
  if (hasFull) throw new HttpError(400, 'This day already has a full-day leave.');
  if (incoming.portion === 'full' && existing.length > 0) {
    throw new HttpError(400, 'Remove the half-day leave before marking a full day.');
  }
  if (incoming.portion === 'half') {
    if (existing.some((row) => row.halfDay === incoming.halfDay)) {
      const when = incoming.halfDay === 'afternoon' ? 'Afternoon' : 'Morning';
      throw new HttpError(400, `${when} is already marked as leave on this day.`);
    }
    if (existing.length >= 2) throw new HttpError(400, 'This day is already fully booked as leave.');
  }
}
