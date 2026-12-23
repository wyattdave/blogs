# wyattdave Power Platform Blog Knowledge Suite

Two companion tools powered by David Wyatt's (`@wyattdave`) Dev.to technical blog archive:

1. **`worker/` — Cloudflare Workers Web UI + AI Chatbot API** (ready for single-command deployment via `wrangler deploy`, not yet pushed). Serves `worker/public/index.html` + `dev.to.png` as Cloudflare Workers Static Assets alongside `/api/chat`, `/api/sync`, `/api/stats`, `/api/health`, D1 `FTS5`, and a daily Cron trigger.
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
│       ├── sync.ts           # Dev.to delta sync, rate limits, Llama 3.2 3B enrichment
│       ├── search.ts         # Zero-Neuron D1 FTS5 BM25 retrieval + LIKE fallback
│       ├── chat.ts           # Input validation, context budgeting, Llama 3.1 8B generation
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
4. **Set the admin sync secret:**
   ```bash
   npx --workspace=worker wrangler secret put ADMIN_SECRET
   ```
5. **Deploy Web UI + API together:**
   ```bash
   npm run deploy
   ```
6. **Trigger initial backfill (12 posts per batch to stay well inside Free Tier 10,000 Neurons/day):**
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
# or
npm install -g @wyattdave/blogs
wyattblog list
```

---

## Verification & Tests

```bash
npm test
```
