# Writing and maintaining the blog

## A new post

1. Create `content/posts/<name>.md`. The file name becomes the address: `my-post.md` is published at `/posts/my-post/`.
2. Optionally add a hero image at `images/<name>.png` (see "Images").
3. Preview with `zola serve`, then commit and push to `main`.

That is all. The home page card, the tag button, the RSS item, the sitemap entry, the reading time and the share preview are generated.

### Template

````markdown
+++
title = "The Title: As It Appears in Search Results"
description = "One sentence. It is the card text, the search snippet and the share preview."
date = 2027-01-15

[extra]
tag = "Architecture"
title_lines = ["The Title:", "As It Appears on the Page"]
hero = "images/my-post.png"
hero_alt = "What the image shows, for someone who cannot see it"
+++

The opening paragraph.

## A section

Text with `inline code`, **bold**, and a [link](https://example.com).

```rust
fn main() {
    println!("highlighted when the site is built");
}
```
````

| Field | Required | Notes |
|---|---|---|
| `title` | yes | Page title, card title, feed title. |
| `description` | yes | One sentence. |
| `date` | yes | `YYYY-MM-DD`. A date in the future is still published. |
| `extra.tag` | yes | One tag. A new tag gets its own filter button on the home page; the build fails with a message if it is missing. |
| `extra.title_lines` | no | The heading split in two lines; the second is cyan. Without it the title is one line. |
| `extra.hero`, `extra.hero_alt` | no | Without an image the post has no hero, and its card and share preview use the default image in `zola.toml`. |
| `draft = true` | no | Keeps the post out of the published site. `zola serve --drafts` shows it. |

Do not set `aliases` or `extra.guid` on a new post. The thirteen posts that predate the move carry them so that their old `.html` addresses and their feed ids keep working; leave those lines alone.

### Code blocks

Name the language after the opening fence (` ```rust `, ` ```bash `, ` ```yaml `, ` ```text ` for none). An unknown language fails the build rather than publishing an uncoloured block.

Write code as it is: `Vec<u8>` and `&str` need no escaping.

One rule: a Markdown file is also read as a template, so `{{`, `{%` and `{#` mean something to Zola. When a post has to show them (GitHub Actions expressions, Jinja, Helm), wrap the block:

````markdown
{% raw %}
```yaml
run: echo "${{ github.sha }}"
```
{% endraw %}
````

### Callout

```markdown
{% <callout title="PRO-TIP: MTLS IS NOT ENOUGH"> %}
The text of the callout. **Markdown** works here.
{% </callout> %}
```

Add `variant="note"` for the violet version. Keep a blank line before and after the block.

### Playground

A box of text the reader can edit and run through the demo engine.

```markdown
{% <playground title="POLICY SIMULATOR v1.0 [WASM]" engine="evaluate" button="RUN SIMULATION" placeholder="Ready to evaluate..." description="Tweak the `trust_score` and run it."> %}
{
    "trust_score": 85
}
{% </playground> %}
```

`engine` is `evaluate` (passes when `"trust_score":` is 80 or more), `encrypt` (an XOR demonstration, labelled as not being encryption) or `genkey`. The starting text must not contain a blank line.

The engine is a demonstration. It encrypts nothing and verifies nothing, and its output says so. Do not present it in a post as doing either.

### Tables

Ordinary Markdown tables. For the green and red cells: `<span class="good">Low</span>`, `<span class="bad">High</span>`.

## Images

- One image per post, in `images/`, named after the post. PNG or JPEG, at least 1600 px wide, 16:9 or square.
- Commit the full-size file. The build makes the smaller versions: the card thumbnail, two sizes for the post, and the 1200×630 share preview. Nothing needs compressing by hand.
- Style: dark, with neon accents (cyan `#00F5FF`, violet `#BF00FF`).
- Always write `hero_alt`.
- An image inside the text goes in `static/` (for example `static/figures/x.png`, written as `![what it shows](/figures/x.png)`).

## The look

The "Cyber-Security Noir" identity is the brand: dark background, cyan and violet accents, glass panels, Outfit for text and JetBrains Mono for code and headings, the scramble effect on headings. Keep it.

- The design lives in `static/styles.css`; the layouts are in `templates/`. The header, footer and `<head>` exist once, in `templates/base.html`.
- No inline `style="…"`, `<style>` or `<script>` in a template or a post, and nothing loaded from another site. The page's security policy blocks them, and `scripts/check-built-site.py` fails the deploy if one appears. Add a class to `styles.css` instead.
- Fonts are in `static/fonts/` (Latin subset, under the Open Font License, whose text is beside them).

## Checks

```bash
zola check --skip-external-links   # every internal link resolves
zola build                         # writes public/
python3 scripts/check-built-site.py
```

The deploy runs all three and publishes only if they pass. `zola check` without the flag also tries every external link, which is worth running before publishing a post with many links.

`zola serve` loosens the security policy slightly so that its live reload works. To see the site exactly as it is published, with the full policy in force:

```bash
zola build --base-url http://127.0.0.1:8000 --output-dir /tmp/site --force
python3 -m http.server 8000 --bind 127.0.0.1 --directory /tmp/site
```

## The demo engine

`wasm-engine/src/lib.rs` is the Rust behind the console and the playgrounds. `static/scripts.js` holds the same four functions in JavaScript for a browser that cannot load WebAssembly. Change both together, so a reader gets the same answer either way.

```bash
./wasm-engine/build.sh    # tests, builds, and copies the two files into static/wasm/
```

It needs Rust with the `wasm32-unknown-unknown` target and `wasm-pack`. Commit the two files in `static/wasm/`: the deploy does not build Rust.

## Deploying

`git push origin main` runs `.github/workflows/deploy.yml`: it downloads a pinned, checksum-verified Zola, checks links, builds, runs the built-site check, and publishes `public/` to GitHub Pages. A pull request gets the same build and checks without publishing.

- **Zola version**: `ZOLA_VERSION` and `ZOLA_SHA256` at the top of the workflow. Change both together.
- **Actions** are pinned to commits; Dependabot proposes updates weekly.
- **Repository setting**: Settings → Pages → Source must be "GitHub Actions". With "Deploy from a branch" GitHub would publish the repository's files instead of the built site.

## Distribution

Privacy first: no trackers and no newsletter platform. The RSS feed (`/rss.xml`, full text) is how readers subscribe; new posts are also shared by hand on GitHub and LinkedIn.
