import { DEFAULT_GEMINI_MODEL, extractAiText, generateWithHeliumFallback } from './ai';
import { ARCHIVE_AUTHOR, isPlatformArticle } from './scope';
import type {
  DevToArticleDetail,
  DevToArticleSummary,
  Env,
  SyncRunResult,
} from './types';

export { extractAiText };

const DEFAULT_USER_AGENT = 'wyattdave-blog-bot/1.0';
const DEFAULT_BATCH_LIMIT = 12;
const DEFAULT_INDEX_MODEL = '@cf/meta/llama-3.2-3b-instruct';
const MAX_MARKDOWN_FOR_ENRICHMENT = 10000;

export interface EnrichmentOutput {
  summary: string;
  keywords: string[];
}
const FETCH_DELAY_MS = 350;

interface StoredSyncStamp {
  id: number;
  published_at: string;
  edited_at: string | null;
}

export const cleanMarkdownForEnrichment = (sMarkdown: string): string => {
  const sWithoutImages = sMarkdown
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, sAlt: string) => (sAlt ? `[Image: ${sAlt}]` : ''))
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (sWithoutImages.length <= MAX_MARKDOWN_FOR_ENRICHMENT) {
    return sWithoutImages;
  }
  return `${sWithoutImages.slice(0, MAX_MARKDOWN_FOR_ENRICHMENT)}\n\n[Truncated for summary generation]`;
};
export const delayMilliseconds = (iMilliseconds: number): Promise<void> =>
  new Promise((fnResolve) => {
    setTimeout(fnResolve, iMilliseconds);
  });

export const normalizeTagList = (oTagInput: string[] | string | undefined): string[] => {
  if (Array.isArray(oTagInput)) {
    return oTagInput.map((sTag) => sTag.trim().toLowerCase()).filter(Boolean);
  }
  if (typeof oTagInput === 'string') {
    return oTagInput
      .split(',')
      .map((sTag) => sTag.trim().toLowerCase())
      .filter(Boolean);
  }
  return [];
};

export const hasArticleChanged = (
  oRemote: DevToArticleSummary,
  oExisting: StoredSyncStamp | undefined
): boolean => {
  if (!oExisting) {
    return true;
  }
  const sRemoteEdited = oRemote.edited_at ?? '';
  const sExistingEdited = oExisting.edited_at ?? '';
  if (sRemoteEdited !== sExistingEdited) {
    return true;
  }
  const sRemotePublished = oRemote.published_timestamp ?? '';
  if (sRemotePublished !== oExisting.published_at) {
    return true;
  }
  return false;
};

const fetchWithRetry = async (
  sUrl: string,
  sUserAgent: string,
  iMaxAttempts = 3
): Promise<Response> => {
  let iAttempt = 0;
  let oLastError: Error | null = null;

  while (iAttempt < iMaxAttempts) {
    iAttempt += 1;
    try {
      const oResponse = await fetch(sUrl, {
        headers: {
          'User-Agent': sUserAgent,
          Accept: 'application/json',
        },
      });

      if (oResponse.ok) {
        return oResponse;
      }

      const bRetryable = oResponse.status === 429 || oResponse.status >= 500;
      if (!bRetryable || iAttempt >= iMaxAttempts) {
        throw new Error(`Dev.to API returned HTTP ${oResponse.status} for ${sUrl}`);
      }

      const sRetryAfter = oResponse.headers.get('Retry-After');
      const iRetrySeconds = sRetryAfter ? Number.parseInt(sRetryAfter, 10) : 0;
      const iWaitMs =
        Number.isFinite(iRetrySeconds) && iRetrySeconds > 0
          ? Math.min(iRetrySeconds * 1000, 5000)
          : 600 * iAttempt;
      await delayMilliseconds(iWaitMs);
    } catch (oError) {
      oLastError = oError instanceof Error ? oError : new Error(String(oError));
      if (iAttempt >= iMaxAttempts) {
        throw oLastError;
      }
      await delayMilliseconds(600 * iAttempt);
    }
  }

  throw oLastError ?? new Error(`Failed to fetch ${sUrl}`);
};

export const fetchRemoteArticleList = async (
  sUsername: string,
  sUserAgent: string
): Promise<DevToArticleSummary[]> => {
  const pageSize = 1000;
  const articles: DevToArticleSummary[] = [];
  for (let page = 1; ; page += 1) {
    const url = `https://dev.to/api/articles?username=${encodeURIComponent(sUsername)}&per_page=${pageSize}&page=${page}`;
    const response = await fetchWithRetry(url, sUserAgent);
    const batch: unknown = await response.json();
    if (!Array.isArray(batch) || !batch.every((article) => Number.isInteger(article?.id) &&
        typeof article.title === 'string' && typeof article.url === 'string' &&
        article.user?.username === sUsername)) {
      throw new Error('Unexpected Dev.to article list response format.');
    }
    articles.push(...batch);
    if (batch.length < pageSize) return articles;
    await delayMilliseconds(FETCH_DELAY_MS);
  }
};

export const fetchRemoteArticleDetail = async (
  iArticleId: number,
  sUserAgent: string
): Promise<DevToArticleDetail> => {
  const sUrl = `https://dev.to/api/articles/${iArticleId}`;
  const oResponse = await fetchWithRetry(sUrl, sUserAgent);
  const oArticle = (await oResponse.json()) as DevToArticleDetail;

  if (!oArticle || typeof oArticle.id !== 'number') {
    throw new Error(`Invalid Dev.to article detail payload for ID ${iArticleId}.`);
  }
  return oArticle;
};

export const parseEnrichmentJson = (
  sRawResponse: string,
  sFallbackDescription: string,
  aFallbackTags: string[]
): EnrichmentOutput => {
  const sTrimmed = sRawResponse.trim();
  const sCleaned = sTrimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const iStart = sCleaned.indexOf('{');
  const iEnd = sCleaned.lastIndexOf('}');
  const sJsonSlice = iStart >= 0 && iEnd > iStart ? sCleaned.slice(iStart, iEnd + 1) : sCleaned;

  try {
    const oParsed = JSON.parse(sJsonSlice) as { summary?: unknown; keywords?: unknown };
    const sSummary =
      typeof oParsed.summary === 'string' && oParsed.summary.trim().length > 0
        ? oParsed.summary.trim()
        : sFallbackDescription.trim();

    const aKeywords = Array.isArray(oParsed.keywords)
      ? oParsed.keywords
          .filter((oItem): oItem is string => typeof oItem === 'string')
          .map((sKeyword) => sKeyword.trim())
          .filter(Boolean)
          .slice(0, 18)
      : aFallbackTags;

    return {
      summary: sSummary,
      keywords: aKeywords.length > 0 ? aKeywords : aFallbackTags,
    };
  } catch {
    return {
      summary: sFallbackDescription.trim(),
      keywords: aFallbackTags,
    };
  }
};

const enrichArticleWithAi = async (
  oEnv: Env,
  oArticle: DevToArticleDetail,
  aTags: string[]
): Promise<EnrichmentOutput> => {
  const sModel = oEnv.INDEX_MODEL || DEFAULT_INDEX_MODEL;
  const sGeminiModel = oEnv.GEMINI_INDEX_MODEL || oEnv.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  const sCleanedBody = cleanMarkdownForEnrichment(oArticle.body_markdown || '');

  const sSystemPrompt = [
    'You are a technical indexing assistant for David Wyatt (wyattdave) Power Platform blog posts.',
    'Return ONLY valid JSON with exact keys "summary" and "keywords".',
    '"summary": 2-3 concise technical sentences explaining the problem solved and key takeaways.',
    '"keywords": an array of 10-15 specific search terms, connectors, Power Automate actions, Power Apps functions, Copilot Studio concepts, Dataverse tables, or formulas covered in the post.',
    'Do not wrap the JSON in markdown fences or add extra commentary.',
  ].join(' ');

  const sUserPrompt = [
    `Title: ${oArticle.title}`,
    `Tags: ${aTags.join(', ')}`,
    'Markdown Body:',
    sCleanedBody,
  ].join('\n');

  try {
    const oGeneration = await generateWithHeliumFallback(oEnv, {
      messages: [
        { role: 'system', content: sSystemPrompt },
        { role: 'user', content: sUserPrompt },
      ],
      maxTokens: 450,
      temperature: 0.1,
      geminiModel: sGeminiModel,
      geminiThinkingLevel: 'minimal',
      cloudflarePrimaryModel: sModel,
    });
    return parseEnrichmentJson(oGeneration.text, oArticle.description || oArticle.title, aTags);
  } catch {
    return {
      summary: (oArticle.description || oArticle.title).trim(),
      keywords: aTags,
    };
  }
};

const loadStoredSyncStamps = async (oDb: D1Database): Promise<Map<number, StoredSyncStamp>> => {
  const oQuery = await oDb
    .prepare('SELECT id, published_at, edited_at FROM articles')
    .all<StoredSyncStamp>();

  const oStampMap = new Map<number, StoredSyncStamp>();
  (oQuery.results || []).forEach((oRow) => {
    oStampMap.set(oRow.id, oRow);
  });
  return oStampMap;
};

const upsertArticleRecord = async (
  oDb: D1Database,
  oArticle: DevToArticleDetail,
  aTags: string[]
): Promise<void> => {
  const sTags = aTags.join(', ');
  const sIndexedAt = new Date().toISOString();

  await oDb
    .prepare(
      `INSERT INTO articles (
        id, title, slug, url, description, tags,
        published_at, edited_at, summary, keywords, body_markdown, indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        slug = excluded.slug,
        url = excluded.url,
        description = excluded.description,
        tags = excluded.tags,
        published_at = excluded.published_at,
        edited_at = excluded.edited_at,
        summary = excluded.summary,
        keywords = excluded.keywords,
        body_markdown = excluded.body_markdown,
        indexed_at = excluded.indexed_at`
    )
    .bind(
      oArticle.id,
      oArticle.title || 'Untitled',
      oArticle.slug || String(oArticle.id),
      oArticle.url,
      oArticle.description || '',
      sTags,
      oArticle.published_timestamp || '',
      oArticle.edited_at || null,
      oArticle.description || '',
      sTags,
      oArticle.body_markdown || '',
      sIndexedAt
    )
    .run();
};

const recordSyncMetadata = async (oDb: D1Database, oResult: SyncRunResult): Promise<void> => {
  const sNow = new Date().toISOString();
  await oDb
    .prepare(
      `INSERT INTO sync_meta (meta_key, meta_value, updated_at)
       VALUES ('last_sync_summary', ?, ?)
       ON CONFLICT(meta_key) DO UPDATE SET
         meta_value = excluded.meta_value,
         updated_at = excluded.updated_at`
    )
    .bind(JSON.stringify(oResult), sNow)
    .run();
};

export const runBlogSync = async (
  oEnv: Env,
  iBatchOverride?: number
): Promise<SyncRunResult> => {
  const sUserAgent = oEnv.DEVTO_USER_AGENT || DEFAULT_USER_AGENT;
  const iConfiguredLimit = Number.parseInt(oEnv.SYNC_BATCH_LIMIT || String(DEFAULT_BATCH_LIMIT), 10);
  const iBatchLimit = Math.max(
    1,
    Math.min(
      25,
      typeof iBatchOverride === 'number' && Number.isFinite(iBatchOverride)
        ? iBatchOverride
        : Number.isFinite(iConfiguredLimit)
          ? iConfiguredLimit
          : DEFAULT_BATCH_LIMIT
    )
  );

  const allPosts = await fetchRemoteArticleList(ARCHIVE_AUTHOR, sUserAgent);
  if (!allPosts.length) throw new Error('The Dev.to archive returned no posts; leaving the index unchanged.');
  const aRemoteArticles = allPosts.filter((article) =>
    article.user?.username === ARCHIVE_AUTHOR && isPlatformArticle({
      ...article, tags: normalizeTagList(article.tag_list).join(', '),
    })
  );
  const oStoredMap = await loadStoredSyncStamps(oEnv.DB);

  const remoteIds = new Set(aRemoteArticles.map((article) => article.id));
  const staleIds = [...oStoredMap.keys()].filter((id) => !remoteIds.has(id));
  if (staleIds.length) {
    await oEnv.DB.batch(staleIds.map((id) => oEnv.DB.prepare('DELETE FROM articles WHERE id = ?').bind(id)));
  }
  const aPendingArticles = aRemoteArticles.filter((oRemote) =>
    hasArticleChanged(oRemote, oStoredMap.get(oRemote.id))
  );

  const aBatch = aPendingArticles.slice(0, iBatchLimit);
  const aIndexedIds: number[] = [];
  const aErrors: Array<{ id: number; message: string }> = [];

  for (let iIndex = 0; iIndex < aBatch.length; iIndex += 1) {
    const oSummary = aBatch[iIndex];
    try {
      if (iIndex > 0) {
        await delayMilliseconds(FETCH_DELAY_MS);
      }

      const oDetail = await fetchRemoteArticleDetail(oSummary.id, sUserAgent);
      const aTags = normalizeTagList(oDetail.tag_list ?? oDetail.tags ?? oSummary.tag_list);
      if (oDetail.id !== oSummary.id || oDetail.user?.username !== ARCHIVE_AUTHOR ||
          !isPlatformArticle({ ...oDetail, tags: aTags.join(', ') }) || !oDetail.body_markdown?.trim()) {
        throw new Error('Article is not a published Power Platform post from the configured archive.');
      }
      await upsertArticleRecord(oEnv.DB, oDetail, aTags);
      aIndexedIds.push(oSummary.id);
    } catch (oError) {
      const sMessage = oError instanceof Error ? oError.message : 'Unknown sync error';
      aErrors.push({ id: oSummary.id, message: sMessage });
    }
  }

  const oResult: SyncRunResult = {
    totalRemote: aRemoteArticles.length,
    totalStoredBefore: oStoredMap.size,
    pendingCount: aPendingArticles.length,
    processedCount: aIndexedIds.length,
    remainingCount: Math.max(0, aPendingArticles.length - aIndexedIds.length),
    indexedIds: aIndexedIds,
    errors: aErrors,
  };

  await recordSyncMetadata(oEnv.DB, oResult);
  return oResult;
};
