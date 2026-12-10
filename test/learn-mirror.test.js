const assert = require('node:assert/strict');
const test = require('node:test');
const {
  parseSitemapLocs,
  parseTocHrefs,
  selectPageUrls,
  frontMatterValue,
  splitFrontMatter,
  stripFrontMatterKeys,
  parseHtmlMeta,
  mergeFrontMatter,
  mirrorPathFor,
  runOrder,
  serializeState,
  reconcile,
  commitMessage
} = require('../learn-mirror');

const PAGE = `---
title: Example page
ms.date: 2026-09-24T00:00:00.0000000Z
ms.collection:
- device-management
updated_at: 2026-09-25T22:34:00.0000000Z
git_commit_id: 25e6e531e232c8cb9ca893eeb360b35947bdca3a
word_count: 42
source_path: product/area/page.md
---

# Example page

Body text: with a colon.
`;

test('sitemap locations are read and entities decoded, alternates ignored', () => {
  const xml = '<urlset><url><loc>https://learn.test/en-us/a?x=1&amp;y=2</loc><lastmod>2026-01-01</lastmod>' +
    '<xhtml:link rel="alternate" hreflang="de-de" href="https://learn.test/de-de/a" /></url><url><loc> https://learn.test/en-us/b </loc></url></urlset>';
  assert.deepEqual(parseSitemapLocs(xml), ['https://learn.test/en-us/a?x=1&y=2', 'https://learn.test/en-us/b']);
});

test('TOC links resolve against the TOC and stay on its host', () => {
  const toc = { items: [
    { href: './', toc_title: 'Home' },
    { children: [
      { href: 'area/page', toc_title: 'Page' },
      { href: 'area/page#section' },
      { href: '../other/toc.json' },
      { href: 'https://github.com/example/repo/' }
    ] }
  ] };
  assert.deepEqual(parseTocHrefs(toc, 'https://learn.test/en-us/product/toc.json'), [
    'https://learn.test/en-us/product/',
    'https://learn.test/en-us/product/area/page',
    'https://learn.test/en-us/product/area/page'
  ]);
});

test('page selection applies include and exclude, dedupes and sorts', () => {
  const config = { include: /^https:\/\/learn\.test\/en-us\/product\//, exclude: [/\/product\/legacy\//] };
  const urls = [
    'https://learn.test/en-us/product/b',
    'https://learn.test/en-us/product/legacy/x',
    'https://learn.test/en-us/other/c',
    'https://learn.test/en-us/product/a',
    'https://learn.test/en-us/product/b'
  ];
  assert.deepEqual(selectPageUrls(urls, config), ['https://learn.test/en-us/product/a', 'https://learn.test/en-us/product/b']);
});

test('front matter values are read flat', () => {
  const { frontMatter } = splitFrontMatter(PAGE);
  assert.equal(frontMatterValue(frontMatter, 'source_path'), 'product/area/page.md');
  assert.equal(frontMatterValue(frontMatter, 'ms.date'), '2026-09-24T00:00:00.0000000Z');
  assert.equal(frontMatterValue(frontMatter, 'missing'), null);
});

test('volatile front matter keys are stripped and everything else is kept', () => {
  const stripped = stripFrontMatterKeys(PAGE, ['updated_at', 'git_commit_id', 'word_count', 'ms.collection']);
  assert.doesNotMatch(stripped, /updated_at|git_commit_id|word_count|ms\.collection|device-management/);
  assert.match(stripped, /^title: Example page$/m);
  assert.match(stripped, /^source_path: product\/area\/page\.md$/m);
  assert.ok(stripped.endsWith('# Example page\n\nBody text: with a colon.\n'));
  // A republish that only moves updated_at is not a change.
  const republished = PAGE.replace('2026-09-25T22:34', '2026-09-27T01:00');
  assert.equal(stripFrontMatterKeys(republished, ['updated_at', 'git_commit_id', 'word_count']),
    stripFrontMatterKeys(PAGE, ['updated_at', 'git_commit_id', 'word_count']));
});

test('mirror paths are Markdown and stay inside the mirror', () => {
  assert.equal(mirrorPathFor('product/area/page.md'), 'product/area/page.md');
  assert.equal(mirrorPathFor('product/index.yml'), 'product/index.md');
  assert.throws(() => mirrorPathFor('../escape.md'), /outside the mirror/);
  assert.throws(() => mirrorPathFor('/abs/path.md'), /outside the mirror/);
});

test('state serialises one sorted page per line', () => {
  const text = serializeState({ pages: { 'https://b': { path: 'b.md', etag: '"2"' }, 'https://a': { etag: '"1"', path: 'a.md', gone: undefined } } });
  const lines = text.split('\n');
  assert.equal(lines[3], '    "https://a": {"etag":"\\"1\\"","path":"a.md"},');
  assert.equal(lines[4], '    "https://b": {"etag":"\\"2\\"","path":"b.md"}');
  assert.deepEqual(Object.keys(JSON.parse(text).pages), ['https://a', 'https://b']);
});

test('reconcile keeps unchanged and failed pages, drops gone ones, and deletes only unowned files', () => {
  const previous = {
    'https://t/a': { path: 'a.md', etag: '"a1"' },
    'https://t/b': { path: 'b.md', etag: '"b1"' },
    'https://t/c': { path: 'c.md', etag: '"c1"' },
    'https://t/d': { path: 'd.md', etag: '"d1"' },
    'https://t/e': { path: 'e.md', etag: '"e1"' }
  };
  const urls = ['https://t/a', 'https://t/b', 'https://t/c', 'https://t/d', 'https://t/f'];
  const results = [
    { url: 'https://t/a', kind: 'unchanged' },
    { url: 'https://t/b', kind: 'fetched', entry: { path: 'b.md', etag: '"b2"' }, content: 'B' },
    { url: 'https://t/c', kind: 'error', error: 'HTTP 500' },
    { url: 'https://t/d', kind: 'gone' },
    { url: 'https://t/f', kind: 'fetched', entry: { path: 'f.md', etag: '"f1"' }, content: 'F' }
  ];
  const plan = reconcile(previous, urls, results);
  assert.deepEqual(Object.keys(plan.pages).sort(), ['https://t/a', 'https://t/b', 'https://t/c', 'https://t/f']);
  assert.equal(plan.pages['https://t/c'].etag, '"c1"');
  assert.deepEqual(plan.writes.map(w => w.path), ['b.md', 'f.md']);
  // d answered 404 and e left the sitemap.
  assert.deepEqual(plan.deletes, ['d.md', 'e.md']);
  assert.equal(plan.errors.length, 1);
});

test('two URLs for one source file: the first owns it, the other is an alias', () => {
  const results = [
    { url: 'https://t/new', kind: 'fetched', entry: { path: 'p.md' }, content: 'P' },
    { url: 'https://t/old', kind: 'fetched', entry: { path: 'p.md' }, content: 'P' }
  ];
  const plan = reconcile({}, ['https://t/new', 'https://t/old'], results);
  assert.equal(plan.writes.length, 1);
  assert.equal(plan.pages['https://t/old'].aliasOf, 'https://t/new');
  assert.equal(plan.pages['https://t/old'].path, undefined);
});

test('commit message leads with counts and names the latest publish', () => {
  const message = commitMessage({
    added: [{ path: 'n.md', entry: { updatedAt: '2026-09-26T01:00:00Z' } }],
    modified: [{ path: 'm.md', entry: { updatedAt: '2026-09-25T22:34:00Z', gitCommitId: '25e6e531e232c8cb' } }],
    deleted: [{ path: 'd.md' }]
  });
  assert.equal(message.split('\n')[0], 'Mirror Learn: 1 changed, 1 added, 1 removed');
  assert.match(message, /Latest publish on Learn: 2026-09-26T01:00:00Z/);
  assert.match(message, /^M m\.md \(published 2026-09-25T22:34:00Z, upstream 25e6e53\)$/m);
  assert.match(message, /^D d\.md$/m);
});

test('a run checks priority pages first, then resumes the rotation after the cursor', () => {
  const urls = ['https://t/a', 'https://t/b', 'https://t/c', 'https://t/news', 'https://t/d'];
  const { order, priorityCount } = runOrder(urls, 'https://t/b', /news/);
  assert.equal(priorityCount, 1);
  assert.deepEqual(order, ['https://t/news', 'https://t/c', 'https://t/d', 'https://t/a', 'https://t/b']);
  // A cursor past the last page wraps to the start, as does no cursor at all.
  assert.deepEqual(runOrder(urls, 'https://t/z', null).order, urls);
  assert.deepEqual(runOrder(urls, null, null).order, urls);
});

test('the rotation cursor is saved ahead of the pages', () => {
  const state = JSON.parse(serializeState({ cursor: 'https://t/b', pages: { 'https://t/a': { path: 'a.md' } } }));
  assert.equal(state.cursor, 'https://t/b');
  assert.equal(state.pages['https://t/a'].path, 'a.md');
});

// What Learn serves since December 2026: the Markdown keeps only a few keys,
// and the rest of the metadata is in the HTML page's meta tags.
const NEW_MARKDOWN = `---
title: Example page | Microsoft Learn
description: An example.
canonicalUrl: https://learn.test/en-us/product/area/page
updated_at: 2026-12-08T08:34:00.0000000Z
platformId: 43e4dd1f
---

# Example page

Body text.
`;

const HTML = `<!DOCTYPE html><html><head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width" />
<meta name="description" content="An example." />
<meta name="twitter:card" content="summary" />
<meta property="og:title" content="Example page" />
<meta name="platform_id" content="43e4dd1f" />
<meta name="author" content="someone" />
<meta name="ms.date" content="2026-11-06T00:00:00Z" />
<meta name="ms.collection" content="M365-identity" />
<meta name="ms.collection" content="tier1" />
<meta name="updated_at" content="2026-12-08T08:34:00Z" />
<meta name="original_content_git_url" content="https://github.com/Owner/product-docs-pr/blob/live/product/area/page.md" />
<meta name="git_commit_id" content="e29b8b3d" />
<meta name="feedback_help_link_type" content="" />
<meta name="ms.custom" content="Tom &amp; Jerry: #1" />
<meta name="source_path" content="product/area/page.md" />
<meta name="markdown_url" content="https://learn.test/en-us/product/area/page?accept=text/markdown" />
<meta name="cmProducts" content="https://example/1" data-source="generated" />
</head><body><meta name="source_path" content="wrong.md" /></body></html>`;

test('HTML meta tags are read from the head, chrome skipped, repeats collected', () => {
  const meta = parseHtmlMeta(HTML);
  assert.deepEqual([...meta.keys()], ['author', 'ms.date', 'ms.collection', 'updated_at', 'original_content_git_url',
    'git_commit_id', 'feedback_help_link_type', 'ms.custom', 'source_path']);
  assert.deepEqual(meta.get('ms.collection'), ['M365-identity', 'tier1']);
  assert.deepEqual(meta.get('source_path'), ['product/area/page.md']);
  assert.deepEqual(meta.get('ms.custom'), ['Tom & Jerry: #1']);
});

test('missing front matter keys come from the HTML and the Markdown wins where both have one', () => {
  const merged = mergeFrontMatter(NEW_MARKDOWN, parseHtmlMeta(HTML));
  const { frontMatter, body } = splitFrontMatter(merged);
  assert.equal(frontMatterValue(frontMatter, 'source_path'), 'product/area/page.md');
  assert.equal(frontMatterValue(frontMatter, 'original_content_git_url'), 'https://github.com/Owner/product-docs-pr/blob/live/product/area/page.md');
  assert.equal(frontMatterValue(frontMatter, 'updated_at'), '2026-12-08T08:34:00.0000000Z');
  assert.equal(frontMatterValue(frontMatter, 'ms.date'), '2026-11-06T00:00:00Z');
  assert.equal(frontMatterValue(frontMatter, 'ms.custom'), 'Tom & Jerry: #1');
  assert.match(frontMatter, /^ms\.collection:\n- M365-identity\n- tier1$/m);
  assert.match(frontMatter, /^feedback_help_link_type: ''$/m);
  assert.doesNotMatch(frontMatter, /viewport|twitter|og:|cmProducts|markdown_url|platform_id/);
  assert.equal(body, '\n# Example page\n\nBody text.\n');
  // The volatile keys still come out, so a republish is not a diff.
  const stripped = stripFrontMatterKeys(merged, ['updated_at', 'git_commit_id', 'gitcommit', 'word_count']);
  assert.doesNotMatch(stripped, /updated_at|git_commit_id/);
  assert.match(stripped, /^source_path: product\/area\/page\.md$/m);
});

test('Markdown without front matter still gets the HTML metadata', () => {
  const merged = mergeFrontMatter('# Title\n', new Map([['source_path', ['a/b.md']]]));
  assert.equal(merged, '---\nsource_path: a/b.md\n---\n# Title\n');
});
