# wyattdave Power Platform Blog Knowledge Suite

Two companion tools powered by David Wyatt's (`@wyattdave`) Dev.to technical blog archive:

1. **`worker/` — Cloudflare Workers Web UI + AI Chatbot API** ([live site](https://wyattdave-blog-chatbot.powerdevbox.workers.dev)). Serves `worker/public/index.html` + `dev.to.png` as Cloudflare Workers Static Assets alongside `/api/chat`, `/api/sync`, `/api/stats`, `/api/health`, D1 `FTS5`, and a daily Cron trigger.
2. **`cli/` — `@wyattdave/blogs` npm CLI** (ready to publish via `npm run cli:publish`). Zero runtime dependencies (`node:sqlite`), indexes on install, auto-refreshes once per day, and provides concept-aware BM25 search, formatted terminal reading, interactive pagination, and `--json` output for AI agents.

---

## Repository Structure

```text
.
├── package.json              # Root workspace scripts (dev, deploy, test, cli:pack, cli:publish)
├── requirements.md           # Original specification
├── worker/                   # Part 1: Cloudflare Worker (Web UI + API + D1 + Cron)
│   ├── wrangler.toml         # Static [assets], [ai], [[d1_databases]], [triggers] crons
│   ├── schema.sql            # D1 schema + FTS5 virtual table + sync triggers
│   ├── .dev.vars.example     # Local ADMIN_SECRET template
│   ├── public/
│   │   ├── index.html        # Minimal Editorial Monograph chat UI (Manrope + Newsreader)
│   │   └── dev.to.png        # Avatar & favicon
│   └── src/
│       ├── index.ts          # API router, ASSETS fallback, scheduled Cron handler
│       ├── sync.ts           # Dev.to delta sync and author/topic checks; no AI
│       ├── search.ts         # Zero-Neuron D1 FTS5 BM25 retrieval
│       ├── chat.ts           # Deterministic relevance gate and verified excerpt selection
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

### Local Development

```bash
npm install
cp worker/.dev.vars.example worker/.dev.vars
npm run worker:migrate:local
npm run dev
```

Open `http://localhost:8787/` to use the Web UI and test `/api/chat`, `/api/stats`, and `/api/sync`.

### How archive-only chat works

- `/api/chat` accepts `{ "message": "When should I use child agents in Copilot Studio?" }`. Ask standalone questions about a Power Platform feature or problem. Include the product for context when needed. Environment questions can omit the product when the archive supplies strong evidence. Client-provided history is ignored.
- The Worker checks scope and searches D1 for relevant original text first. If nothing qualifies, it returns a fixed response with `modelUsed: "none"`, `matchedCount: 0`, and no sources. Neither empty searches nor archive sync call Workers AI. A bare environment topic (e.g. `environments`) returns original excerpts from matching articles without AI.
- On a match, Workers AI can only select passage IDs. The Worker validates those IDs and returns the original text and verified Dev.to citations. If the model abstains or returns invalid output, the Worker returns the fixed response instead. `matchedCount` counts articles that cleared the relevance gate; it does not imply that the model found an answer.
- `/api/chat` has a per-client Cloudflare rate limit. The archive is refreshed at **03:00 UTC** daily. `/api/sync` is admin-only.

### First-Time Cloudflare Deployment

For a new Cloudflare account, authenticate with `npx --workspace=worker wrangler login`, then run `npx --workspace=worker wrangler d1 create wyattdave-blogs` and put the returned database ID in `worker/wrangler.toml`. The production binding for this project is already configured.

```bash
npm ci --ignore-scripts
npm test
npm run worker:migrate:remote
npm run deploy
npx --workspace=worker wrangler secret put ADMIN_SECRET
```

Use a long random value for `ADMIN_SECRET`; don�t commit it. Cron can sync without the secret. For an immediate backfill, set `ADMIN_SECRET` in your shell and repeat the following until `remainingCount` reaches zero. Indexing is deterministic, so these batches do not consume Workers AI neurons.

```bash
curl -fsS -X POST "https://<your-worker>.workers.dev/api/sync?limit=25" \
  -H "Authorization: Bearer $ADMIN_SECRET"
```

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
# or
npm install -g @wyattdave/blogs
wyattblog list
```

---

## Verification & Tests

```bash
npm test
```
