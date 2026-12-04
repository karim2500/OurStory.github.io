const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream');
const express = require('express');
const { db, UPLOAD_DIR } = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const SITE_TITLE = process.env.SITE_TITLE || 'Our Story';
const SESSION_DAYS = 30;

const EXT_TYPES = {
  '.jpg': ['image', 'image/jpeg'], '.jpeg': ['image', 'image/jpeg'],
  '.png': ['image', 'image/png'], '.gif': ['image', 'image/gif'],
  '.webp': ['image', 'image/webp'], '.avif': ['image', 'image/avif'],
  '.mp4': ['video', 'video/mp4'], '.m4v': ['video', 'video/mp4'],
  '.mov': ['video', 'video/quicktime'], '.webm': ['video', 'video/webm'],
  '.ogv': ['video', 'video/ogg'], '.mkv': ['video', 'video/x-matroska'],
};

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
  });
  next();
});

// ---------- helpers ----------
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function currentUser(req) {
  const token = parseCookies(req).session;
  if (!token) return null;
  return db.prepare(`
    SELECT u.id, u.username, u.display_name FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha(token), Date.now()) || null;
}

function requireUser(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Please log in.' });
  // Custom header blocks cross-site form posts (defense in depth next to SameSite).
  if (req.headers['x-requested-with'] !== 'vlog') return res.status(403).json({ error: 'Bad request.' });
  req.user = user;
  next();
}

function verifyPassword(password, stored) {
  const [saltHex, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

const attempts = new Map();
function tooManyAttempts(ip) {
  const now = Date.now();
  const recent = (attempts.get(ip) || []).filter((t) => now - t < 15 * 60 * 1000);
  attempts.set(ip, recent);
  return recent.length >= 10;
}

function mediaRows(postIds) {
  if (!postIds.length) return new Map();
  const rows = db.prepare(
    `SELECT id, post_id, kind, mime, filename, size FROM media
     WHERE post_id IN (${postIds.map(() => '?').join(',')}) ORDER BY position, id`).all(...postIds);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.post_id)) map.set(r.post_id, []);
    map.get(r.post_id).push({ id: r.id, kind: r.kind, mime: r.mime, url: `/media/${r.filename}`, size: r.size });
  }
  return map;
}

function excerpt(body) {
  return body.replace(/!\[\]\(m:\d+\)/g, '').replace(/[#*]|\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function shapePosts(posts, full = false) {
  const media = mediaRows(posts.map((p) => p.id));
  return posts.map((p) => ({
    id: p.id, title: p.title, author: p.author, createdAt: p.created_at,
    ...(full ? { body: p.caption } : { excerpt: excerpt(p.caption) }),
    media: media.get(p.id) || [],
  }));
}

function removeMediaFiles(filenames) {
  for (const f of filenames) fs.unlink(path.join(UPLOAD_DIR, f), () => {});
}

// ---------- auth ----------
app.post('/api/login', express.json({ limit: '10kb' }), (req, res) => {
  if (tooManyAttempts(req.ip)) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
  const { username, password } = req.body || {};
  const user = typeof username === 'string' && typeof password === 'string'
    ? db.prepare('SELECT * FROM users WHERE username = ?').get(username) : null;
  if (!user || !verifyPassword(password, user.pass_hash)) {
    attempts.get(req.ip).push(Date.now());
    return res.status(401).json({ error: 'Wrong username or password.' });
  }
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(sha(token), user.id, Date.now() + SESSION_DAYS * 864e5);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  res.cookie('session', token, {
    httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSION_DAYS * 864e5, path: '/',
  });
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  const token = parseCookies(req).session;
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
  res.clearCookie('session', { path: '/' });
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  res.json({ user: currentUser(req), siteTitle: SITE_TITLE });
});

// ---------- public read API ----------
app.get('/api/posts', (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 12, 1), 50);
  const before = parseInt(req.query.before, 10) || Number.MAX_SAFE_INTEGER;
  const rows = db.prepare(`
    SELECT p.*, u.display_name AS author FROM posts p JOIN users u ON u.id = p.user_id
    WHERE p.created_at < ? ORDER BY p.created_at DESC LIMIT ?`).all(before, limit + 1);
  const hasMore = rows.length > limit;
  res.json({ posts: shapePosts(rows.slice(0, limit), req.query.full === '1'), hasMore });
});

app.get('/api/posts/:id', (req, res) => {
  const row = db.prepare(`
    SELECT p.*, u.display_name AS author FROM posts p JOIN users u ON u.id = p.user_id
    WHERE p.id = ?`).get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Not found.' });
  res.json(shapePosts([row], true)[0]);
});

// Uploaded files: random names, long cache, HTTP Range support for video seeking.
app.use('/media', express.static(UPLOAD_DIR, {
  maxAge: '30d', immutable: true, index: false, dotfiles: 'deny',
  setHeaders: (res) => res.set('Content-Disposition', 'inline'),
}));

// ---------- publisher API ----------
// Raw streaming upload: body is the file itself, written straight to disk.
// There is deliberately no size limit; the only ceiling is free disk space.
app.post('/api/upload', requireUser, (req, res) => {
  let originalName = 'upload';
  try { originalName = decodeURIComponent(req.headers['x-filename'] || 'upload'); } catch {}
  const ext = path.extname(originalName).toLowerCase();
  const type = EXT_TYPES[ext];
  if (!type) return res.status(415).json({ error: `Unsupported file type "${ext || 'unknown'}".` });

  const filename = crypto.randomBytes(16).toString('hex') + ext;
  const dest = path.join(UPLOAD_DIR, filename);
  const tmp = dest + '.part';

  pipeline(req, fs.createWriteStream(tmp), (err) => {
    if (err || req.aborted) {
      fs.unlink(tmp, () => {});
      if (!res.headersSent) res.status(400).json({ error: 'Upload failed or was interrupted.' });
      return;
    }
    try {
      fs.renameSync(tmp, dest);
      const size = fs.statSync(dest).size;
      if (size === 0) { fs.unlinkSync(dest); return res.status(400).json({ error: 'Empty file.' }); }
      const info = db.prepare(`
        INSERT INTO media (user_id, filename, original_name, mime, kind, size, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(req.user.id, filename, originalName.slice(0, 255), type[1], type[0], size, Date.now());
      res.json({ id: Number(info.lastInsertRowid), kind: type[0], url: `/media/${filename}`, size });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: 'Could not save file.' });
    }
  });
});

// Validate a post payload. `postId` is set when editing (its own media may be kept).
function parsePost(body, postId) {
  const { title, body: text, media = [], date } = body || {};
  if (typeof title !== 'string' || !title.trim()) return { error: 'A title is required.' };
  const content = String(text || '').trim().slice(0, 200000);
  if (!Array.isArray(media)) return { error: 'Bad media list.' };
  const ids = media.map(Number);
  if (ids.some((n) => !Number.isInteger(n)) || new Set(ids).size !== ids.length) return { error: 'Bad media list.' };
  if (!content && !ids.length) return { error: 'Write something or add a photo or video.' };
  if (ids.length) {
    const ok = db.prepare(
      `SELECT id FROM media WHERE (post_id IS NULL OR post_id = ?) AND id IN (${ids.map(() => '?').join(',')})`)
      .all(postId ?? -1, ...ids);
    if (ok.length !== ids.length) return { error: 'Some uploads were not found.' };
  }
  let createdAt = null;
  if (date !== undefined && date !== null) {
    createdAt = Number(date);
    if (!Number.isFinite(createdAt) || createdAt < 0 || createdAt > Date.now() + 864e5 * 366) return { error: 'Bad date.' };
  }
  return { title: title.trim().slice(0, 200), content, ids, createdAt };
}

function attachMedia(postId, ids) {
  const keep = ids.length ? `AND id NOT IN (${ids.map(() => '?').join(',')})` : '';
  const dropped = db.prepare(`SELECT id, filename FROM media WHERE post_id = ? ${keep}`).all(postId, ...ids);
  for (const d of dropped) db.prepare('DELETE FROM media WHERE id = ?').run(d.id);
  const upd = db.prepare('UPDATE media SET post_id = ?, position = ? WHERE id = ?');
  ids.forEach((id, i) => upd.run(postId, i, id));
  return dropped.map((d) => d.filename);
}

app.post('/api/posts', requireUser, express.json({ limit: '1mb' }), (req, res) => {
  const p = parsePost(req.body);
  if (p.error) return res.status(400).json({ error: p.error });
  let postId;
  db.exec('BEGIN');
  try {
    const info = db.prepare('INSERT INTO posts (title, caption, user_id, created_at) VALUES (?, ?, ?, ?)')
      .run(p.title, p.content, req.user.id, p.createdAt ?? Date.now());
    postId = Number(info.lastInsertRowid);
    attachMedia(postId, p.ids);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    console.error(e);
    return res.status(500).json({ error: 'Could not create post.' });
  }
  res.json({ id: postId });
});

app.put('/api/posts/:id', requireUser, express.json({ limit: '1mb' }), (req, res) => {
  const postId = Number(req.params.id);
  const existing = db.prepare('SELECT id FROM posts WHERE id = ?').get(postId);
  if (!existing) return res.status(404).json({ error: 'Not found.' });
  const p = parsePost(req.body, postId);
  if (p.error) return res.status(400).json({ error: p.error });
  let dropped;
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE posts SET title = ?, caption = ?, created_at = COALESCE(?, created_at) WHERE id = ?')
      .run(p.title, p.content, p.createdAt, postId);
    dropped = attachMedia(postId, p.ids);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    console.error(e);
    return res.status(500).json({ error: 'Could not save post.' });
  }
  removeMediaFiles(dropped);
  res.json({ id: postId });
});

app.delete('/api/posts/:id', requireUser, (req, res) => {
  const id = Number(req.params.id);
  const files = db.prepare('SELECT filename FROM media WHERE post_id = ?').all(id).map((r) => r.filename);
  const info = db.prepare('DELETE FROM posts WHERE id = ?').run(id);
  if (!info.changes) return res.status(404).json({ error: 'Not found.' });
  removeMediaFiles(files);
  res.json({ ok: true });
});

// Discard an upload that was never attached to a post.
app.delete('/api/media/:id', requireUser, (req, res) => {
  const row = db.prepare('SELECT id, filename FROM media WHERE id = ? AND post_id IS NULL').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Not found.' });
  db.prepare('DELETE FROM media WHERE id = ?').run(row.id);
  removeMediaFiles([row.filename]);
  res.json({ ok: true });
});

// ---------- pages ----------
const PUBLIC = path.join(__dirname, 'public');
const page = (file) => (req, res) => res.sendFile(path.join(PUBLIC, file));
app.get('/', page('index.html'));
app.get('/post/:id', page('post.html'));
app.get('/login', page('login.html'));
app.get('/studio', (req, res) => (currentUser(req) ? res.sendFile(path.join(PUBLIC, 'studio.html')) : res.redirect('/login')));
app.use(express.static(PUBLIC, { index: false, extensions: [] }));

// Clean up uploads that were never attached to a post (abandoned drafts) after a day.
function cleanupOrphans() {
  const rows = db.prepare('SELECT id, filename FROM media WHERE post_id IS NULL AND created_at < ?').all(Date.now() - 864e5);
  for (const r of rows) db.prepare('DELETE FROM media WHERE id = ?').run(r.id);
  removeMediaFiles(rows.map((r) => r.filename));
  for (const f of fs.readdirSync(UPLOAD_DIR)) {
    if (!f.endsWith('.part')) continue;
    const p = path.join(UPLOAD_DIR, f);
    if (Date.now() - fs.statSync(p).mtimeMs > 864e5) fs.unlink(p, () => {});
  }
}
cleanupOrphans();
setInterval(cleanupOrphans, 6 * 3600e3).unref();

const server = app.listen(PORT, () => console.log(`${SITE_TITLE} running at http://localhost:${PORT}`));
// Big videos take a long time to upload; never time the request out.
server.requestTimeout = 0;
server.timeout = 0;
