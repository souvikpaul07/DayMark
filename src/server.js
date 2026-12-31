import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import session from 'express-session';
import rateLimit from 'express-rate-limit';
import { openDatabase } from './db.js';
import { SqliteSessionStore } from './sessionStore.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { HttpError } from './httpError.js';
import {
  assertPassword,
  assertRange,
  assertYear,
  normalizeAllowance,
  normalizeEmail,
  normalizeEntryFields,
  normalizeName,
  normalizeNewEntry,
} from './validate.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv() {
  const envPath = path.join(rootDir, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index < 1) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function sessionSecret() {
  if (process.env.SESSION_SECRET) {
    if (process.env.SESSION_SECRET.length < 32) {
      throw new Error('SESSION_SECRET must be at least 32 characters.');
    }
    return process.env.SESSION_SECRET;
  }
  const file = path.join(rootDir, 'data', 'session.secret');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, secret, { encoding: 'utf8', mode: 0o600 });
  return secret;
}

loadEnv();

const dbPath = process.env.DATABASE_PATH
  ? path.resolve(process.env.DATABASE_PATH)
  : path.join(rootDir, 'data', 'daymark.db');
const db = openDatabase(dbPath);
const cookieSecure = process.env.COOKIE_SECURE === 'true';
const cookieBase = { httpOnly: true, sameSite: 'lax', secure: cookieSecure, path: '/' };
const viewsDir = path.join(rootDir, 'src', 'views');
const publicDir = path.join(rootDir, 'public');

const DUMMY_HASH = await hashPassword(crypto.randomBytes(24).toString('hex'));

function wrap(fn) {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => fn(req, res, next))
      .catch(next);
  };
}

function sendPage(res, name) {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(viewsDir, name));
}

function parseId(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : null;
}

function sameOrigin(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.get('origin');
  const host = req.get('host');
  if (!origin || !host) return res.status(403).json({ error: 'Blocked request.' });
  try {
    if (new URL(origin).host !== host) return res.status(403).json({ error: 'Blocked request.' });
  } catch {
    return res.status(403).json({ error: 'Blocked request.' });
  }
  return next();
}

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Sign in required.' });
  const user = db.getPublicUser(req.session.userId);
  if (!user) {
    req.session.destroy(() => {});
    return res.status(401).json({ error: 'Sign in required.' });
  }
  req.user = user;
  return next();
}

function loginSession(req, userId) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => {
      if (error) return reject(error);
      req.session.userId = userId;
      req.session.save((saveError) => (saveError ? reject(saveError) : resolve()));
    });
  });
}

const app = express();
if (process.env.TRUST_PROXY === 'true') app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:'],
      scriptSrc: ["'self'"],
      connectSrc: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      objectSrc: ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false,
  frameguard: { action: 'deny' },
}));
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store');
  next();
});
app.use(session({
  name: 'daymark.sid',
  secret: sessionSecret(),
  store: new SqliteSessionStore(db.connection),
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: { ...cookieBase, maxAge: 1000 * 60 * 60 * 24 * 14 },
}));
app.use('/api', sameOrigin);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Try again in a little while.' },
});

const auth = express.Router();
auth.use(authLimiter);

auth.post('/register', wrap(async (req, res) => {
  const body = req.body ?? {};
  const email = normalizeEmail(body.email);
  const name = normalizeName(body.name);
  assertPassword(body.password);
  const passwordHash = await hashPassword(body.password);
  const user = db.createUser({ email, name, passwordHash });
  await loginSession(req, user.id);
  res.status(201).json({ user });
}));

auth.post('/login', wrap(async (req, res) => {
  const body = req.body ?? {};
  let email = '';
  try {
    email = normalizeEmail(body.email);
  } catch {
    email = '';
  }
  const password = typeof body.password === 'string' && Buffer.byteLength(body.password) <= 200
    ? body.password
    : '';
  const record = email ? db.findUserByEmail(email) : null;
  const matches = await verifyPassword(password, record?.password_hash ?? DUMMY_HASH);
  if (!record || password.length < 10 || !matches) {
    throw new HttpError(401, 'Email or password is incorrect.');
  }
  await loginSession(req, record.id);
  res.json({ user: db.getPublicUser(record.id) });
}));

auth.post('/logout', wrap(async (req, res) => {
  await new Promise((resolve, reject) => {
    if (!req.session) return resolve();
    req.session.destroy((error) => (error ? reject(error) : resolve()));
  });
  res.clearCookie('daymark.sid', cookieBase);
  res.json({ ok: true });
}));

app.use('/api/auth', auth);

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.patch('/api/me', requireAuth, wrap(async (req, res) => {
  const body = req.body ?? {};
  const next = {};
  if (Object.prototype.hasOwnProperty.call(body, 'name')) next.name = normalizeName(body.name);
  if (Object.prototype.hasOwnProperty.call(body, 'leaveAllowance')) {
    next.leaveAllowance = normalizeAllowance(body.leaveAllowance);
  }
  if (body.newPassword) {
    assertPassword(body.newPassword);
    const currentHash = db.getPasswordHash(req.user.id);
    const matches = await verifyPassword(
      typeof body.currentPassword === 'string' ? body.currentPassword : '',
      currentHash ?? DUMMY_HASH,
    );
    if (!currentHash || !matches) throw new HttpError(400, 'The current password is incorrect.');
    next.passwordHash = await hashPassword(body.newPassword);
  }
  if (Object.keys(next).length === 0) throw new HttpError(400, 'Nothing to update.');
  res.json({ user: db.updateUser(req.user.id, next) });
}));

app.get('/api/summary', requireAuth, (req, res) => {
  const year = Number(req.query.year);
  assertYear(year);
  res.json(db.summarize(req.user.id, year));
});

app.get('/api/entries', requireAuth, (req, res) => {
  const from = typeof req.query.from === 'string' ? req.query.from : '';
  const to = typeof req.query.to === 'string' ? req.query.to : '';
  assertRange(from, to);
  res.json({ entries: db.listEntries(req.user.id, from, to) });
});

app.post('/api/entries', requireAuth, (req, res) => {
  const entry = normalizeNewEntry(req.body);
  res.status(201).json({ entry: db.addEntry(req.user.id, entry) });
});

app.patch('/api/entries/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw new HttpError(400, 'That entry is not valid.');
  const fields = normalizeEntryFields(req.body);
  res.json({ entry: db.updateEntry(req.user.id, id, fields) });
});

app.delete('/api/entries/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw new HttpError(400, 'That entry is not valid.');
  db.deleteEntry(req.user.id, id);
  res.json({ ok: true });
});

app.get('/', (req, res) => {
  if (!req.session.userId) return res.redirect('/login');
  return sendPage(res, 'app.html');
});

app.get(['/login', '/login.html'], (req, res) => {
  if (req.session.userId) return res.redirect('/');
  return sendPage(res, 'login.html');
});

app.get(['/register', '/register.html'], (req, res) => {
  if (req.session.userId) return res.redirect('/');
  return sendPage(res, 'register.html');
});

app.use(express.static(publicDir, {
  index: false,
  dotfiles: 'deny',
  maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
}));

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

app.use((req, res) => {
  res.status(404).type('text/plain').send('Not found.');
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
  if (error?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
  if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'That request is too large.' });
  console.error(error);
  return res.status(500).json({ error: 'Something went wrong.' });
});

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';
const server = app.listen(port, host, () => {
  console.log(`DayMark is running at http://localhost:${port}`);
  console.log(`Database: ${dbPath}`);
});

const cleanup = setInterval(() => {
  try {
    db.deleteExpiredSessions();
  } catch (error) {
    console.error(error);
  }
}, 60 * 60 * 1000);
cleanup.unref();

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
