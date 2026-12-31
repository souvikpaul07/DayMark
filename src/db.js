import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { HttpError } from './httpError.js';
import { assertNoLeaveConflict } from './validate.js';
import { summarizeLeaves } from './tally.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  leave_allowance REAL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('note', 'leave', 'holiday')),
  portion TEXT,
  half_day TEXT,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (
      kind = 'leave'
      AND portion IN ('full', 'half')
      AND (
        (portion = 'full' AND half_day IS NULL)
        OR (portion = 'half' AND half_day IN ('morning', 'afternoon'))
      )
      AND length(body) <= 500
    )
    OR (
      kind = 'note'
      AND portion IS NULL
      AND half_day IS NULL
      AND length(trim(body)) > 0
      AND length(body) <= 2000
    )
    OR (
      kind = 'holiday'
      AND portion IS NULL
      AND half_day IS NULL
      AND length(trim(body)) > 0
      AND length(body) <= 80
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_entries_user_date ON entries(user_id, entry_date);

CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  sess TEXT NOT NULL,
  expire INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expire ON sessions(expire);
`;

function mapEntry(row) {
  return {
    id: Number(row.id),
    date: row.entry_date,
    kind: row.kind,
    portion: row.portion,
    halfDay: row.half_day,
    body: row.body,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapUser(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    email: row.email,
    name: row.name,
    leaveAllowance: row.leave_allowance,
  };
}

function guard(fn) {
  try {
    return fn();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      throw new HttpError(409, 'That email is already registered.');
    }
    if (error?.code === 'SQLITE_CONSTRAINT_CHECK') {
      throw new HttpError(400, 'That entry is not valid.');
    }
    throw error;
  }
}

export function openDatabase(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new Database(filePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);

  const insertUser = db.prepare(`
    INSERT INTO users (email, name, password_hash, leave_allowance, created_at)
    VALUES (@email, @name, @password_hash, NULL, @created_at)
  `);
  const userByEmail = db.prepare(`
    SELECT id, email, name, password_hash, leave_allowance
    FROM users WHERE email = ?
  `);
  const userById = db.prepare(`
    SELECT id, email, name, leave_allowance FROM users WHERE id = ?
  `);
  const passwordById = db.prepare('SELECT password_hash FROM users WHERE id = ?');
  const listEntriesStmt = db.prepare(`
    SELECT id, entry_date, kind, portion, half_day, body, created_at, updated_at
    FROM entries
    WHERE user_id = ? AND entry_date >= ? AND entry_date <= ?
    ORDER BY entry_date,
      CASE kind WHEN 'leave' THEN 0 WHEN 'holiday' THEN 1 ELSE 2 END,
      CASE half_day WHEN 'morning' THEN 0 WHEN 'afternoon' THEN 1 ELSE 2 END,
      id
  `);
  const leavesOnDate = db.prepare(`
    SELECT portion, half_day AS halfDay
    FROM entries
    WHERE user_id = ? AND entry_date = ? AND kind = 'leave' AND id != ?
  `);
  const holidayOnDate = db.prepare(`
    SELECT id FROM entries
    WHERE user_id = ? AND entry_date = ? AND kind = 'holiday' AND id != ?
  `);
  const noteCount = db.prepare(`
    SELECT COUNT(*) AS n FROM entries
    WHERE user_id = ? AND entry_date = ? AND kind = 'note' AND id != ?
  `);
  const insertEntry = db.prepare(`
    INSERT INTO entries (
      user_id, entry_date, kind, portion, half_day, body, created_at, updated_at
    ) VALUES (
      @user_id, @entry_date, @kind, @portion, @half_day, @body, @created_at, @updated_at
    )
    RETURNING id, entry_date, kind, portion, half_day, body, created_at, updated_at
  `);
  const updateEntryStmt = db.prepare(`
    UPDATE entries
    SET kind = @kind,
        portion = @portion,
        half_day = @half_day,
        body = @body,
        updated_at = @updated_at
    WHERE id = @id AND user_id = @user_id
    RETURNING id, entry_date, kind, portion, half_day, body, created_at, updated_at
  `);
  const deleteEntryStmt = db.prepare('DELETE FROM entries WHERE id = ? AND user_id = ?');
  const leavesForYear = db.prepare(`
    SELECT entry_date, portion
    FROM entries
    WHERE user_id = ? AND kind = 'leave' AND entry_date >= ? AND entry_date < ?
  `);
  const deleteExpired = db.prepare('DELETE FROM sessions WHERE expire <= ?');

  function fits(userId, entry, excludeId) {
    if (entry.kind === 'leave') {
      const existing = leavesOnDate.all(userId, entry.date, excludeId);
      assertNoLeaveConflict(existing, entry);
    }
    if (entry.kind === 'holiday' && holidayOnDate.get(userId, entry.date, excludeId)) {
      throw new HttpError(400, 'This day already has a holiday. Edit that one.');
    }
    if (entry.kind === 'note' && noteCount.get(userId, entry.date, excludeId).n >= 12) {
      throw new HttpError(400, 'This day already has 12 notes.');
    }
  }

  const addEntryTx = db.transaction((userId, entry) => {
    fits(userId, entry, -1);
    const now = new Date().toISOString();
    return insertEntry.get({
      user_id: userId,
      entry_date: entry.date,
      kind: entry.kind,
      portion: entry.portion,
      half_day: entry.halfDay,
      body: entry.body,
      created_at: now,
      updated_at: now,
    });
  });

  const updateEntryTx = db.transaction((userId, id, entry) => {
    const current = db.prepare('SELECT entry_date FROM entries WHERE id = ? AND user_id = ?').get(id, userId);
    if (!current) throw new HttpError(404, 'That entry is no longer there.');
    const next = { ...entry, date: current.entry_date };
    fits(userId, next, id);
    const row = updateEntryStmt.get({
      id,
      user_id: userId,
      kind: entry.kind,
      portion: entry.portion,
      half_day: entry.halfDay,
      body: entry.body,
      updated_at: new Date().toISOString(),
    });
    if (!row) throw new HttpError(404, 'That entry is no longer there.');
    return row;
  });

  return {
    connection: db,
    close() {
      db.close();
    },
    createUser({ email, name, passwordHash }) {
      return guard(() => {
        const info = insertUser.run({
          email,
          name,
          password_hash: passwordHash,
          created_at: new Date().toISOString(),
        });
        return mapUser(userById.get(Number(info.lastInsertRowid)));
      });
    },
    findUserByEmail(email) {
      return userByEmail.get(email) ?? null;
    },
    getPublicUser(id) {
      return mapUser(userById.get(id));
    },
    getPasswordHash(id) {
      return passwordById.get(id)?.password_hash ?? null;
    },
    updateUser(id, fields) {
      const sets = [];
      const params = { id };
      if (fields.name !== undefined) {
        sets.push('name = @name');
        params.name = fields.name;
      }
      if (fields.leaveAllowance !== undefined) {
        sets.push('leave_allowance = @leave_allowance');
        params.leave_allowance = fields.leaveAllowance;
      }
      if (fields.passwordHash !== undefined) {
        sets.push('password_hash = @password_hash');
        params.password_hash = fields.passwordHash;
      }
      if (sets.length) {
        db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = @id`).run(params);
      }
      return mapUser(userById.get(id));
    },
    listEntries(userId, from, to) {
      return listEntriesStmt.all(userId, from, to).map(mapEntry);
    },
    addEntry(userId, entry) {
      return guard(() => mapEntry(addEntryTx(userId, entry)));
    },
    updateEntry(userId, id, entry) {
      return guard(() => mapEntry(updateEntryTx(userId, id, entry)));
    },
    deleteEntry(userId, id) {
      const info = deleteEntryStmt.run(id, userId);
      if (info.changes === 0) throw new HttpError(404, 'That entry is no longer there.');
    },
    summarize(userId, year) {
      const user = mapUser(userById.get(userId));
      if (!user) throw new HttpError(401, 'Sign in required.');
      const rows = leavesForYear.all(userId, `${year}-01-01`, `${year + 1}-01-01`);
      return summarizeLeaves(rows, year, user.leaveAllowance);
    },
    deleteExpiredSessions() {
      deleteExpired.run(Date.now());
    },
  };
}
