import type { SearchArticleMatch } from './types';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does', 'for',
  'from', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'me', 'my', 'of', 'on',
  'or', 'should', 'that', 'the', 'their', 'there', 'these', 'this', 'to', 'use',
  'using', 'was', 'we', 'what', 'when', 'where', 'which', 'who', 'why', 'with',
  'would', 'you', 'your', 'about', 'tell', 'explain', 'help', 'please', 'want',
]);

export const extractSearchTerms = (sQuery: string): string[] => {
  const aTokens = sQuery
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]+/g, ' ')
    .split(/\s+/)
    .map((sToken) => sToken.trim())
    .filter((sToken) => sToken.length >= 2 && !STOP_WORDS.has(sToken));

  return Array.from(new Set(aTokens)).slice(0, 12);
};

export const buildFtsQuery = (sRawQuery: string): string => {
  const aTerms = extractSearchTerms(sRawQuery);
  if (aTerms.length === 0) {
    const aFallback = sRawQuery
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, ' ')
      .split(/\s+/)
      .filter((sToken) => sToken.length >= 2)
      .slice(0, 6);
    if (aFallback.length === 0) {
      return '';
    }
    return aFallback.map((sToken) => `"${sToken}"*`).join(' OR ');
  }

  return aTerms.map((sToken) => `"${sToken}"*`).join(' OR ');
};

export const searchArticlesFts = async (
  oDb: D1Database,
  sQuery: string,
  iLimit = 3
): Promise<SearchArticleMatch[]> => {
  const sFtsExpression = buildFtsQuery(sQuery);
  const iSafeLimit = Math.max(1, Math.min(10, iLimit));

  if (!sFtsExpression) {
    return [];
  }

  try {
    // BM25 weights: title=10, summary=6, keywords=8, tags=5, body_markdown=1
    const oFtsResult = await oDb
      .prepare(
        `SELECT
          a.id,
          a.title,
          a.slug,
          a.url,
          a.description,
          a.tags,
          a.published_at,
          a.edited_at,
          a.summary,
          a.keywords,
          a.body_markdown,
          a.indexed_at,
          bm25(articles_fts, 10.0, 6.0, 8.0, 5.0, 1.0) AS rank
        FROM articles_fts
        INNER JOIN articles a ON a.id = articles_fts.rowid
        WHERE articles_fts MATCH ?
        ORDER BY rank ASC
        LIMIT ?`
      )
      .bind(sFtsExpression, iSafeLimit)
      .all<SearchArticleMatch>();

    const aMatches = oFtsResult.results || [];
    if (aMatches.length > 0) {
      return aMatches;
    }
  } catch {
    // Fallback to LIKE search if FTS query syntax encounters an unexpected token
  }

  const aTerms = extractSearchTerms(sQuery).slice(0, 4);
  if (aTerms.length === 0) {
    return [];
  }

  const sLikeClauses = aTerms
    .map(() => '(LOWER(title) LIKE ? OR LOWER(keywords) LIKE ? OR LOWER(summary) LIKE ? OR LOWER(tags) LIKE ?)')
    .join(' OR ');

  const aBindings: unknown[] = [];
  aTerms.forEach((sTerm) => {
    const sPattern = `%${sTerm}%`;
    aBindings.push(sPattern, sPattern, sPattern, sPattern);
  });
  aBindings.push(iSafeLimit);

  const oLikeResult = await oDb
    .prepare(
      `SELECT
        id, title, slug, url, description, tags, published_at,
        edited_at, summary, keywords, body_markdown, indexed_at,
        0 AS rank
      FROM articles
      WHERE ${sLikeClauses}
      ORDER BY published_at DESC
      LIMIT ?`
    )
    .bind(...aBindings)
    .all<SearchArticleMatch>();

  return oLikeResult.results || [];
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
