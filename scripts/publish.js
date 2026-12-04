// Builds a read-only copy of the site into docs/ for GitHub Pages.
//   node scripts/publish.js          build only (nothing leaves this PC)
//   node scripts/publish.js --push   build, then upload docs/ to GitHub (makes posts PUBLIC)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { db, UPLOAD_DIR } = require('../db');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs');
const MEDIA = path.join(OUT, 'media');
const MAX_FILE = 100 * 1024 * 1024; // GitHub rejects larger files
const MAX_SITE = 1e9;               // GitHub Pages site size limit (about 1 GB)

const git = (...args) => execFileSync('git', args, { cwd: ROOT, stdio: 'inherit' });
// Get posts written on the website before rebuilding, so they are not overwritten.
if (process.argv.includes('--push')) git('pull', '--ff-only', 'origin', 'main');

fs.mkdirSync(MEDIA, { recursive: true });
const previous = path.join(OUT, 'posts.json');
const old = fs.existsSync(previous) ? JSON.parse(fs.readFileSync(previous, 'utf8')) : { posts: [] };
const online = old.posts.filter((p) => p.online); // written or edited on the website
const deleted = old.deleted || [];                // deleted on the website
const handledOnline = new Set([...deleted, ...online.map((p) => p.id + '-' + p.createdAt)]);

const keep = new Set();
const skipped = [];
let total = 0;

const posts = db.prepare(`
  SELECT p.id, p.title, p.caption, p.created_at, u.display_name AS author
  FROM posts p JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC, p.id DESC`).all().filter((p) => !handledOnline.has(p.id + '-' + p.created_at)).map((p) => {
  const media = [];
  for (const m of db.prepare('SELECT id, kind, filename, original_name FROM media WHERE post_id = ? ORDER BY position, id').all(p.id)) {
    const src = path.join(UPLOAD_DIR, m.filename);
    const size = fs.existsSync(src) ? fs.statSync(src).size : -1;
    if (size < 0 || size > MAX_FILE) {
      skipped.push(`"${m.original_name}" in "${p.title}" (${size < 0 ? 'file missing' : 'over 100 MB'})`);
      continue;
    }
    const dest = path.join(MEDIA, m.filename);
    if (!fs.existsSync(dest)) fs.copyFileSync(src, dest);
    keep.add(m.filename);
    total += size;
    media.push({ id: m.id, kind: m.kind, url: 'media/' + m.filename });
  }
  return { id: p.id, title: p.title, author: p.author, createdAt: p.created_at, body: p.caption, media };
});

// Keep posts (and their files) that were written or edited on the website itself.
for (const p of online) {
  for (const m of p.media) {
    const name = path.basename(m.url);
    keep.add(name);
    if (fs.existsSync(path.join(MEDIA, name))) total += fs.statSync(path.join(MEDIA, name)).size;
  }
  posts.push(p);
}
posts.sort((a, b) => b.createdAt - a.createdAt);

// Drop files belonging to deleted posts.
for (const f of fs.readdirSync(MEDIA)) if (!keep.has(f)) fs.unlinkSync(path.join(MEDIA, f));

fs.writeFileSync(path.join(OUT, 'posts.json'),
  JSON.stringify({ siteTitle: process.env.SITE_TITLE || 'Our Story', posts, deleted }));
fs.copyFileSync(path.join(ROOT, 'static', 'index.html'), path.join(OUT, 'index.html'));
for (const f of ['login.html', 'write.html', 'github.js']) fs.copyFileSync(path.join(ROOT, 'static', f), path.join(OUT, f));
for (const f of ['app.js', 'style.css']) fs.copyFileSync(path.join(ROOT, 'public', f), path.join(OUT, f));
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');

// Tag script/style links with a content hash, so browsers never mix old cached files with new pages.
for (const page of ['index.html', 'login.html', 'write.html']) {
  const file = path.join(OUT, page);
  const html = fs.readFileSync(file, 'utf8').replace(/(src|href)="(app\.js|github\.js|style\.css)"/g, (_, attr, name) => {
    const text = fs.readFileSync(path.join(OUT, name), 'utf8').replace(/\r\n/g, '\n');
    return `${attr}="${name}?v=${require('crypto').createHash('sha1').update(text).digest('hex').slice(0, 8)}"`;
  });
  fs.writeFileSync(file, html);
}

console.log(`Built ${posts.length} post(s), ${keep.size} file(s), ${(total / 1e6).toFixed(1)} MB into docs/`);
if (skipped.length) console.log('NOT included:\n  ' + skipped.join('\n  '));
if (total > MAX_SITE) { console.error('Too big for GitHub Pages (about 1 GB). Nothing was pushed.'); process.exit(1); }

if (process.argv.includes('--push')) {
  git('add', '-A', '--', 'docs');
  const changed = execFileSync('git', ['status', '--porcelain', '--', 'docs'], { cwd: ROOT }).toString().trim();
  if (changed) git('commit', '-m', 'Publish site', '--', 'docs');
  git('push', 'origin', 'main');
  console.log('Pushed. GitHub Pages usually updates within a few minutes.');
}
