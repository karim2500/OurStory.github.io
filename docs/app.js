// Shared helpers + header
const $ = (sel, root = document) => root.querySelector(sel);
function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  for (const k of kids) n.append(k);
  return n;
}
const fmtDate = (ms) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
const fmtSize = (b) => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';

// ---- Post text: tiny, safe formatting. Everything is built with DOM nodes (no innerHTML). ----
// Supported: blank-line paragraphs, "# " / "## " headings, **bold**, *italic*, [text](https://link),
// and ![](m:ID) on its own line to place an attached photo/video right there in the story.
function inline(text) {
  const frag = document.createDocumentFragment();
  const re = /\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) frag.append(text.slice(last, m.index));
    if (m[1]) frag.append(el('strong', { textContent: m[1] }));
    else if (m[2]) frag.append(el('em', { textContent: m[2] }));
    else frag.append(el('a', { href: m[4], textContent: m[3], target: '_blank', rel: 'noopener noreferrer' }));
    last = re.lastIndex;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}

function openLightbox(src) {
  const box = el('div', { className: 'lightbox', onclick: () => box.remove() }, el('img', { src }));
  document.addEventListener('keydown', function esc(e) { if (e.key === 'Escape') { box.remove(); document.removeEventListener('keydown', esc); } });
  document.body.append(box);
}

function mediaNode(m, alt) {
  return el('figure', { className: 'item' }, m.kind === 'image'
    ? el('img', { src: m.url, loading: 'lazy', alt: alt || '', onclick: () => openLightbox(m.url) })
    : el('video', { src: m.url, controls: true, preload: 'metadata', playsInline: true }));
}

// Returns a container with the story. Attached media not placed inline are shown after the text.
function renderBody(body, media, alt) {
  const root = el('div', { className: 'story' });
  const byId = new Map(media.map((m) => [m.id, m]));
  const used = new Set();
  for (const block of String(body || '').split(/\n{2,}/)) {
    const text = block.trim();
    if (!text) continue;
    const img = /^!\[\]\(m:(\d+)\)$/.exec(text);
    if (img) {
      const m = byId.get(Number(img[1]));
      if (m && !used.has(m.id)) { used.add(m.id); root.append(mediaNode(m, alt)); }
      continue;
    }
    const h = /^(#{1,2})\s+(.+)$/.exec(text);
    if (h && !text.includes('\n')) { root.append(el(h[1].length === 1 ? 'h2' : 'h3', {}, inline(h[2]))); continue; }
    const p = el('p');
    text.split('\n').forEach((line, i) => { if (i) p.append(el('br')); p.append(inline(line)); });
    root.append(p);
  }
  const rest = media.filter((m) => !used.has(m.id));
  if (rest.length) root.append(el('div', { className: 'gallery' }, ...rest.map((m) => mediaNode(m, alt))));
  return root;
}

// One post, drawn as a panel — identical on the home feed and on a post's own page.
function postPanel(p, user, { permalink = true, href = '/post/' + p.id, editHref = '/studio?edit=' + p.id } = {}) {
  const when = el(permalink ? 'a' : 'span', { className: 'when', textContent: fmtDate(p.createdAt) });
  if (permalink) when.href = href;
  const head = el('div', { className: 'post-head' },
    el('div', { className: 'avatar', textContent: (p.author || '?').trim().charAt(0).toUpperCase() }),
    el('div', { className: 'who' }, el('strong', { textContent: p.author }), when),
    ...(user ? [el('a', { className: 'edit-link', href: editHref, textContent: 'Edit' })] : []));
  return el('article', { className: 'panel post-card' }, head,
    el('h2', { className: 'post-title', textContent: p.title }), renderBody(p.body, p.media, p.title));
}

async function api(url, opts = {}) {
  const headers = { 'X-Requested-With': 'vlog', ...(opts.headers || {}) };
  if (opts.json) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(opts.json); }
  const res = await fetch(url, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

async function initHeader() {
  const { user, siteTitle } = await api('/api/me');
  const nav = $('header.site nav');
  $('.brand').textContent = siteTitle;
  nav.replaceChildren(el('a', { href: '/', textContent: 'Home' }));
  if (user) {
    nav.append(el('a', { href: '/studio', className: 'btn', textContent: '+ New post' }));
    nav.append(el('button', { textContent: 'Log out', onclick: async () => { await api('/api/logout', { method: 'POST' }); location.href = '/'; } }));
  } else {
    nav.append(el('a', { href: '/login', textContent: 'Log in' }));
  }
  return { user, siteTitle };
}
