#!/usr/bin/env python3
"""Checks the built site (public/) for the things the page's security policy
and the reader's privacy depend on. Run after `zola build`; the deploy
workflow runs it before it publishes.

It fails when a built page:
  - loads anything from another site (script, style, image, font, frame);
  - has an inline <script> (other than a JSON-LD data block), an inline
    <style>, a style="" attribute or an on*="" handler, all of which the
    Content-Security-Policy in templates/base.html would block;
  - has no Content-Security-Policy (redirect pages are exempt: they hold no
    script and no style), or one loosened the way `zola serve` loosens it;
  - opens a link in a new tab without rel="noopener".
It also fails when a stylesheet imports or loads anything by an absolute
address.
"""
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else "public")
LOADS = {  # tag -> attributes that make the browser fetch something
    "script": ["src"], "img": ["src", "srcset"], "iframe": ["src"],
    "source": ["src", "srcset"], "video": ["src", "poster"], "audio": ["src"],
    "embed": ["src"], "object": ["data"], "link": ["href"],
}
# <link> relations that only name an address and fetch nothing.
LINK_NO_FETCH = {"canonical", "alternate"}


class Page(HTMLParser):
    def __init__(self, origin):
        super().__init__(convert_charrefs=True)
        self.origin = origin
        self.problems = []
        self.has_csp = False
        self.is_redirect = False

    def external(self, url):
        url = url.strip()
        if url.startswith("//"):
            return True
        m = re.match(r"[a-zA-Z][a-zA-Z0-9+.-]*:", url)
        if not m:
            return False  # a path on this site
        if url.startswith("data:"):
            return True  # the policy allows no data: sources
        return not (url == self.origin or url.startswith(self.origin + "/"))

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v or "") for k, v in attrs}
        line = self.getpos()[0]
        if tag == "meta":
            equiv = a.get("http-equiv", "").lower()
            if equiv == "content-security-policy":
                self.has_csp = True
                loose = {"'unsafe-inline'", "'unsafe-eval'", "*", "ws:", "http:", "https:", "data:"}
                found = sorted(loose & set(a.get("content", "").replace(";", " ").split()))
                if found:
                    self.problems.append(f"line {line}: the policy allows {' '.join(found)}")
            if equiv == "refresh":
                self.is_redirect = True
        if tag == "script" and "src" not in a and a.get("type") != "application/ld+json":
            self.problems.append(f"line {line}: inline <script>")
        if tag == "style":
            self.problems.append(f"line {line}: inline <style>")
        if "style" in a:
            self.problems.append(f"line {line}: style attribute on <{tag}>")
        for name in a:
            if name.startswith("on"):
                self.problems.append(f"line {line}: {name} handler on <{tag}>")
        if tag == "link" and set(a.get("rel", "").lower().split()) & LINK_NO_FETCH:
            pass
        else:
            for attr in LOADS.get(tag, []):
                for part in a.get(attr, "").split(","):
                    url = part.strip().split(" ")[0]
                    if url and self.external(url):
                        self.problems.append(f"line {line}: <{tag} {attr}> loads {url}")
        if tag == "a" and a.get("target") == "_blank" and "noopener" not in a.get("rel", ""):
            self.problems.append(f"line {line}: target=_blank link without rel=noopener")


def main():
    if not ROOT.is_dir():
        sys.exit(f"{ROOT} does not exist: run `zola build` first")
    origin = None
    for line in Path("zola.toml").read_text().splitlines():
        m = re.match(r'\s*base_url\s*=\s*"([^"]+)"', line)
        if m:
            origin = m.group(1).rstrip("/")
    if not origin:
        sys.exit("zola.toml has no base_url")
    pages = sorted(ROOT.rglob("*.html"))
    if not pages:
        sys.exit(f"{ROOT} holds no pages")
    failed = 0
    for path in pages:
        page = Page(origin)
        page.feed(path.read_text(encoding="utf-8"))
        if not page.has_csp and not page.is_redirect:
            page.problems.append("no Content-Security-Policy")
        for problem in page.problems:
            print(f"{path}: {problem}")
        failed += bool(page.problems)
    for path in sorted(ROOT.rglob("*.css")):
        css = path.read_text(encoding="utf-8")
        found = re.findall(r"@import[^;]*;", css)
        found += [u for u in re.findall(r"url\(\s*['\"]?([^'\")]+)", css)
                  if re.match(r"([a-zA-Z][a-zA-Z0-9+.-]*:|//)", u)]
        for item in found:
            print(f"{path}: loads from outside the site: {item.strip()}")
        failed += bool(found)
    if failed:
        sys.exit(f"{failed} files failed")
    print(f"{len(pages)} pages checked: no third-party loads, nothing the policy blocks")


if __name__ == "__main__":
    main()
