// Login and posting for the GitHub Pages site. "Logging in" means giving the browser a GitHub
// access key; posts are saved by committing to this repository. No key is ever stored in the repo.
const REPO = 'karim2500/OurStory.github.io';
const BRANCH = 'main';
const KEY_NAME = 'ourstory-github-key';
const MAX_FILE = 50 * 1024 * 1024;

const getKey = () => localStorage.getItem(KEY_NAME) || sessionStorage.getItem(KEY_NAME);
function setKey(key, remember) {
  clearKey();
  (remember ? localStorage : sessionStorage).setItem(KEY_NAME, key);
}
function clearKey() { localStorage.removeItem(KEY_NAME); sessionStorage.removeItem(KEY_NAME); }

async function gh(path, { method = 'GET', body, raw = false, key = getKey() } = {}) {
  const res = await fetch('https://api.github.com/repos/' + REPO + path, {
    method,
    cache: 'no-store',
    headers: { Authorization: 'Bearer ' + key, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = new Error(
      res.status === 401 ? 'That access key is wrong or has expired.'
        : res.status === 403 || res.status === 404 ? 'This access key is not allowed to change the website.'
          : 'GitHub error ' + res.status + '. Please try again.');
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function checkKey(key) {
  const repo = await gh('', { key });
  if (!repo.permissions || !repo.permissions.push) throw new Error('This access key cannot change the website.');
}

// Make one commit. `change(data)` edits the list of posts and returns extra file changes.
// Posts are re-read on every attempt, so two people posting at once don't overwrite each other.
async function commitPosts(message, change) {
  for (let attempt = 1; ; attempt++) {
    const ref = await gh('/git/ref/heads/' + BRANCH);
    const head = ref.object.sha;
    const commit = await gh('/git/commits/' + head);
    const data = await gh('/contents/docs/posts.json?ref=' + head, { raw: true });
    const files = change(data);
    const tree = await gh('/git/trees', { method: 'POST', body: {
      base_tree: commit.tree.sha,
      tree: [...files, { path: 'docs/posts.json', mode: '100644', type: 'blob', content: JSON.stringify(data) }],
    } });
    const next = await gh('/git/commits', { method: 'POST', body: { message, tree: tree.sha, parents: [head] } });
    try {
      await gh('/git/refs/heads/' + BRANCH, { method: 'PATCH', body: { sha: next.sha } });
      return data;
    } catch (e) {
      if (e.status !== 422 || attempt >= 3) throw e;
    }
  }
}

const toBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result.slice(r.result.indexOf(',') + 1));
  r.onerror = () => reject(new Error('Could not read ' + file.name));
  r.readAsDataURL(file);
});
