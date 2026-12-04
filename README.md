# Our Story — vlog site

Anyone can watch. Only accounts you create can post (there is no public sign-up).

## First-time setup
    npm install
    node scripts/create-user.js yourname "a-strong-password" "Your Name"
    node scripts/create-user.js partner "another-strong-password" "Partner Name"
    npm start        # http://localhost:3000

Log in at /login, then use "New post" to upload photos and videos.

## Options (environment variables)
- `PORT` (default 3000)
- `SITE_TITLE` (default "Our Story")
- `DATA_DIR` (default ./data) — the database and all uploads live here; back it up.

## About "no size limits"
The site puts no limit on file size: uploads stream straight to disk (tested with a 600 MB file).
The real limit is free disk space on the host, plus any limit of a proxy in front of it
(e.g. Cloudflare's free plan caps requests at 100 MB, so avoid proxying uploads through it).

## Publishing it online
Needs a host that runs Node 22.13+ with a persistent disk (a VPS, or Fly.io/Railway with a volume).
Serve over HTTPS; login cookies are marked Secure automatically behind an HTTPS proxy.

## Writing posts
"New post" opens a writer: title, date (set it to the month you're recapping), and a long story.
Formatting: blank line = new paragraph, `# Heading`, `**bold**`, `*italic*`, `[text](https://link)`.
Upload photos/videos, then press "Insert in story" on a file to place it inside the text; files you
don't place show in a gallery under the story. Posts can be text-only, and every post has an Edit page.

## GitHub Pages (read-only copy, online 24/7)
Write posts on your PC (`npm start`, http://localhost:3000), then:

    npm run build-pages   # builds docs/ only; nothing leaves your PC
    npm run publish       # builds and pushes docs/ to GitHub: posts and photos become PUBLIC

One-time setup on GitHub: Settings → Pages → Deploy from a branch → `main`, folder `/docs`.
Limits: files over 100 MB are skipped, and the whole site must stay under about 1 GB.
Deleted posts stay in the repository's history. Photos may carry location data from your phone.

## Posting from the website
The public site has a "Log in" page that takes a GitHub access key (fine-grained token for this repository,
Contents: read and write). Posts made there are committed straight to `docs/`. Never commit a key.
`npm run publish` pulls first and keeps online posts, edits and deletions. A post edited or deleted online
is no longer updated from the PC copy (localhost keeps the old version).
