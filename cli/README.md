# @wyattdave/blogs

Local SQLite index and agent-friendly CLI for David Wyatt's (`@wyattdave`) Power Platform Dev.to technical blog archive.

- Zero runtime dependencies (uses Node.js built-in `node:sqlite`).
- Indexes the blog archive automatically on install (`~/.wyattblog/blogs.sqlite`) and refreshes automatically on the first run of each day.
- Built for both humans (formatted terminal reader + interactive list pager) and AI coding agents (`--json` output with full Markdown bodies).

## Quick Start

Run directly with `npx`:

```bash
npx @wyattdave/blogs query "power automate exception handling"
```

Or install globally:

```bash
npm install -g @wyattdave/blogs
```

## Commands

```bash
# Concept-aware BM25 search (synonyms, stemming, typo tolerance)
wyattblog query "power automate exception handling"
wyattblog query "copilot studio child agents" --limit 3 --json

# Browse blogs (interactive 25-post pager: n=next, p=prev, f=first, l=last, r <#>=read, o <#>=open)
wyattblog list
wyattblog list --page 2
wyattblog list --last
wyattblog list --tag powerautomate --all

# List tags or posts for a tag
wyattblog tags
wyattblog tags copilotstudio

# Read formatted Markdown right in the terminal
wyattblog read 1329073
wyattblog read "power automate exception handling" --pager
wyattblog view 1329073 --raw

# Open in browser (or --terminal to stay in terminal)
wyattblog open 1329073
wyattblog open 1329073 --terminal

# Force refresh (add --full to pre-cache all full Markdown bodies offline)
wyattblog refresh
wyattblog refresh --full
wyattblog status
```

## Requirements

Node.js `>= 22.5.0` (for built-in `node:sqlite`).
