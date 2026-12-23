-- Cloudflare D1 schema for wyattdave Dev.to Blog Knowledge Chatbot
-- Uses SQLite FTS5 with BM25 ranking for zero-Neuron local search.

CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  slug TEXT NOT NULL,
  url TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL DEFAULT '',
  edited_at TEXT,
  summary TEXT NOT NULL DEFAULT '',
  keywords TEXT NOT NULL DEFAULT '',
  body_markdown TEXT NOT NULL DEFAULT '',
  indexed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_articles_published_at ON articles(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_articles_slug ON articles(slug);

-- External-content FTS5 table weighted across title, summary, keywords, tags, and body_markdown
CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
  title,
  summary,
  keywords,
  tags,
  body_markdown,
  content='articles',
  content_rowid='id',
  tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS articles_after_insert AFTER INSERT ON articles BEGIN
  INSERT INTO articles_fts(rowid, title, summary, keywords, tags, body_markdown)
  VALUES (new.id, new.title, new.summary, new.keywords, new.tags, new.body_markdown);
END;

CREATE TRIGGER IF NOT EXISTS articles_after_delete AFTER DELETE ON articles BEGIN
  INSERT INTO articles_fts(articles_fts, rowid, title, summary, keywords, tags, body_markdown)
  VALUES ('delete', old.id, old.title, old.summary, old.keywords, old.tags, old.body_markdown);
END;

CREATE TRIGGER IF NOT EXISTS articles_after_update AFTER UPDATE ON articles BEGIN
  INSERT INTO articles_fts(articles_fts, rowid, title, summary, keywords, tags, body_markdown)
  VALUES ('delete', old.id, old.title, old.summary, old.keywords, old.tags, old.body_markdown);
  INSERT INTO articles_fts(rowid, title, summary, keywords, tags, body_markdown)
  VALUES (new.id, new.title, new.summary, new.keywords, new.tags, new.body_markdown);
END;

CREATE TABLE IF NOT EXISTS sync_meta (
  meta_key TEXT PRIMARY KEY,
  meta_value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
