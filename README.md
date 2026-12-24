# @wyattdave/blogs

Local SQLite index and agent-friendly CLI for David Wyatt's (`@wyattdave`) Power Platform Dev.to technical blog archive.

1. **`worker/` — Cloudflare Workers Web UI + AI Chatbot API** (ready for single-command deployment via `wrangler deploy`, not yet pushed). Serves `worker/public/index.html` + `dev.to.png` as Cloudflare Workers Static Assets alongside `/api/chat`, `/api/sync`, `/api/stats`, `/api/health`, D1 `FTS5`, and a daily Cron trigger. Tries **Google Gemini Helium (`gemini-helium`)** free tier first via an API key stored in **Cloudflare Secrets Store** (key vault) and automatically flips over to **Cloudflare Workers AI** (`@cf/meta/llama-3.3-70b-instruct-fp8-fast` / `@cf/meta/llama-4-scout-17b-16e-instruct`) if Gemini Helium returns an error or is unavailable.
2. **`cli/` — `@wyattdave/blogs` npm CLI** (ready to publish via `npm run cli:publish`). Zero runtime dependencies (`node:sqlite`), indexes to `~/.wyattblog/blogs.sqlite` on install, auto-refreshes once per day, and provides concept-aware BM25 search, formatted terminal reading, interactive pagination, and `--json` output with full Markdown bodies for AI agents.

## Quick Start

## Repository Structure

```text
.
├── package.json              # Root workspace scripts (dev, deploy, test, cli:pack, cli:publish)
├── requirements.md           # Original specification
├── worker/                   # Part 1: Cloudflare Worker (Web UI + API + D1 + Cron)
│   ├── wrangler.toml         # Static [assets], [ai], [[d1_databases]], [[secrets_store_secrets]], [triggers] crons
│   ├── schema.sql            # D1 schema + FTS5 virtual table + sync triggers
│   ├── .dev.vars.example     # Local ADMIN_SECRET & GEMINI_API_KEY template
│   ├── public/
│   │   ├── index.html        # Minimal Editorial Monograph chat UI (Manrope + Newsreader)
│   │   └── dev.to.png        # Avatar & favicon
│   └── src/
│       ├── index.ts          # API router, ASSETS fallback, scheduled Cron handler
│       ├── ai.ts             # Google Gemini Helium primary + Cloudflare Workers AI fallback + Secrets Store resolver
│       ├── sync.ts           # Dev.to delta sync, rate limits, Helium-first / Llama 3.2 3B enrichment
│       ├── search.ts         # Zero-Neuron D1 FTS5 BM25 retrieval + LIKE fallback
│       ├── chat.ts           # Input validation, context budgeting, Helium-first / Llama 3.3 70B generation
│       └── types.ts          # Shared TypeScript interfaces
└── cli/                      # Part 2: Publishable npm package (@wyattdave/blogs)
    ├── package.json          # Scoped @wyattdave/blogs config, bin, files, postinstall
    ├── README.md             # npm package README
    ├── LICENSE               # MIT license
    ├── bin/wyattblog.mjs     # CLI entrypoint
    └── src/
        ├── db.mjs            # Local SQLite (~/.wyattblog/blogs.sqlite) schema & pagination
        ├── devto.mjs         # Dev.to sync, daily auto-refresh, on-demand body caching
        ├── search.mjs        # Concept-aware BM25 search (compounds, synonyms, typos)
        ├── pager.mjs         # Interactive 25-post list pager
        ├── terminal.mjs      # ANSI formatted Markdown terminal reader & less pager
        └── commands.mjs      # query, list, tags, view/read, open, refresh, status
```

---

## Part 1: Deploy the Web UI + API to Cloudflare (`worker/`)

Both the minimal Web UI (`worker/public/index.html`) and the JSON REST API (`/api/*`) deploy together in **one Cloudflare Worker** using Wrangler Static Assets (`[assets] directory = "./public"`).

### AI Provider Routing (Google Gemini Helium → Cloudflare Workers AI)

- **Primary:** Google Gemini Helium (`gemini-helium`) via the Gemini Developer API free tier (`https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent`), authenticated with `GEMINI_API_KEY` read from Cloudflare **Secrets Store** (`await env.GEMINI_API_KEY.get()`).
- **Automatic Fallback:** If `GEMINI_API_KEY` is missing/unreadable or Gemini Helium returns any error (HTTP 429 rate limit, 5xx, timeout, or empty response), the Worker automatically flips to Cloudflare Workers AI (`CHAT_MODEL` → `CHAT_FALLBACK_MODEL` for chat; `INDEX_MODEL` for sync enrichment).
- **Observability:** `/api/chat` returns both `providerUsed` (`"google-helium"` or `"cloudflare-workers-ai"`) and `modelUsed`, and `/api/health` reports `primaryProvider` and `fallbackProvider`.

### Local Development

```bash
npm install
cp worker/.dev.vars.example worker/.dev.vars
npm run worker:migrate:local
npm run dev
```

For local Secrets Store testing with `wrangler dev`, either add a local secret:

```bash
npx --workspace=worker wrangler secrets-store secret create REPLACE_WITH_YOUR_SECRETS_STORE_ID --name GEMINI_API_KEY --scopes workers
```

or comment out `[[secrets_store_secrets]]` in `worker/wrangler.toml` and set `GEMINI_API_KEY` in `worker/.dev.vars`.

Open `http://localhost:8787/` to use the Web UI and test `/api/chat`, `/api/stats`, `/api/health`, and `/api/sync`.

### First-Time Cloudflare Deployment (When Ready)

1. **Authenticate with Cloudflare:**
   ```bash
   npx --workspace=worker wrangler login
   ```
2. **Create the D1 database:**
   ```bash
   npx --workspace=worker wrangler d1 create wyattdave-blogs
   ```
   Paste the returned `database_id` into `worker/wrangler.toml`.
3. **Run the remote D1 schema migration:**
   ```bash
   npm run worker:migrate:remote
   ```
4. **Store your Google AI Studio API key in Cloudflare Secrets Store (key vault):**
   - Get a free-tier API key from [Google AI Studio](https://aistudio.google.com/api-keys).
   - Find (or create) your Cloudflare Secrets Store ID:
     ```bash
     npx --workspace=worker wrangler secrets-store store list
     # If none exists yet:
     npx --workspace=worker wrangler secrets-store store create default_secrets_store --remote
     ```
   - Save `GEMINI_API_KEY` in the store with the `workers` scope:
     ```bash
     npx --workspace=worker wrangler secrets-store secret create <STORE_ID> --name GEMINI_API_KEY --scopes workers --remote
     ```
   - Paste `<STORE_ID>` into `[[secrets_store_secrets]]` (`store_id`) in `worker/wrangler.toml`.
5. **Set the admin sync secret:**
   ```bash
   npx --workspace=worker wrangler secret put ADMIN_SECRET
   ```
6. **Deploy Web UI + API together:**
   ```bash
   npm run deploy
   ```
7. **Trigger initial backfill (12 posts per batch to stay well inside Free Tier limits):**
   ```bash
   curl -X POST "https://<your-worker>.workers.dev/api/sync?limit=12" \
     -H "Authorization: Bearer <ADMIN_SECRET>"
   ```
   After deployment, the daily Cron trigger (`0 3 * * *`) automatically continues indexing remaining and newly published posts.

---

## Part 2: Publish the CLI to npm (`@wyattdave/blogs`)

The `cli/` workspace is configured as `@wyattdave/blogs` with `publishConfig.access = "public"`, a clean `files` whitelist (tests excluded), `MIT` license, `README.md`, and `prepublishOnly` test verification.

### Preview Package Tarball (Dry Run)

```bash
npm run cli:pack
```

### Publish to npm

```bash
npm login
npm run cli:publish
```

Once published, anyone (or any AI agent) can use it immediately via:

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
