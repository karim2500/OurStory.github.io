// Usage: node scripts/create-user.js <username> <password> [display name]
// Only accounts created here can upload. There is no public sign-up.
const crypto = require('crypto');
const { db } = require('../db');

const args = process.argv.slice(2);
const force = args.includes('--allow-weak');
const [username, password, ...nameParts] = args.filter((a) => a !== '--allow-weak');
if (!username || !password) {
  console.error('Usage: node scripts/create-user.js <username> <password> [display name] [--allow-weak]');
  process.exit(1);
}
if (password.length < 8 && !force) {
  console.error('Password must be at least 8 characters (use --allow-weak to override).');
  process.exit(1);
}

const salt = crypto.randomBytes(16);
const hash = crypto.scryptSync(password, salt, 64);
const passHash = `${salt.toString('hex')}:${hash.toString('hex')}`;
const displayName = nameParts.join(' ') || username;

const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
if (existing) {
  db.prepare('UPDATE users SET pass_hash = ?, display_name = ? WHERE id = ?').run(passHash, displayName, existing.id);
  console.log(`Updated user "${username}".`);
} else {
  db.prepare('INSERT INTO users (username, display_name, pass_hash) VALUES (?, ?, ?)').run(username, displayName, passHash);
  console.log(`Created user "${username}".`);
}
