import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "../components/Markdown";

const render = (md: string, existing: string[] = []) => renderToStaticMarkup(<Markdown source={md} existing={existing} />);

test("wiki links: existing vs missing get the right classes and hrefs", () => {
  const html = render("[[Home]] [[Nope|label]]", ["home"]);
  assert.match(html, /<a class="wikilink" href="\/wiki\/home">Home<\/a>/);
  assert.match(html, /class="wikilink wikilink-missing"[^>]*href="\/wiki\/nope">label<\/a>/);
});

test("sanitizes scripts and javascript: URLs; external links open safely", () => {
  const html = render(
    "<script>alert(1)</script>\n\ntext <img src=x onerror=alert(1)> [x](javascript:alert(1)) [ok](https://example.com)",
  );
  assert.doesNotMatch(html, /<script|onerror|javascript:/);
  assert.match(html, /href="https:\/\/example.com" target="_blank" rel="noreferrer noopener">ok/);
  assert.doesNotMatch(html, /node=/);
});

test("code is highlighted and wiki links inside code are not linked", () => {
  const html = render("```ts\nconst a = '[[Home]]'\n```", ["home"]);
  assert.match(html, /hljs-keyword/);
  assert.doesNotMatch(html, /<a /);
});
