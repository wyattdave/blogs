import type {
  DevToArticleDetail,
  DevToArticleSummary,
  Env,
  SyncRunResult,
} from './types';

const DEFAULT_USERNAME = 'wyattdave';
const DEFAULT_USER_AGENT = 'wyattdave-blog-bot/1.0';
const DEFAULT_BATCH_LIMIT = 12;
const DEFAULT_INDEX_MODEL = '@cf/meta/llama-3.2-3b-instruct';
const FETCH_DELAY_MS = 350;
const MAX_MARKDOWN_FOR_ENRICHMENT = 10000;

interface StoredSyncStamp {
  id: number;
  published_at: string;
  edited_at: string | null;
}

interface EnrichmentOutput {
  summary: string;
  keywords: string[];
}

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
  const sUrl = `https://dev.to/api/articles?username=${encodeURIComponent(sUsername)}&per_page=1000`;
  const oResponse = await fetchWithRetry(sUrl, sUserAgent);
  const aArticles = (await oResponse.json()) as unknown;

  if (!Array.isArray(aArticles)) {
    throw new Error('Unexpected Dev.to article list response format.');
  }
  return aArticles as DevToArticleSummary[];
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

export const extractAiText = (oAiResult: unknown): string => {
  if (typeof oAiResult === 'string') {
    return oAiResult;
  }
  if (oAiResult && typeof oAiResult === 'object') {
    const oRecord = oAiResult as Record<string, unknown>;
    if (typeof oRecord.response === 'string') {
      return oRecord.response;
    }
    const aChoices = oRecord.choices as Array<{ message?: { content?: string } }> | undefined;
    if (Array.isArray(aChoices) && typeof aChoices[0]?.message?.content === 'string') {
      return aChoices[0].message.content;
    }
  }
  return '';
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
    const oAiResult = await oEnv.AI.run(sModel as keyof AiModels, {
      messages: [
        { role: 'system', content: sSystemPrompt },
        { role: 'user', content: sUserPrompt },
      ],
      max_tokens: 450,
      temperature: 0.1,
    });
    const sRawText = extractAiText(oAiResult);
    return parseEnrichmentJson(sRawText, oArticle.description || oArticle.title, aTags);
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
  aTags: string[],
  oEnrichment: EnrichmentOutput
): Promise<void> => {
  const sTags = aTags.join(', ');
  const sKeywords = oEnrichment.keywords.join(', ');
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
      oEnrichment.summary,
      sKeywords,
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
  const sUsername = oEnv.DEVTO_USERNAME || DEFAULT_USERNAME;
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

  const aRemoteArticles = await fetchRemoteArticleList(sUsername, sUserAgent);
  const oStoredMap = await loadStoredSyncStamps(oEnv.DB);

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
      const oEnrichment = await enrichArticleWithAi(oEnv, oDetail, aTags);

      await upsertArticleRecord(oEnv.DB, oDetail, aTags, oEnrichment);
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
