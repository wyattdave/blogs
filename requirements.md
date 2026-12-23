# Project Requirements: Dev.to Blog Knowledge Chatbot

> Historical project brief. The deployed Worker uses deterministic indexing and an extractive chat pipeline instead of AI enrichment and free-form generation. See [the README](README.md#how-archive-only-chat-works) for current behavior.

## 1. Overview & Objective
Build a lightweight, zero-cost AI chatbot that answers user questions using David Wyatt's (`wyattdave`) Dev.to technical blog archive as its primary knowledge base.

To stay well within Cloudflare's free tier (**10,000 Neurons/day**), the system will pre-index blog posts on a schedule, generate AI-enriched summaries and search keywords once per post, perform zero-Neuron local keyword/FTS ranking at query time, and pass only the top matching articles to a small, fast LLM for answer generation.

---

## 2. Target Architecture & Tech Stack
* **Runtime:** Cloudflare Workers (TypeScript)
* **AI Inference:** Cloudflare Workers AI (`env.AI` binding — Free Tier)
  * **Indexing / Enrichment Model:** `@cf/meta/llama-3.2-3b-instruct` (or `@cf/meta/llama-3.1-8b-instruct-fp8`)
  * **Chat Generation Model:** `@cf/meta/llama-3.1-8b-instruct-fp8` (primary, lowest Neuron cost) with optional fallback to `@cf/meta/llama-4-scout-17b-16e-instruct`
* **Storage (choose one during scaffolding, D1 preferred for FTS5):**
  * **Option A (Recommended):** Cloudflare D1 (SQLite with `FTS5` virtual table for built-in BM25 keyword search)
  * **Option B:** Cloudflare Workers KV (single `search_index` JSON key + `article:{id}` keys for cached markdown)
* **Frontend / Delivery:**
  * Clean JSON REST API (`POST /api/chat`) for integration with web widgets, Power Automate, or Copilot Studio.
  * Optional lightweight static HTML/JS chat UI served at `GET /` (or via Cloudflare Pages).

---

## 3. Data Source Specifications (Dev.to API)
* **Article List Endpoint:** `https://dev.to/api/articles?username=wyattdave&per_page=1000`
  * Returns metadata only (`id`, `title`, `description`, `url`, `slug`, `tag_list`, `published_timestamp`, `edited_at`). Note: `description` is truncated (~100 chars) and does **not** include full post content.
* **Single Article Endpoint:** `https://dev.to/api/articles/{id}`
  * Returns the full article payload, including `body_markdown`.
* **Request Headers:** Include a descriptive `User-Agent` header (e.g., `wyattdave-blog-bot/1.0`) and respect Dev.to rate limits (add a brief delay, e.g., 250–500ms, between sequential single-article fetches during batch indexing).

---

## 4. Functional Requirements

### 4.1 Scheduled Sync & AI Indexing (`scheduled` handler + manual admin trigger)
1. **Trigger:** Runs daily via Cloudflare Cron Trigger (e.g., `0 3 * * *`) plus a protected manual endpoint (`POST /api/sync` secured via `Authorization: Bearer <ADMIN_SECRET>`).
2. **Delta Detection:** Fetch the article list for `wyattdave` and compare `id` (and `edited_at` / `published_timestamp`) against stored records to identify new or updated posts.
3. **Batch Cap (Neuron Guardrail):** Process at most **10–15 unindexed posts per run** so initial backfilling and daily updates stay comfortably under the 10,000 Neurons/day free limit.
4. **Content Fetch & Enrichment:**
   * Fetch `https://dev.to/api/articles/{id}` to retrieve `body_markdown`.
   * Strip excessive image URLs/boilerplate if needed and pass `title`, `tags`, and `body_markdown` to `@cf/meta/llama-3.2-3b-instruct` with a strict JSON prompt to generate:
     * `summary`: A concise 2–3 sentence technical summary of the problem solved and key takeaways.
     * `keywords`: 10–15 specific search terms, connectors, functions, and concepts covered (e.g., `Power Automate`, `Parse JSON`, `Child Flows`, `Dataverse`, `Office Scripts`, `DLP`).
5. **Persistence:** Store `id`, `title`, `url`, `published_at`, `edited_at`, `summary`, `keywords`, and `body_markdown` in D1 (updating the FTS5 index) or KV.

### 4.2 Query & Retrieval Pipeline (`POST /api/chat`)
1. **Input Validation:** Accept `{ "message": string, "history"?: Array<{ role: "user" | "assistant", content: string }> }`. Enforce max input length (e.g., 1,000 chars) and CORS headers.
2. **Zero-Neuron Local Search:**
   * Query D1 `FTS5` (ranking across `title`, `summary`, `keywords`, and `body_markdown`) or score against the cached KV `search_index` in JavaScript.
   * Retrieve the **top 2–3 most relevant articles**.
3. **Context Assembly:**
   * Build a compact prompt containing the user's question, optional recent conversation turns (last 2–4 messages), and the retrieved articles (`title`, `url`, and `body_markdown`, truncated safely to ~3,500–4,500 tokens total if articles are long).
4. **Grounded Answer Generation:**
   * Call `@cf/meta/llama-3.1-8b-instruct-fp8` via `env.AI.run()`.
   * **System Prompt Rules:**
     * Answer strictly using the provided blog posts from David Wyatt (`wyattdave`).
     * Always cite sources inline or at the end using Markdown links `[Article Title](url)`.
     * If the retrieved articles do not cover the question, clearly state that no matching post was found in the blog archive rather than hallucinating Power Platform steps.

### 4.3 Minimal Web Chat Interface (`GET /`)
* Serve a clean, single-file responsive HTML/CSS/JS chat widget for testing and embedding.
* Render Markdown responses (including code blocks and clickable Dev.to source links).
* Display loading state and graceful error messages (e.g., if daily Neuron quota is reached).

---

## 5. Non-Functional & Free-Tier Constraints
* **Cost:** Must operate 100% on Cloudflare Free Tier (Workers Free, Workers AI 10,000 Neurons/day, D1/KV Free).
* **Secrets Management:** Store `ADMIN_SECRET` via `wrangler secret put ADMIN_SECRET` (never hardcoded).
* **Latency:** Target `< 3s` end-to-end response time for `/api/chat`.
* **Resilience:** Handle Dev.to HTTP 429/5xx errors gracefully during sync without corrupting existing indexed records.

---

## 6. Deliverables Expected from Implementation
1. `wrangler.toml` configured with `AI` binding, `D1` (or `KV`) binding, and `[triggers] crons`.
2. Database schema migration (`schema.sql`) if using D1 + FTS5.
3. Worker source code (`src/index.ts`, `src/sync.ts`, `src/search.ts`, `src/chat.ts`, `src/ui.ts`).
4. `README.md` with local dev (`wrangler dev`), D1/KV setup, secret configuration, and initial backfill instructions.
