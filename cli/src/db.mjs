import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_DB_DIR = path.join(os.homedir(), '.wyattblog');
const DEFAULT_DB_FILE = 'blogs.sqlite';

export const resolveDatabasePath = (sOverridePath = '') => {
  if (sOverridePath && sOverridePath.trim().length > 0) {
    return path.resolve(sOverridePath.trim());
  }
  if (process.env.WYATTBLOG_DB_PATH && process.env.WYATTBLOG_DB_PATH.trim().length > 0) {
    return path.resolve(process.env.WYATTBLOG_DB_PATH.trim());
  }
  return path.join(DEFAULT_DB_DIR, DEFAULT_DB_FILE);
};

export const openBlogDatabase = (sOverridePath = '') => {
  const sDbPath = resolveDatabasePath(sOverridePath);
  const sDir = path.dirname(sDbPath);
  fs.mkdirSync(sDir, { recursive: true });

  const oDb = new DatabaseSync(sDbPath);
  oDb.exec('PRAGMA journal_mode = WAL;');
  oDb.exec('PRAGMA foreign_keys = ON;');

  oDb.exec(`
    CREATE TABLE IF NOT EXISTS articles (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      slug TEXT NOT NULL,
      url TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      tags_text TEXT NOT NULL DEFAULT '',
      published_at TEXT NOT NULL DEFAULT '',
      edited_at TEXT,
      reading_time_minutes INTEGER NOT NULL DEFAULT 0,
      positive_reactions_count INTEGER NOT NULL DEFAULT 0,
      body_markdown TEXT NOT NULL DEFAULT '',
      body_fetched INTEGER NOT NULL DEFAULT 0,
      indexed_at TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_articles_published_at ON articles(published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_articles_slug ON articles(slug);

    CREATE TABLE IF NOT EXISTS article_tags (
      article_id INTEGER NOT NULL,
      tag TEXT NOT NULL,
      PRIMARY KEY (article_id, tag),
      FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_article_tags_tag ON article_tags(tag);

    CREATE TABLE IF NOT EXISTS sync_meta (
      meta_key TEXT PRIMARY KEY,
      meta_value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  return { oDb, sDbPath };
};

export const getMetaValue = (oDb, sKey) => {
  const oRow = oDb.prepare('SELECT meta_value FROM sync_meta WHERE meta_key = ?').get(sKey);
  return oRow ? oRow.meta_value : null;
};

export const setMetaValue = (oDb, sKey, sValue) => {
  const sNow = new Date().toISOString();
  oDb
    .prepare(
      `INSERT INTO sync_meta (meta_key, meta_value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(meta_key) DO UPDATE SET
         meta_value = excluded.meta_value,
         updated_at = excluded.updated_at`
    )
    .run(sKey, String(sValue), sNow);
};

export const getLocalDateStamp = (oDate = new Date()) => {
  const sYear = String(oDate.getFullYear());
  const sMonth = String(oDate.getMonth() + 1).padStart(2, '0');
  const sDay = String(oDate.getDate()).padStart(2, '0');
  return `${sYear}-${sMonth}-${sDay}`;
};

export const parseTagsJson = (sTagsJson) => {
  try {
    const aParsed = JSON.parse(sTagsJson || '[]');
    return Array.isArray(aParsed) ? aParsed : [];
  } catch {
    return [];
  }
};

export const upsertArticleMetadata = (oDb, oArticle, aTags) => {
  const sNow = new Date().toISOString();
  const sTagsJson = JSON.stringify(aTags);
  const sTagsText = aTags.join(', ');

  const oExisting = oDb
    .prepare('SELECT published_at, edited_at, body_fetched, body_markdown FROM articles WHERE id = ?')
    .get(oArticle.id);

  const bChanged =
    !oExisting ||
    (oExisting.edited_at || '') !== (oArticle.edited_at || '') ||
    (oExisting.published_at || '') !== (oArticle.published_timestamp || '');

  const iBodyFetched = bChanged ? 0 : oExisting.body_fetched;
  const sBodyMarkdown = bChanged ? '' : oExisting.body_markdown;

  oDb
    .prepare(
      `INSERT INTO articles (
        id, title, slug, url, description, tags_json, tags_text,
        published_at, edited_at, reading_time_minutes, positive_reactions_count,
        body_markdown, body_fetched, indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        slug = excluded.slug,
        url = excluded.url,
        description = excluded.description,
        tags_json = excluded.tags_json,
        tags_text = excluded.tags_text,
        published_at = excluded.published_at,
        edited_at = excluded.edited_at,
        reading_time_minutes = excluded.reading_time_minutes,
        positive_reactions_count = excluded.positive_reactions_count,
        body_markdown = excluded.body_markdown,
        body_fetched = excluded.body_fetched,
        indexed_at = excluded.indexed_at`
    )
    .run(
      oArticle.id,
      oArticle.title || 'Untitled',
      oArticle.slug || String(oArticle.id),
      oArticle.url || '',
      oArticle.description || '',
      sTagsJson,
      sTagsText,
      oArticle.published_timestamp || '',
      oArticle.edited_at || null,
      Number(oArticle.reading_time_minutes || 0),
      Number(oArticle.positive_reactions_count || 0),
      sBodyMarkdown,
      iBodyFetched,
      sNow
    );

  oDb.prepare('DELETE FROM article_tags WHERE article_id = ?').run(oArticle.id);
  const oInsertTag = oDb.prepare('INSERT OR IGNORE INTO article_tags (article_id, tag) VALUES (?, ?)');
  aTags.forEach((sTag) => {
    oInsertTag.run(oArticle.id, sTag);
  });

  return bChanged;
};

export const updateArticleBody = (oDb, iArticleId, sBodyMarkdown) => {
  const sNow = new Date().toISOString();
  oDb
    .prepare(
      `UPDATE articles
       SET body_markdown = ?, body_fetched = 1, indexed_at = ?
       WHERE id = ?`
    )
    .run(sBodyMarkdown || '', sNow, iArticleId);
};

export const countArticlesInDb = (oDb, sTagInput = '') => {
  const sTag = typeof sTagInput === 'string' ? sTagInput.trim().toLowerCase() : '';
  if (sTag) {
    const oRow = oDb
      .prepare(
        `SELECT COUNT(*) AS count
         FROM articles a
         INNER JOIN article_tags t ON t.article_id = a.id
         WHERE t.tag = ?`
      )
      .get(sTag);
    return oRow ? Number(oRow.count) : 0;
  }
  const oRow = oDb.prepare('SELECT COUNT(*) AS count FROM articles').get();
  return oRow ? Number(oRow.count) : 0;
};

export const listArticlesFromDb = (oDb, oOptions = {}) => {
  const iLimit = Number.isFinite(oOptions.limit) ? Math.max(1, oOptions.limit) : 50;
  const iOffset = Number.isFinite(oOptions.offset) ? Math.max(0, oOptions.offset) : 0;
  const sTag = typeof oOptions.tag === 'string' ? oOptions.tag.trim().toLowerCase() : '';
  const sOrder = oOptions.oldest ? 'ASC' : 'DESC';

  if (sTag) {
    return oDb
      .prepare(
        `SELECT a.*
         FROM articles a
         INNER JOIN article_tags t ON t.article_id = a.id
         WHERE t.tag = ?
         ORDER BY a.published_at ${sOrder}, a.id ${sOrder}
         LIMIT ? OFFSET ?`
      )
      .all(sTag, iLimit, iOffset);
  }

  return oDb
    .prepare(`SELECT * FROM articles ORDER BY published_at ${sOrder}, id ${sOrder} LIMIT ? OFFSET ?`)
    .all(iLimit, iOffset);
};

export const listTagsFromDb = (oDb) =>
  oDb
    .prepare(
      `SELECT tag, COUNT(*) AS count
       FROM article_tags
       GROUP BY tag
       ORDER BY count DESC, tag ASC`
    )
    .all();

export const findArticleByIdentifier = (oDb, sIdentifier) => {
  const sTrimmed = String(sIdentifier || '').trim();
  if (!sTrimmed) return null;

  if (/^\d+$/.test(sTrimmed)) {
    const oById = oDb.prepare('SELECT * FROM articles WHERE id = ?').get(Number(sTrimmed));
    if (oById) return oById;
  }

  const oBySlug = oDb
    .prepare('SELECT * FROM articles WHERE LOWER(slug) = LOWER(?)')
    .get(sTrimmed);
  if (oBySlug) return oBySlug;

  const oByPartial = oDb
    .prepare('SELECT * FROM articles WHERE LOWER(slug) LIKE LOWER(?) OR LOWER(title) LIKE LOWER(?) ORDER BY published_at DESC LIMIT 1')
    .get(`%${sTrimmed}%`, `%${sTrimmed}%`);
  return oByPartial || null;
};

export const getDbArticleCount = (oDb) => {
  const oRow = oDb.prepare('SELECT COUNT(*) AS count FROM articles').get();
  return oRow ? Number(oRow.count) : 0;
};
