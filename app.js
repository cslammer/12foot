'use strict';

/* ===========================================================================
 * PaywallReader — static, client-side article reader for GitHub Pages.
 *
 * Flow: fetch page HTML through a CORS proxy (no backend on Pages) -> extract
 * the article with Mozilla Readability + JSON-LD -> sanitize -> render clean.
 * ========================================================================= */

/* --- Configuration --------------------------------------------------------
 * CORS proxies, tried in order. A static site can't fetch cross-origin pages
 * directly, so we route through a proxy. These are free, third-party services
 * that may rate-limit or disappear — add your own (e.g. a self-hosted
 * Cloudflare Worker / Vercel function) to the FRONT of this list for
 * reliability. Each entry maps a target URL to a proxied URL. */
const PROXIES = [
  (url) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
  (url) => `https://api.codetabs.com/v1/proxy/?quest=${encodeURIComponent(url)}`,
  (url) => `https://corsproxy.io/?url=${encodeURIComponent(url)}`,
  (url) => `https://thingproxy.freeboard.io/fetch/${url}`,
];

const FETCH_TIMEOUT_MS = 20000;
const MIN_HTML_LENGTH = 500;      // shorter than this = probably an error page
const PREF_THEME = 'pr.theme';
const PREF_FONT = 'pr.font';

/* --- Element references --------------------------------------------------- */
const $ = (sel) => document.querySelector(sel);
const els = {};

/* --- Status helper -------------------------------------------------------- */
function setStatus(message, kind) {
  if (!els.status) return;
  els.status.textContent = message || '';
  els.status.className = 'status' + (kind ? ' status--' + kind : '');
  els.status.hidden = !message;
}

/* --- URL handling --------------------------------------------------------- */
function normalizeUrl(raw) {
  if (!raw) return '';
  let s = String(raw).trim();
  if (!s) return '';
  const scheme = s.match(/^([a-z][a-z0-9+.-]*):\/\//i);
  if (scheme) {
    if (!/^https?$/i.test(scheme[1])) return ''; // reject ftp:, file:, etc.
  } else {
    s = 'https://' + s; // bare domain like "bbc.com/news"
  }
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
  } catch (_) {
    return '';
  }
}

/* --- Networking: try each proxy until one returns usable HTML -------------- */
async function fetchThroughProxies(targetUrl) {
  let lastError;
  for (let i = 0; i < PROXIES.length; i++) {
    setStatus(`Fetching article… (source ${i + 1} of ${PROXIES.length})`, 'loading');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(PROXIES[i](targetUrl), {
        signal: controller.signal,
        redirect: 'follow',
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      if (text && text.trim().length >= MIN_HTML_LENGTH) return text;
      throw new Error('Empty or too-short response');
    } catch (err) {
      lastError = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('All sources failed');
}

/* --- JSON-LD helpers: many sites embed the full article for search engines,
 * which lets us recover text that a soft paywall hides in the visible DOM. -- */
function eachJsonLd(doc, visit) {
  doc.querySelectorAll('script[type="application/ld+json"]').forEach((node) => {
    let data;
    try {
      data = JSON.parse(node.textContent);
    } catch (_) {
      return;
    }
    visit(data);
  });
}

function findLongestArticleBody(node, state) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((n) => findLongestArticleBody(n, state));
    return;
  }
  if (typeof node.articleBody === 'string' && node.articleBody.length > state.best.length) {
    state.best = node.articleBody;
  }
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (v && typeof v === 'object') findLongestArticleBody(v, state);
  }
}

function extractJsonLdBody(doc) {
  const state = { best: '' };
  eachJsonLd(doc, (data) => findLongestArticleBody(data, state));
  return state.best;
}

function findAuthor(node) {
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node)) {
    for (const n of node) { const r = findAuthor(n); if (r) return r; }
    return '';
  }
  if (node.author) {
    const a = node.author;
    if (typeof a === 'string') return a;
    if (Array.isArray(a)) {
      return a.map((x) => (x && x.name) || (typeof x === 'string' ? x : '')).filter(Boolean).join(', ');
    }
    if (a.name) return a.name;
  }
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (v && typeof v === 'object') { const r = findAuthor(v); if (r) return r; }
  }
  return '';
}

function extractJsonLdAuthor(doc) {
  let author = '';
  eachJsonLd(doc, (data) => { if (!author) author = findAuthor(data); });
  return author;
}

/* --- Turn plain article text into simple paragraph HTML ------------------- */
function paragraphsToHtml(text) {
  const escape = (s) => s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return text
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escape(p)}</p>`)
    .join('\n') || `<p>${escape(text)}</p>`;
}

/* --- Core extraction ------------------------------------------------------ */
function extractFromHtml(html, sourceUrl) {
  const doc = new DOMParser().parseFromString(html, 'text/html');

  // A <base> lets Readability resolve relative image/link URLs to absolute.
  if (sourceUrl) {
    try {
      const base = doc.createElement('base');
      base.href = sourceUrl;
      (doc.head || doc.documentElement).prepend(base);
    } catch (_) { /* ignore */ }
  }

  // Read JSON-LD before Readability mutates the document.
  const docTitle = doc.title || '';
  const ldBody = extractJsonLdBody(doc);
  const ldAuthor = extractJsonLdAuthor(doc);

  if (typeof Readability === 'undefined') {
    throw new Error('Readability failed to load — a content blocker may be blocking the CDN');
  }

  const article = new Readability(doc).parse();
  const readText = (article && article.textContent || '').trim();
  let contentHtml = (article && article.content) || '';

  // Prefer the SEO-embedded body when it's substantially longer than what was
  // visible in the DOM (a strong signal of a soft paywall / truncation).
  if (ldBody && ldBody.length > Math.max(1200, readText.length * 1.4)) {
    contentHtml = paragraphsToHtml(ldBody);
  } else if (!contentHtml && ldBody) {
    contentHtml = paragraphsToHtml(ldBody);
  }

  if (!contentHtml || !contentHtml.trim()) {
    throw new Error('No article text could be extracted from this page');
  }

  return {
    title: (article && article.title) || docTitle || 'Untitled',
    byline: (article && article.byline) || ldAuthor || '',
    siteName: (article && article.siteName) || '',
    contentHtml,
  };
}

/* --- Rendering ------------------------------------------------------------ */
function renderArticle(data, sourceUrl) {
  if (typeof DOMPurify === 'undefined') {
    throw new Error('Sanitizer failed to load — a content blocker may be blocking the CDN');
  }

  els.title.textContent = data.title;

  els.meta.innerHTML = '';
  const bits = [data.byline, data.siteName].filter(Boolean);
  if (bits.length) {
    const span = document.createElement('span');
    span.textContent = bits.join(' · ');
    els.meta.appendChild(span);
  }
  if (sourceUrl) {
    const link = document.createElement('a');
    link.href = sourceUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'View original ↗';
    els.meta.appendChild(link);
  }

  // Strip inline styles for a consistent reader look; drop scripts/handlers.
  els.content.innerHTML = DOMPurify.sanitize(data.contentHtml, {
    FORBID_TAGS: ['style'],
    FORBID_ATTR: ['style'],
  });
  els.content.querySelectorAll('a[href]').forEach((a) => {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  });

  els.intro.hidden = true;
  els.reader.hidden = false;
  setStatus('');
  window.scrollTo(0, 0);
}

/* --- Actions -------------------------------------------------------------- */
async function readUrl(rawUrl) {
  const url = normalizeUrl(rawUrl);
  if (!url) {
    setStatus('Please enter a valid http(s) link.', 'error');
    return;
  }
  els.url.value = url;
  setStatus('Fetching article…', 'loading');
  try {
    const html = await fetchThroughProxies(url);
    setStatus('Extracting readable text…', 'loading');
    const data = extractFromHtml(html, url);
    renderArticle(data, url);
    syncQueryParam(url);
  } catch (err) {
    console.error(err);
    setStatus(
      `Couldn’t load this automatically (${err.message}). ` +
      'Try the “Paste the page’s HTML” option below, or open the original.',
      'error'
    );
  }
}

function readPasted() {
  const html = els.html.value;
  if (!html || html.trim().length < 50) {
    setStatus('Paste the page’s HTML first.', 'error');
    return;
  }
  const sourceUrl = normalizeUrl(els.url.value);
  try {
    const data = extractFromHtml(html, sourceUrl || undefined);
    renderArticle(data, sourceUrl || '');
  } catch (err) {
    console.error(err);
    setStatus('Couldn’t extract text: ' + err.message, 'error');
  }
}

function resetView() {
  els.reader.hidden = true;
  els.intro.hidden = false;
  els.content.innerHTML = '';
  setStatus('');
  syncQueryParam(null);
  els.url.focus();
}

/* Keep the address bar in sync so a reading view is shareable / reloadable. */
function syncQueryParam(url) {
  try {
    const u = new URL(location.href);
    if (url) u.searchParams.set('url', url);
    else u.searchParams.delete('url');
    history.replaceState(null, '', u);
  } catch (_) { /* ignore */ }
}

/* --- Preferences: theme + font size --------------------------------------- */
let fontScale = 1;

function applyTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
  if (els.themeBtn) els.themeBtn.textContent = t === 'dark' ? '☀' : '☾';
  try { localStorage.setItem(PREF_THEME, t); } catch (_) {}
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme');
  applyTheme(current === 'dark' ? 'light' : 'dark');
}

function applyFont(scale) {
  fontScale = Math.min(1.7, Math.max(0.8, Math.round(scale * 100) / 100));
  document.documentElement.style.setProperty('--reader-font', fontScale + 'em');
  try { localStorage.setItem(PREF_FONT, String(fontScale)); } catch (_) {}
}

/* --- Init ----------------------------------------------------------------- */
function init() {
  els.form = $('#url-form');
  els.url = $('#url-input');
  els.pasteToggle = $('#paste-toggle');
  els.pasteSection = $('#paste-section');
  els.pasteForm = $('#paste-form');
  els.html = $('#html-input');
  els.status = $('#status');
  els.intro = $('#intro');
  els.reader = $('#reader');
  els.title = $('#article-title');
  els.meta = $('#article-meta');
  els.content = $('#article-content');
  els.themeBtn = $('#theme-btn');

  // Restore preferences.
  let savedTheme = null;
  try { savedTheme = localStorage.getItem(PREF_THEME); } catch (_) {}
  if (!savedTheme && window.matchMedia) {
    savedTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  applyTheme(savedTheme || 'light');

  let savedFont = 1;
  try { savedFont = parseFloat(localStorage.getItem(PREF_FONT)); } catch (_) {}
  applyFont(Number.isFinite(savedFont) ? savedFont : 1);

  // Wire up events.
  els.form.addEventListener('submit', (e) => { e.preventDefault(); readUrl(els.url.value); });
  els.pasteForm.addEventListener('submit', (e) => { e.preventDefault(); readPasted(); });
  els.pasteToggle.addEventListener('click', () => {
    const isHidden = els.pasteSection.hidden;
    els.pasteSection.hidden = !isHidden;
    els.pasteToggle.setAttribute('aria-expanded', String(isHidden));
  });

  els.themeBtn.addEventListener('click', toggleTheme);
  $('#font-inc').addEventListener('click', () => applyFont(fontScale + 0.1));
  $('#font-dec').addEventListener('click', () => applyFont(fontScale - 0.1));
  $('#print-btn').addEventListener('click', () => window.print());
  $('#reset-btn').addEventListener('click', resetView);

  const goHome = () => resetView();
  const brand = $('#brand-home');
  brand.addEventListener('click', goHome);
  brand.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHome(); }
  });

  // Deep link / bookmarklet support: ?url=…
  const incoming = new URL(location.href).searchParams.get('url');
  if (incoming) {
    els.url.value = incoming;
    readUrl(incoming);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
