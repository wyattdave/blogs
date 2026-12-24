import { stripPlatformTopics } from './scope';
import type { SearchArticleMatch } from './types';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does', 'for',
  'from', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'me', 'my', 'of', 'on',
  'or', 'should', 'that', 'the', 'their', 'there', 'these', 'this', 'to', 'use',
  'using', 'was', 'we', 'what', 'when', 'where', 'which', 'who', 'why', 'with',
  'would', 'you', 'your', 'about', 'tell', 'explain', 'help', 'please', 'want',
  'whats', 's', 'ok', 'okay', 'well', 'best', 'practice', 'practices', 'work',
  'works', 'could', 'will', 'also', 'need', 'get', 'some', 'any', 'good', 'way',
  'ways', 'give', 'show', 'learn', 'examples', 'example', 'all', 'list', 'find',
  'search', 'blog', 'blogs', 'post', 'posts', 'article', 'articles', 'different',
]);

export const extractSearchTerms = (sQuery: string): string[] => {
  const aTokens = sQuery
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .map((sToken) => sToken.trim())
    .filter((sToken) => sToken.length >= 2 && !STOP_WORDS.has(sToken));

  return Array.from(new Set(aTokens)).slice(0, 12);
};

// Mirror getTopicTerms: when platform-product stripping empties the query
// (product-identity questions like "What is Dataverse?"), keep the raw terms so
// retrieval still runs; article scope is enforced separately by isPlatformArticle.
export const buildFtsQuery = (query: string): string => {
  const terms = extractSearchTerms(stripPlatformTopics(query));
  const effectiveTerms = terms.length ? terms : extractSearchTerms(query);
  return effectiveTerms.map((term) => `"${term}"*`).join(' OR ');
};

export const searchArticlesFts = async (
  database: D1Database,
  query: string,
  limit = 15
): Promise<SearchArticleMatch[]> => {
  const expression = buildFtsQuery(query);
  if (!expression) return [];

  // Rank original archive text; no fuzzy LIKE fallback or AI-generated metadata.
  const result = await database.prepare(
    `SELECT a.*, bm25(articles_fts, 10.0, 0.0, 0.0, 5.0, 1.0) AS rank
     FROM articles_fts
     INNER JOIN articles a ON a.id = articles_fts.rowid
     WHERE articles_fts MATCH ?
     ORDER BY rank ASC, a.id ASC
     LIMIT ?`
  ).bind(`{title tags body_markdown} : (${expression})`, limit).all<SearchArticleMatch>();
  if (!result.success) throw new Error('Archive search failed.');
  return result.results || [];
};

export const listRecentArticles = async (
  database: D1Database,
  limit = 20
): Promise<SearchArticleMatch[]> => {
  const result = await database.prepare(
    `SELECT *, 0 AS rank
     FROM articles
     ORDER BY published_at DESC, id DESC
     LIMIT ?`
  ).bind(limit).all<SearchArticleMatch>();
  if (!result.success) throw new Error('Archive listing failed.');
  return result.results || [];
};

export const getArchiveStats = async (
  oDb: D1Database
): Promise<{
  totalIndexed: number;
  latestPublishedAt: string | null;
  lastSyncSummary: Record<string, unknown> | null;
}> => {
  const oCountRow = await oDb
    .prepare('SELECT COUNT(*) AS count, MAX(published_at) AS latest FROM articles')
    .first<{ count: number; latest: string | null }>();

  const oSyncRow = await oDb
    .prepare("SELECT meta_value FROM sync_meta WHERE meta_key = 'last_sync_summary'")
    .first<{ meta_value: string }>();

  let oLastSync: Record<string, unknown> | null = null;
  if (oSyncRow?.meta_value) {
    try {
      oLastSync = JSON.parse(oSyncRow.meta_value) as Record<string, unknown>;
    } catch {
      oLastSync = null;
    }
  }

  return {
    totalIndexed: oCountRow?.count ?? 0,
    latestPublishedAt: oCountRow?.latest ?? null,
    lastSyncSummary: oLastSync,
  };
};
