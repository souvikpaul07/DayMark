import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../src/db.js';
import { hashPassword, verifyPassword } from '../src/passwords.js';
import { summarizeLeaves } from '../src/tally.js';
import {
  assertNoLeaveConflict,
  isRealDate,
  normalizeNewEntry,
} from '../src/validate.js';

test('dates reject impossible calendar days', () => {
  assert.equal(isRealDate('2024-02-29'), true);
  assert.equal(isRealDate('2025-02-29'), false);
  assert.equal(isRealDate('2026-12-31'), true);
  assert.equal(isRealDate('1969-01-01'), false);
});

test('entry text is required for notes and holidays only', () => {
  const note = normalizeNewEntry({ date: '2026-05-04', kind: 'note', body: '  Dentist  ' });
  assert.deepEqual(note, { date: '2026-05-04', kind: 'note', portion: null, halfDay: null, body: 'Dentist' });
  assert.throws(
    () => normalizeNewEntry({ date: '2026-02-31', kind: 'note', body: 'Nope' }),
    (error) => error.status === 400,
  );
  assert.throws(
    () => normalizeNewEntry({ date: '2026-05-04', kind: 'holiday', body: '   ' }),
    (error) => error.status === 400 && error.message.includes('Name this holiday'),
  );
  const leave = normalizeNewEntry({
    date: '2026-05-04',
    kind: 'leave',
    portion: 'half',
    halfDay: 'morning',
    body: '',
  });
  assert.equal(leave.portion, 'half');
  assert.equal(leave.halfDay, 'morning');
});

test('leave conflicts keep a day at one full day', () => {
  assert.throws(
    () => assertNoLeaveConflict([{ portion: 'full', halfDay: null }], {
      kind: 'leave',
      portion: 'half',
      halfDay: 'morning',
    }),
    (error) => error.status === 400,
  );
  assert.throws(
    () => assertNoLeaveConflict([{ portion: 'half', halfDay: 'morning' }], {
      kind: 'leave',
      portion: 'half',
      halfDay: 'morning',
    }),
    (error) => error.message.includes('Morning'),
  );
  assert.doesNotThrow(() => assertNoLeaveConflict([{ portion: 'half', halfDay: 'morning' }], {
    kind: 'leave',
    portion: 'half',
    halfDay: 'afternoon',
  }));
});

test('leave totals count half days as 0.5 and ignore other rows', () => {
  const summary = summarizeLeaves([
    { entry_date: '2026-01-02', portion: 'full' },
    { entry_date: '2026-01-03', portion: 'half' },
    { entry_date: '2026-03-03', portion: 'half' },
    { entry_date: '2026-03-03', portion: null },
  ], 2026, 18);
  assert.equal(summary.used, 2);
  assert.equal(summary.remaining, 16);
  assert.equal(summary.fullDays, 1);
  assert.equal(summary.halfDays, 2);
  assert.equal(summary.months[0], 1.5);
  assert.equal(summary.months[2], 0.5);
});

test('password hashes verify only the original password', async () => {
  const stored = await hashPassword('correct horse battery');
  assert.equal(await verifyPassword('correct horse battery', stored), true);
  assert.equal(await verifyPassword('wrong horse battery', stored), false);
  assert.equal(await verifyPassword('correct horse battery', 'scrypt$1$8$1$aaaa$bbbb'), false);
});

test('each account only sees and edits its own days', () => {
  const file = path.join(os.tmpdir(), `daymark-${process.pid}-${Date.now()}.db`);
  const db = openDatabase(file);
  try {
    const ada = db.createUser({ email: 'ada@example.com', name: 'Ada', passwordHash: 'x' });
    const grace = db.createUser({ email: 'grace@example.com', name: 'Grace', passwordHash: 'y' });
    assert.throws(
      () => db.createUser({ email: 'Ada@example.com', name: 'Other', passwordHash: 'z' }),
      (error) => error.status === 409,
    );

    db.addEntry(ada.id, { date: '2026-12-01', kind: 'holiday', portion: null, halfDay: null, body: 'Mine' });
    assert.equal(db.listEntries(grace.id, '2026-12-01', '2026-12-31').length, 0);
    assert.throws(
      () => db.addEntry(ada.id, { date: '2026-12-01', kind: 'holiday', portion: null, halfDay: null, body: 'Again' }),
      (error) => error.status === 400,
    );

    const morning = db.addEntry(ada.id, {
      date: '2026-12-02',
      kind: 'leave',
      portion: 'half',
      halfDay: 'morning',
      body: '',
    });
    db.addEntry(ada.id, {
      date: '2026-12-02',
      kind: 'leave',
      portion: 'half',
      halfDay: 'afternoon',
      body: 'Train',
    });
    assert.throws(
      () => db.addEntry(ada.id, { date: '2026-12-02', kind: 'leave', portion: 'full', halfDay: null, body: '' }),
      (error) => error.status === 400,
    );
    assert.throws(
      () => db.updateEntry(ada.id, morning.id, {
        kind: 'leave',
        portion: 'half',
        halfDay: 'afternoon',
        body: 'Clash',
      }),
      (error) => error.status === 400,
    );
    assert.throws(
      () => db.updateEntry(grace.id, morning.id, { kind: 'note', portion: null, halfDay: null, body: 'Stolen' }),
      (error) => error.status === 404,
    );

    const summary = db.summarize(ada.id, 2026);
    assert.equal(summary.used, 1);
    assert.equal(summary.halfDays, 2);
    assert.equal(summary.allowance, null);
    assert.equal(summary.months[11], 1);

    db.updateUser(ada.id, { leaveAllowance: 12.5 });
    assert.equal(db.summarize(ada.id, 2026).remaining, 11.5);
    db.deleteEntry(ada.id, morning.id);
    assert.equal(db.summarize(ada.id, 2026).used, 0.5);
    assert.equal(db.listEntries(grace.id, '2026-01-01', '2026-12-31').length, 0);
  } finally {
    db.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
  }
});
