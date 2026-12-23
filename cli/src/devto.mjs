import {
  getDbArticleCount,
  getLocalDateStamp,
  getMetaValue,
  setMetaValue,
  updateArticleBody,
  upsertArticleMetadata,
} from './db.mjs';

const DEFAULT_USERNAME = 'wyattdave';
const DEFAULT_USER_AGENT = 'wyattdave-blog-cli/1.0';
const FETCH_DELAY_MS = 300;

export const delayMs = (iMs) =>
  new Promise((fnResolve) => {
    setTimeout(fnResolve, iMs);
  });

export const normalizeTags = (oTagInput) => {
  if (Array.isArray(oTagInput)) {
    return oTagInput.map((sTag) => String(sTag).trim().toLowerCase()).filter(Boolean);
  }
  if (typeof oTagInput === 'string') {
    return oTagInput
      .split(',')
      .map((sTag) => sTag.trim().toLowerCase())
      .filter(Boolean);
  }
  return [];
};

const fetchDevToJson = async (sUrl, iMaxAttempts = 3) => {
  let iAttempt = 0;
  let oLastError = null;

  while (iAttempt < iMaxAttempts) {
    iAttempt += 1;
    try {
      const oResponse = await fetch(sUrl, {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: 'application/json',
        },
      });

      if (oResponse.ok) {
        return await oResponse.json();
      }

      const bRetryable = oResponse.status === 429 || oResponse.status >= 500;
      if (!bRetryable || iAttempt >= iMaxAttempts) {
        throw new Error(`Dev.to API returned HTTP ${oResponse.status} for ${sUrl}`);
      }

      const sRetryAfter = oResponse.headers.get('Retry-After');
      const iRetrySec = sRetryAfter ? Number.parseInt(sRetryAfter, 10) : 0;
      const iWait = Number.isFinite(iRetrySec) && iRetrySec > 0 ? Math.min(iRetrySec * 1000, 5000) : 500 * iAttempt;
      await delayMs(iWait);
    } catch (oError) {
      oLastError = oError instanceof Error ? oError : new Error(String(oError));
      if (iAttempt >= iMaxAttempts) {
        throw oLastError;
      }
      await delayMs(500 * iAttempt);
    }
  }

  throw oLastError || new Error(`Unable to fetch ${sUrl}`);
};

export const fetchArticleList = async (sUsername = DEFAULT_USERNAME) => {
  const sUrl = `https://dev.to/api/articles?username=${encodeURIComponent(sUsername)}&per_page=1000`;
  const aData = await fetchDevToJson(sUrl);
  if (!Array.isArray(aData)) {
    throw new Error('Unexpected response format from Dev.to article list endpoint.');
  }
  return aData;
};

export const fetchArticleDetail = async (iArticleId) => {
  const sUrl = `https://dev.to/api/articles/${iArticleId}`;
  const oDetail = await fetchDevToJson(sUrl);
  if (!oDetail || typeof oDetail.id !== 'number') {
    throw new Error(`Unexpected response format from Dev.to for article ${iArticleId}.`);
  }
  return oDetail;
};

export const ensureArticleBodyCached = async (oDb, oArticle) => {
  if (!oArticle) return null;
  if (oArticle.body_fetched === 1 && oArticle.body_markdown && oArticle.body_markdown.length > 0) {
    return oArticle;
  }

  const oDetail = await fetchArticleDetail(oArticle.id);
  const sBody = oDetail.body_markdown || '';
  updateArticleBody(oDb, oArticle.id, sBody);
  return {
    ...oArticle,
    body_markdown: sBody,
    body_fetched: 1,
  };
};

export const refreshBlogIndex = async (oDb, oOptions = {}) => {
  const sUsername = oOptions.username || DEFAULT_USERNAME;
  const bIncludeFullBody = Boolean(oOptions.full);
  const iMaxBodies = Number.isFinite(oOptions.maxBodies) ? oOptions.maxBodies : Infinity;
  const fnOnProgress = typeof oOptions.onProgress === 'function' ? oOptions.onProgress : null;

  const aRemote = await fetchArticleList(sUsername);
  let iChangedCount = 0;

  oDb.exec('BEGIN');
  try {
    aRemote.forEach((oArticle) => {
      const aTags = normalizeTags(oArticle.tag_list);
      const bChanged = upsertArticleMetadata(oDb, oArticle, aTags);
      if (bChanged) {
        iChangedCount += 1;
      }
    });
    oDb.exec('COMMIT');
  } catch (oError) {
    oDb.exec('ROLLBACK');
    throw oError;
  }

  let iBodiesFetched = 0;
  const aBodyErrors = [];

  if (bIncludeFullBody) {
    const aMissingBodies = oDb
      .prepare('SELECT id, title FROM articles WHERE body_fetched = 0 ORDER BY published_at DESC')
      .all();
    const aTarget = aMissingBodies.slice(0, iMaxBodies);

    for (let iIdx = 0; iIdx < aTarget.length; iIdx += 1) {
      const oItem = aTarget[iIdx];
      try {
        if (iIdx > 0) {
          await delayMs(FETCH_DELAY_MS);
        }
        const oDetail = await fetchArticleDetail(oItem.id);
        updateArticleBody(oDb, oItem.id, oDetail.body_markdown || '');
        iBodiesFetched += 1;
        if (fnOnProgress) {
          fnOnProgress(iBodiesFetched, aTarget.length, oItem.title);
        }
      } catch (oError) {
        aBodyErrors.push({
          id: oItem.id,
          message: oError instanceof Error ? oError.message : String(oError),
        });
      }
    }
  }

  const sToday = getLocalDateStamp();
  setMetaValue(oDb, 'last_sync_date', sToday);
  setMetaValue(oDb, 'last_sync_timestamp', new Date().toISOString());

  return {
    totalRemote: aRemote.length,
    totalLocal: getDbArticleCount(oDb),
    changedCount: iChangedCount,
    bodiesFetched: iBodiesFetched,
    bodyErrors: aBodyErrors,
    syncDate: sToday,
  };
};

export const ensureDailyAutoRefresh = async (oDb, oOptions = {}) => {
  if (oOptions.noRefresh) {
    return { refreshed: false, reason: 'disabled' };
  }

  const sToday = getLocalDateStamp();
  const sLastSyncDate = getMetaValue(oDb, 'last_sync_date');
  const iCount = getDbArticleCount(oDb);

  if (iCount > 0 && sLastSyncDate === sToday) {
    return { refreshed: false, reason: 'up-to-date', syncDate: sLastSyncDate };
  }

  try {
    const oSummary = await refreshBlogIndex(oDb, {
      username: oOptions.username || DEFAULT_USERNAME,
      full: false,
    });
    return { refreshed: true, reason: iCount === 0 ? 'initial' : 'daily', summary: oSummary };
  } catch (oError) {
    return {
      refreshed: false,
      reason: 'network-error',
      error: oError instanceof Error ? oError.message : String(oError),
    };
  }
};
