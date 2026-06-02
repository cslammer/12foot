# 📰 PaywallReader

A tiny, **100% static** website that takes a news-article link and shows you a
clean, distraction-free reading view — stripping overlays, pop-ups, cookie
walls, and *soft* paywalls. No build step, no backend, no account. Just drop it
on **GitHub Pages**.

It's essentially "Reader Mode as a website": it runs Mozilla's
[Readability](https://github.com/mozilla/readability) engine (the one behind
Firefox's Reader Mode) in your browser.

---

## ✨ Features

- Paste a URL → get just the article (text + images), nothing else.
- **Soft-paywall recovery:** also reads the article text that sites embed for
  search engines (JSON-LD `articleBody`), which is often hidden behind the
  visible overlay.
- **Manual fallback:** if a site can't be fetched automatically, paste the page
  source and it's still cleaned up.
- Light/dark mode, adjustable text size, print / save-as-PDF.
- Shareable links (`?url=…`) and a one-click **bookmarklet**.
- Zero tracking. Everything happens in your browser.

---

## 🚀 Deploy to GitHub Pages

1. Push these files to a GitHub repo (this one is `12foot`).
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source = Deploy from a branch**.
4. Pick your branch (e.g. `main`) and folder **`/ (root)`**, then **Save**.
5. Wait ~30s. Your site is live at:

   ```
   https://<your-username>.github.io/12foot/
   ```

That's it — it's just `index.html`, `style.css`, and `app.js`. The empty
`.nojekyll` file tells Pages to serve everything as-is.

---

## 🔖 Bookmarklet (one-click "read this")

Make a new browser bookmark with this as the URL (replace the domain with your
own Pages URL). On any article, click it to jump straight into the reader:

```js
javascript:location.href='https://<your-username>.github.io/12foot/?url='+encodeURIComponent(location.href)
```

---

## 🧠 How it works

Because GitHub Pages can only serve static files (no server of our own), the
browser can't fetch other websites directly — they block cross-origin requests
(CORS). So the flow is:

1. **Fetch** the page HTML through a public **CORS proxy**.
2. **Extract** the main article with **Readability**, and pull SEO-embedded
   article text (JSON-LD) as a fallback.
3. **Sanitize** the result with [DOMPurify](https://github.com/cure53/DOMPurify)
   (removes scripts, trackers, inline styles).
4. **Render** it in a clean reader view.

Readability and DOMPurify load from jsDelivr (CDN).

---

## ⚙️ Customizing the fetch proxy

The auto-fetch relies on free, third-party CORS proxies, which can be slow,
rate-limited, or go offline. The list lives at the top of `app.js`:

```js
const PROXIES = [
  (url) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
  (url) => `https://api.codetabs.com/v1/proxy/?quest=${encodeURIComponent(url)}`,
  // …
];
```

For the most reliable experience, **self-host a proxy** (it's a few lines) and
put it first. A minimal Cloudflare Worker:

```js
export default {
  async fetch(request) {
    const target = new URL(request.url).searchParams.get('url');
    if (!target) return new Response('missing url', { status: 400 });
    const res = await fetch(target, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' },
    });
    const body = await res.text();
    return new Response(body, {
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html' },
    });
  },
};
```

Then add `(url) => \`https://your-worker.workers.dev/?url=${encodeURIComponent(url)}\`` to
the front of `PROXIES`. (A server-side proxy can also spoof a crawler
user-agent, which the browser isn't allowed to do.)

---

## ⚠️ Limitations & responsible use

- **Works on _soft_ paywalls** — where the full article is already in the page,
  just hidden by an overlay/pop-up — and on cluttered free articles.
- **Cannot defeat a _hard_ paywall** where the server never sends the article
  text to non-subscribers. No purely in-browser tool can; the words simply
  aren't there to recover.
- Extraction isn't perfect; some pages won't parse cleanly. Use the
  **paste-HTML fallback** when that happens.
- This is intended for personal, convenience reading (like your browser's
  built-in Reader Mode). **Please respect publishers' terms and support the
  journalism you value** — subscribe to the outlets you read often.

---

## 📂 Project structure

```
index.html    Markup + CDN script tags
style.css     Styling (light/dark, reader typography, print)
app.js        Fetch → extract → sanitize → render
.nojekyll     Serve files as-is on GitHub Pages
```

## 📄 License

MIT — see [LICENSE](LICENSE).
