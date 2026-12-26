#!/usr/bin/env python3
"""Standalone static site validator (Python 3 stdlib only)."""

from __future__ import annotations

import json
import re
import sys
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlparse

VOID_ELEMENTS = {
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "param",
    "source",
    "track",
    "wbr",
}

REQUIRED_OG = ("og:title", "og:description", "og:type", "og:url", "og:image")
CSS_URL_RE = re.compile(r"""url\(\s*['"]?([^'")]+)['"]?\s*\)""", re.IGNORECASE)


class SiteHTMLParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.stack: list[tuple[str, tuple[int, int]]] = []
        self.errors: list[str] = []
        self.in_head = False
        self.svg_depth = 0
        self.in_title = False
        self.in_style = False
        self.in_jsonld = False
        self.titles: list[str] = []
        self._title_buf: list[str] = []
        self._style_buf: list[str] = []
        self._jsonld_buf: list[str] = []
        self.styles: list[str] = []
        self.jsonld_blocks: list[str] = []
        self.meta_by_name: dict[str, list[str]] = {}
        self.meta_by_prop: dict[str, list[str]] = {}
        self.canonicals: list[str] = []
        self.local_refs: list[tuple[str, str, str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        tag_l = tag.lower()

        if tag_l == "head":
            self.in_head = True
        elif tag_l == "svg":
            self.svg_depth += 1
        elif tag_l == "title" and self.in_head and self.svg_depth == 0:
            self.in_title = True
            self._title_buf = []
        elif tag_l == "style":
            self.in_style = True
            self._style_buf = []
        elif tag_l == "script" and attr_map.get("type", "").strip().lower() == "application/ld+json":
            self.in_jsonld = True
            self._jsonld_buf = []
        elif tag_l == "meta":
            name = attr_map.get("name", "").strip().lower()
            prop = attr_map.get("property", "").strip().lower()
            content = attr_map.get("content", "").strip()
            if name:
                self.meta_by_name.setdefault(name, []).append(content)
            if prop:
                self.meta_by_prop.setdefault(prop, []).append(content)
        elif tag_l == "link":
            rels = attr_map.get("rel", "").lower().split()
            if "canonical" in rels:
                self.canonicals.append(attr_map.get("href", "").strip())

        for attr in ("href", "src", "poster"):
            val = attr_map.get(attr, "").strip()
            if val:
                self.local_refs.append((tag_l, attr, val))

        srcset = attr_map.get("srcset", "").strip()
        if srcset:
            for item in srcset.split(","):
                candidate = item.strip().split()
                if candidate:
                    self.local_refs.append((tag_l, "srcset", candidate[0]))

        if tag_l not in VOID_ELEMENTS:
            self.stack.append((tag_l, self.getpos()))

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag_l = tag.lower()
        # Treat self-closing tags without pushing onto the balance stack.
        was_svg = tag_l == "svg"
        self.handle_starttag(tag, attrs)
        if tag_l not in VOID_ELEMENTS and self.stack and self.stack[-1][0] == tag_l:
            self.stack.pop()
        if was_svg and self.svg_depth > 0:
            self.svg_depth -= 1

    def handle_endtag(self, tag: str) -> None:
        tag_l = tag.lower()

        if tag_l == "head":
            self.in_head = False
        elif tag_l == "svg" and self.svg_depth > 0:
            self.svg_depth -= 1
        elif tag_l == "title" and self.in_title:
            self.in_title = False
            self.titles.append("".join(self._title_buf).strip())
        elif tag_l == "style" and self.in_style:
            self.in_style = False
            self.styles.append("".join(self._style_buf))
        elif tag_l == "script" and self.in_jsonld:
            self.in_jsonld = False
            self.jsonld_blocks.append("".join(self._jsonld_buf).strip())

        if tag_l in VOID_ELEMENTS:
            self.errors.append(f"Unexpected closing tag </{tag_l}> for void element at {self.getpos()}")
            return

        if not self.stack:
            self.errors.append(f"Unexpected closing tag </{tag_l}> at {self.getpos()}")
            return

        open_tag, open_pos = self.stack.pop()
        if open_tag != tag_l:
            self.errors.append(
                f"Mismatched closing tag </{tag_l}> at {self.getpos()}; expected </{open_tag}> (opened at {open_pos})"
            )

    def handle_data(self, data: str) -> None:
        if self.in_title:
            self._title_buf.append(data)
        if self.in_style:
            self._style_buf.append(data)
        if self.in_jsonld:
            self._jsonld_buf.append(data)

    def finalize(self) -> None:
        for open_tag, open_pos in self.stack:
            self.errors.append(f"Unclosed tag <{open_tag}> opened at {open_pos}")


def is_external_or_special(url: str) -> bool:
    if not url or url.startswith(("#", "//")):
        return True
    parsed = urlparse(url)
    return bool(parsed.scheme or parsed.netloc)


def resolve_local_path(root: Path, base_dir: Path, raw_url: str) -> Path:
    parsed = urlparse(raw_url)
    clean_path = unquote(parsed.path)
    if clean_path.startswith("/"):
        return (root / clean_path.lstrip("/")).resolve()
    return (base_dir / clean_path).resolve()


def check_html(root: Path, site_domain: str | None) -> tuple[list[str], int]:
    errors: list[str] = []
    index_path = root / "index.html"
    if not index_path.is_file():
        return ["Missing index.html"], 0

    content = index_path.read_text(encoding="utf-8")
    parser = SiteHTMLParser()
    parser.feed(content)
    parser.close()
    parser.finalize()

    for err in parser.errors:
        errors.append(f"index.html parse error: {err}")

    # <title>
    if len(parser.titles) != 1 or not parser.titles[0]:
        errors.append(f"index.html must have exactly 1 non-empty <title> in <head>; found {parser.titles!r}")

    # <meta name="description">
    descs = parser.meta_by_name.get("description", [])
    if len(descs) != 1 or not descs[0]:
        errors.append(f"index.html must have exactly 1 non-empty meta[name=description]; found {descs!r}")

    # <link rel="canonical">
    if len(parser.canonicals) != 1 or not parser.canonicals[0].startswith("https://"):
        errors.append(f"index.html must have exactly 1 https:// link[rel=canonical]; found {parser.canonicals!r}")

    # Required og:* tags (present, non-empty, no duplicates)
    for tag in REQUIRED_OG:
        vals = parser.meta_by_prop.get(tag, [])
        if len(vals) != 1 or not vals[0]:
            errors.append(f"index.html must have exactly 1 non-empty meta[property={tag}]; found {vals!r}")

    # No duplicate twitter:* tags and require twitter:card
    tw_cards = parser.meta_by_name.get("twitter:card", [])
    if len(tw_cards) != 1 or not tw_cards[0]:
        errors.append(f"index.html must have exactly 1 non-empty meta[name=twitter:card]; found {tw_cards!r}")
    for name, vals in sorted(parser.meta_by_name.items()):
        if name.startswith("twitter:") and len(vals) > 1:
            errors.append(f"Duplicate meta[name={name}] tags found: {vals!r}")

    # Check same-domain og:image exists on disk when CNAME is present
    if site_domain:
        for img_url in parser.meta_by_prop.get("og:image", []):
            parsed = urlparse(img_url)
            if parsed.netloc == site_domain:
                target = resolve_local_path(root, root, parsed.path)
                if not target.exists():
                    errors.append(f"og:image asset missing on disk: {img_url} -> {target}")

    # Validate JSON-LD blocks
    for i, block in enumerate(parser.jsonld_blocks):
        try:
            json.loads(block)
        except json.JSONDecodeError as exc:
            errors.append(f"Invalid JSON-LD block #{i + 1}: {exc}")

    # Collect local asset references (HTML attributes + inline CSS url())
    refs = list(parser.local_refs)
    for css_text in parser.styles:
        for match in CSS_URL_RE.finditer(css_text):
            refs.append(("style", "url()", match.group(1).strip()))

    checked_local = 0
    seen_missing: Counter[str] = Counter()
    for tag, attr, raw_url in refs:
        if is_external_or_special(raw_url):
            continue
        checked_local += 1
        target = resolve_local_path(root, index_path.parent, raw_url)
        if not target.exists():
            key = f"{tag}[{attr}]={raw_url}"
            if seen_missing[key] == 0:
                errors.append(f"Missing local asset referenced by <{tag} {attr}=\"{raw_url}\"> -> {target}")
            seen_missing[key] += 1

    return errors, checked_local


def check_text_file(root: Path, rel_name: str) -> list[str]:
    path = root / rel_name
    if not path.is_file():
        return [f"Missing {rel_name}"]
    text = path.read_text(encoding="utf-8").strip()
    if not text:
        return [f"{rel_name} is empty"]
    return []


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    cname_path = root / "CNAME"
    site_domain = cname_path.read_text(encoding="utf-8").strip() if cname_path.is_file() else None

    errors: list[str] = []
    html_errors, checked_local = check_html(root, site_domain)
    errors.extend(html_errors)
    errors.extend(check_text_file(root, "robots.txt"))
    errors.extend(check_text_file(root, "llms.txt"))

    if errors:
        print("FAIL: site verification found issues:")
        for err in errors:
            print(f"  - {err}")
        return 1

    print(
        f"OK: index.html parsed cleanly, required meta/OG/Twitter/JSON-LD valid, "
        f"{checked_local} local asset reference(s) exist, robots.txt and llms.txt are non-empty."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
