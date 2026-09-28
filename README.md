# learn-mirror

Rebuilds a documentation repository from [Microsoft Learn](https://learn.microsoft.com),
so the history of the published docs can be kept in git after the repository
they were written in stops being public.

Each run finds the docset's pages and fetches the ones that changed since the
last run. It writes each page to the path of the source file Learn built it
from, and commits. The mirror has the same layout as the original repository,
and each commit records what changed on Learn.

These mirrors run on it:

| Mirror | Stands in for |
|---|---|
| [merill/intune-docs-mirror](https://github.com/merill/intune-docs-mirror) | `MicrosoftDocs/memdocs` |
| [merill/defender-docs-mirror](https://github.com/merill/defender-docs-mirror) | `MicrosoftDocs/defender-docs` |
| [merill/entra-docs-mirror](https://github.com/merill/entra-docs-mirror) | `MicrosoftDocs/entra-docs` |

## How it works

Learn serves any page as Markdown when it is asked for `text/markdown`. Includes
are already expanded. The front matter names the page's source file
(`source_path`) and the repository it came from (`original_content_git_url`).

A run:

1. Lists pages from the configured sitemaps and TOCs, plus a seed file, plus
   every page it already knows. Learn's sitemaps leave out some live pages, so a
   page leaves the mirror only when Learn answers 404 or redirects it elsewhere.
2. Revalidates each page with the ETag from the last run. An unchanged page
   costs a 304 and no body.
3. Writes the pages that changed. It first removes the front-matter keys Learn
   rewrites on every publish (`updated_at`, `git_commit_id`, `gitcommit`,
   `word_count`), so a republish with no content change is not a diff.
4. Records ETags, the rotation cursor and the removed publish metadata in
   `.learn-mirror/state.json`.

A sitemap's `lastmod` is the author's `ms.date`, not the date the page last
changed, so every page is revalidated on every full pass.

### Throttling

Learn rations requests per client. A GitHub runner that bursts is held off for
minutes. A steady 8 requests a second revalidated 3,560 pages in 7.5 minutes
without a single 429. The crawler therefore:

- spaces its requests at `maxRequestsPerSecond`;
- halves the rate and pauses every worker on a 429, then recovers one step
  after each 50 successes;
- stops starting requests at `--max-minutes`, so a throttled run ends on time;
- starts the next run after the last page this one reached, checking the
  `priority` pages first on every run.

## Setting up a mirror

Create a repository with a `learn-mirror.config.json`:

```json
{
  "sitemaps": "/_sitemaps/entra_en-us_\\d+\\.xml$",
  "tocs": [],
  "extraUrls": [],
  "include": "^https://learn\\.microsoft\\.com/en-us/entra/",
  "exclude": [],
  "trackedPaths": "^docs/",
  "sourceRepos": ["MicrosoftDocs/entra-docs-pr"],
  "priority": "(whats-new|release-notes)",
  "concurrency": 4,
  "maxRequestsPerSecond": 8
}
```

| Key | Meaning |
|---|---|
| `sitemaps` | Pattern for entries in Learn's sitemap index (`sitemapIndex`) |
| `tocs` | `toc.json` URLs, which list pages the sitemaps miss |
| `extraUrls` | Further page URLs |
| `include`, `exclude` | Patterns for the page URLs to mirror |
| `trackedPaths` | Pattern for the `source_path` values to write |
| `sourceRepos` | `owner/repo` values allowed in `original_content_git_url`. Learn paths such as `azure/` are shared between repositories, so this keeps other repositories' pages out |
| `priority` | Pattern for the page URLs checked on every run |
| `seedUrlsFile` | One URL per line, read on every run if it exists. Defaults to `.learn-mirror/seed-urls.txt` |

Then add a workflow:

```yaml
name: Mirror Microsoft Learn

on:
  schedule:
    - cron: '40 1,7,13,19 * * *'
  workflow_dispatch:
    inputs:
      full:
        description: Refetch every page, ignoring saved ETags
        type: boolean
        default: false

concurrency:
  group: learn-mirror
  cancel-in-progress: false

permissions:
  contents: write

jobs:
  mirror:
    runs-on: ubuntu-latest
    timeout-minutes: 35
    steps:
      - uses: actions/checkout@v4
      - uses: merill/learn-mirror@v1
        with:
          full: ${{ inputs.full || false }}
```

**Seed the mirror** while the original repository is still public. List every
page in its tree that the sitemaps and TOCs do not reach in
`.learn-mirror/seed-urls.txt`. After the first run, the state file carries them.

## From a desktop

```bash
node sync.js ~/mirrors/intune-docs-mirror ~/mirrors/entra-docs-mirror
```

For each checkout, `sync.js` pulls, crawls, commits and pushes. The action and a
desktop run share state through git, so either can run whenever it is able to.
Use it if runners are throttled for long spells. Schedule it with launchd, cron
or Task Scheduler.

## Command line

```
node learn-mirror.js [--config=learn-mirror.config.json] [--full] [--max-minutes=N]
                     [--seed-urls=file] [--limit=N] [--message-file=path]
                     [--allow-mass-delete]
```

It runs in the mirror repository's root and writes to that working tree; the
caller commits. It uses no dependencies beyond Node 22.

A run refuses to write when more than half the pages fail. It also refuses to
delete more than 10% of the mirror without `--allow-mass-delete`, so a truncated
sitemap can't empty the repository.

Mirrored content is © Microsoft, published on Microsoft Learn under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This tool is MIT
licensed.
