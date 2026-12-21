# Evan Helbig | Personal Blog

Notes on software, systems and security, in a "Cyber-Security Noir" design.

Live at [blog.evanhelbig.com](https://blog.evanhelbig.com). Source: [github.com/ehelbig1/blog](https://github.com/ehelbig1/blog).

## How it works

Posts are Markdown files. [Zola](https://www.getzola.org) turns them into a static site, and GitHub Actions publishes that site to GitHub Pages on every push to `main`.

- **One file per post.** The home page, the feed, the sitemap and the share previews are generated from it.
- **Nothing loaded from other sites.** Fonts are served from this site, code is highlighted when the site is built, and there are no analytics. A Content-Security-Policy on every page enforces it.
- **Small pages.** Images are resized when the site is built, and the WebAssembly demo engine loads only when a reader opens the console or runs a demo.
- **Old addresses still work.** Every `/posts/<name>.html` address from before the move redirects to the new page, and feed readers see no duplicate items.

## Write a post

```bash
brew install zola        # once (version 0.23 or newer)
zola serve               # preview at http://127.0.0.1:1111, reloads as you type
```

Add `content/posts/<name>.md`, and optionally an image at `images/<name>.png`. [GUIDE.md](./GUIDE.md) has the template and everything a post can use.

```bash
zola build && python3 scripts/check-built-site.py   # the checks the deploy runs
git add -A && git commit -m "post: <name>" && git push origin main
```

## Layout

```text
├── zola.toml            # Site settings (address, title, links)
├── content/posts/       # The posts, one Markdown file each
├── images/              # One full-size image per post (resized at build)
├── templates/           # Page layouts: base, home, post, 404, feed, sitemap
│   └── components.html  # The callout and playground blocks posts can use
├── static/              # Served as-is: styles.css, scripts.js, fonts, favicon, CNAME
│   └── wasm/            # The built demo engine (committed)
├── wasm-engine/         # Rust source of the demo engine, and build.sh
├── scripts/             # check-built-site.py
└── .github/             # Deploy workflow, engine tests, Dependabot
```

`public/` (the built site) and `static/processed_images/` (the resized-image cache) are generated and not committed.
