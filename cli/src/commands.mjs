import { execFile } from 'node:child_process';
import {
  countArticlesInDb,
  findArticleByIdentifier,
  getDbArticleCount,
  getMetaValue,
  listArticlesFromDb,
  listTagsFromDb,
  openBlogDatabase,
  parseTagsJson,
} from './db.mjs';
import {
  ensureArticleBodyCached,
  ensureDailyAutoRefresh,
  refreshBlogIndex,
} from './devto.mjs';
import { calculatePagination, runInteractiveListPager } from './pager.mjs';
import { rankArticlesBm25 } from './search.mjs';
import { displayInPager, renderMarkdownForTerminal } from './terminal.mjs';

const formatShortDate = (sIso) => (sIso ? String(sIso).slice(0, 10) : '----------');

const openUrlInBrowser = (sUrl) =>
  new Promise((fnResolve, fnReject) => {
    const sPlatform = process.platform;
    let sCmd = 'xdg-open';
    let aArgs = [sUrl];

    if (sPlatform === 'win32') {
      sCmd = 'cmd.exe';
      aArgs = ['/c', 'start', '', sUrl];
    } else if (sPlatform === 'darwin') {
      sCmd = 'open';
      aArgs = [sUrl];
    }

    execFile(sCmd, aArgs, (oError) => {
      if (oError) {
        fnReject(oError);
        return;
      }
      fnResolve();
    });
  });

export const parseCliArguments = (aArgv) => {
  const aPositionals = [];
  const oFlags = {};

  const aValueFlags = ['limit', 'tag', 'db', 'max-bodies', 'username', 'page'];

  for (let iIndex = 0; iIndex < aArgv.length; iIndex += 1) {
    const sArg = aArgv[iIndex];
    if (sArg === '--') {
      aPositionals.push(...aArgv.slice(iIndex + 1));
      break;
    }

    if (sArg.startsWith('--')) {
      const sRaw = sArg.slice(2);
      const iEqIndex = sRaw.indexOf('=');
      if (iEqIndex >= 0) {
        const sKey = sRaw.slice(0, iEqIndex);
        const sVal = sRaw.slice(iEqIndex + 1);
        oFlags[sKey] = sVal;
      } else {
        const sNext = aArgv[iIndex + 1];
        const bHasValue =
          sNext !== undefined &&
          !sNext.startsWith('-') &&
          aValueFlags.includes(sRaw);
        if (bHasValue) {
          oFlags[sRaw] = sNext;
          iIndex += 1;
        } else {
          oFlags[sRaw] = true;
        }
      }
    } else if (sArg.startsWith('-') && sArg.length === 2) {
      const sShort = sArg.slice(1);
      const oShortMap = { n: 'limit', t: 'tag', j: 'json', h: 'help', f: 'full', p: 'pager', r: 'raw', a: 'all' };
      const sMapped = oShortMap[sShort] || sShort;
      const sNext = aArgv[iIndex + 1];
      if (['limit', 'tag', 'page'].includes(sMapped) && sNext && !sNext.startsWith('-')) {
        oFlags[sMapped] = sNext;
        iIndex += 1;
      } else {
        oFlags[sMapped] = true;
      }
    } else {
      aPositionals.push(sArg);
    }
  }

  return {
    command: (aPositionals[0] || 'help').toLowerCase(),
    args: aPositionals.slice(1),
    flags: oFlags,
  };
};

export const formatHelpText = () =>
  [
    'wyattblog — Local SQLite index & Agent CLI for David Wyatt (@wyattdave) Dev.to blogs',
    '',
    'USAGE:',
    '  wyattblog <command> [arguments] [options]',
    '',
    'COMMANDS:',
    '  query <question>       Concept-aware BM25 search (synonyms, stemming, typo tolerance)',
    '  list                   List blogs with pagination (interactive pager on TTY or --page/--last/--all)',
    '  tags [tag]             List all tags with post counts, or list blogs for a specific <tag>',
    '  view <id|slug|title>   Read a blog formatted nicely in the terminal (alias: read, show)',
    '  open <id|slug|title>   Open the Dev.to blog post in your default browser (or --terminal)',
    '  refresh                Force refresh local SQLite index from Dev.to (--full to cache all bodies)',
    '  status                 Show local SQLite path, cached counts, and last daily sync date',
    '',
    'OPTIONS:',
    '  --json, -j             Output machine-readable JSON (ideal for AI agents)',
    '  --limit, -n <num>      Items per page / max results (default: 3 for query, 25 for list)',
    '  --page <num>           Jump directly to page <num> (1-based) in list / tags <tag>',
    '  --last                 Jump directly to the last page (oldest 25) in list / tags <tag>',
    '  --oldest               Sort list oldest-first instead of newest-first',
    '  --all, -a              Print all matching blogs without paging',
    '  --no-pager             Print a single page of list output without entering the interactive pager',
    '  --tag, -t <tag>        Filter query or list results by a specific tag',
    '  --full, -f             Include full markdown body in query output or fetch all bodies on refresh',
    '  --pager, -p            Open formatted blog in scrollable pager (view/read) or interactive pager (list)',
    '  --raw, -r              Print raw unformatted markdown for view/read',
    '  --terminal             Use with "open" to read the blog in the terminal instead of a browser',
    '  --no-refresh           Skip the automatic once-per-day Dev.to sync check',
    '  --db <path>            Override local SQLite database file path',
    '  --help, -h             Show this help text',
    '',
    'EXAMPLES:',
    '  wyattblog list                              # Interactive pager (n=next, p=prev, l=last, r <#>=read)',
    '  wyattblog list --page 2                     # Jump straight to items 26-50',
    '  wyattblog list --last                       # Jump straight to the last 25 posts',
    '  wyattblog list --all --tag copilotstudio    # Show every post for a tag',
    '  wyattblog query "power automate exception handling"',
    '  wyattblog read 1329073 --pager',
    '  wyattblog open 1329073 --terminal',
  ].join('\n');

const serializeArticleForJson = (oArticle, bIncludeBody = false) => {
  const oBase = {
    id: oArticle.id,
    title: oArticle.title,
    slug: oArticle.slug,
    url: oArticle.url,
    description: oArticle.description,
    tags: parseTagsJson(oArticle.tags_json),
    publishedAt: oArticle.published_at,
    editedAt: oArticle.edited_at,
    readingTimeMinutes: oArticle.reading_time_minutes,
    reactions: oArticle.positive_reactions_count,
    bodyCached: oArticle.body_fetched === 1,
  };
  if (bIncludeBody) {
    return { ...oBase, bodyMarkdown: oArticle.body_markdown || '' };
  }
  return oBase;
};

const emitOutput = (oIo, bJson, oJsonPayload, sHumanText) => {
  if (bJson) {
    oIo.stdout(`${JSON.stringify(oJsonPayload, null, 2)}\n`);
  } else {
    oIo.stdout(`${sHumanText}\n`);
  }
};

const formatPagedArticleList = (aArticles, oPageMeta, sHeadingPrefix = '') => {
  if (aArticles.length === 0) {
    return sHeadingPrefix ? `${sHeadingPrefix}\nNo matching blogs found.` : 'No matching blogs found in local archive.';
  }

  const sHeader = `${sHeadingPrefix ? `${sHeadingPrefix} — ` : ''}Showing ${oPageMeta.startItem}-${oPageMeta.endItem} of ${oPageMeta.totalItems} (Page ${oPageMeta.page}/${oPageMeta.totalPages})`;
  const sDivider = '─'.repeat(Math.min(78, Math.max(40, sHeader.length)));

  const aRows = aArticles.map((oArticle, iIdx) => {
    const iRowNum = oPageMeta.offset + iIdx + 1;
    const aTags = parseTagsJson(oArticle.tags_json);
    return `${String(iRowNum).padStart(3, ' ')}. [${formatShortDate(oArticle.published_at)}] #${oArticle.id} ${oArticle.title}\n     Tags: ${aTags.join(', ') || 'none'} | ${oArticle.url}`;
  });

  const aFooter = [];
  if (oPageMeta.totalPages > 1) {
    const aHints = [];
    if (oPageMeta.hasNext) aHints.push(`--page ${oPageMeta.page + 1} (next)`);
    if (oPageMeta.hasPrev) aHints.push(`--page ${oPageMeta.page - 1} (prev)`);
    if (oPageMeta.page < oPageMeta.totalPages) aHints.push('--last');
    aFooter.push('', `Navigation: ${aHints.join(' | ')} | --all`);
  }

  return [sHeader, sDivider, ...aRows, ...aFooter].join('\n');
};

const handlePaginatedArticleList = async (oDb, oOptions, oIo, bJson) => {
  const {
    tag: sTag,
    headingPrefix: sHeadingPrefix,
    flags: oFlags,
    defaultLimit: iDefaultLimit,
    jsonExtra: oJsonExtra,
  } = oOptions;

  const iTotal = countArticlesInDb(oDb, sTag);
  const bAll = Boolean(oFlags.all);
  const bLast = Boolean(oFlags.last);
  const bOldest = Boolean(oFlags.oldest);
  const iParsedLimit = oFlags.limit ? Number.parseInt(String(oFlags.limit), 10) : iDefaultLimit;
  const iPageSize = bAll
    ? Math.max(1, iTotal)
    : Number.isFinite(iParsedLimit) && iParsedLimit > 0
      ? iParsedLimit
      : iDefaultLimit;

  const bExplicitPage = oFlags.page !== undefined || bLast;
  const iRequestedPage = oFlags.page ? Number.parseInt(String(oFlags.page), 10) : 1;
  const oPageMeta = calculatePagination(iTotal, iPageSize, iRequestedPage, bLast);

  const bInteractiveAllowed =
    !bJson &&
    !bAll &&
    !oFlags['no-pager'] &&
    oPageMeta.totalPages > 1 &&
    Boolean(process.stdin.isTTY && process.stdout.isTTY) &&
    (Boolean(oFlags.pager) || !bExplicitPage);

  if (bInteractiveAllowed) {
    await runInteractiveListPager({
      totalItems: iTotal,
      pageSize: iPageSize,
      initialPage: oPageMeta.page,
      stdout: oIo.stdout,
      fetchPage: (iOffset, iLimit) =>
        listArticlesFromDb(oDb, { limit: iLimit, offset: iOffset, tag: sTag, oldest: bOldest }),
      renderPage: (aPageArticles, oMeta) => formatPagedArticleList(aPageArticles, oMeta, sHeadingPrefix),
      onReadArticle: async (oArticle) => {
        const oHydrated = await ensureArticleBodyCached(oDb, oArticle);
        const aTags = parseTagsJson(oHydrated.tags_json);
        const sFormatted = renderMarkdownForTerminal(oHydrated, aTags, { plain: Boolean(oFlags.plain) });
        oIo.stdout(`\n${sFormatted}\n`);
      },
      onOpenArticle: async (oArticle) => {
        await openUrlInBrowser(oArticle.url);
        oIo.stdout(`Opened in browser: ${oArticle.title} (${oArticle.url})\n`);
      },
    });
    return 0;
  }

  const aArticles = listArticlesFromDb(oDb, {
    limit: oPageMeta.pageSize,
    offset: oPageMeta.offset,
    tag: sTag,
    oldest: bOldest,
  });

  emitOutput(
    oIo,
    bJson,
    {
      ...oJsonExtra,
      count: aArticles.length,
      pagination: {
        page: oPageMeta.page,
        pageSize: oPageMeta.pageSize,
        totalItems: oPageMeta.totalItems,
        totalPages: oPageMeta.totalPages,
        hasNext: oPageMeta.hasNext,
        hasPrev: oPageMeta.hasPrev,
      },
      articles: aArticles.map((oArticle) => serializeArticleForJson(oArticle, false)),
    },
    formatPagedArticleList(aArticles, oPageMeta, sHeadingPrefix)
  );
  return 0;
};

const resolveArticleForReading = (oDb, sIdentifier) => {
  const oDirect = findArticleByIdentifier(oDb, sIdentifier);
  if (oDirect) {
    return oDirect;
  }
  const aAll = oDb.prepare('SELECT * FROM articles').all();
  const aBest = rankArticlesBm25(aAll, sIdentifier, { limit: 1 });
  return aBest.length > 0 ? aBest[0].article : null;
};

const renderArticleCommand = async (oDb, sIdentifier, oFlags, oIo, bJson) => {
  if (!sIdentifier) {
    throw new Error('Please provide a blog ID, slug, or topic. Example: wyattblog read 1329073');
  }

  const oFound = resolveArticleForReading(oDb, sIdentifier);
  if (!oFound) {
    throw new Error(`No blog found matching "${sIdentifier}".`);
  }

  const oHydrated = await ensureArticleBodyCached(oDb, oFound);
  const aTags = parseTagsJson(oHydrated.tags_json);

  if (bJson) {
    oIo.stdout(`${JSON.stringify(serializeArticleForJson(oHydrated, true), null, 2)}\n`);
    return 0;
  }

  const sFormatted = oFlags.raw
    ? [
        `# ${oHydrated.title}`,
        `ID: ${oHydrated.id} | Published: ${formatShortDate(oHydrated.published_at)} | Reading time: ${oHydrated.reading_time_minutes} min`,
        `Tags: ${aTags.join(', ') || 'none'}`,
        `URL: ${oHydrated.url}`,
        '',
        '---',
        '',
        oHydrated.body_markdown || oHydrated.description || '(No markdown body available)',
      ].join('\n')
    : renderMarkdownForTerminal(oHydrated, aTags, { plain: Boolean(oFlags.plain) });

  if (oFlags.pager && process.stdout.isTTY) {
    await displayInPager(sFormatted);
  } else {
    oIo.stdout(`${sFormatted}\n`);
  }
  return 0;
};

export const runCliCommand = async (
  aArgv,
  oIo = { stdout: (s) => process.stdout.write(s), stderr: (s) => process.stderr.write(s) }
) => {
  const oParsed = parseCliArguments(aArgv);
  const { command: sCommand, args: aArgs, flags: oFlags } = oParsed;
  const bJson = Boolean(oFlags.json);

  if (oFlags.help || sCommand === 'help' || sCommand === '--help') {
    oIo.stdout(`${formatHelpText()}\n`);
    return 0;
  }

  const { oDb, sDbPath } = openBlogDatabase(typeof oFlags.db === 'string' ? oFlags.db : '');

  try {
    if (sCommand === 'refresh' || sCommand === 'sync') {
      const bFull = Boolean(oFlags.full);
      const iMaxBodies = oFlags['max-bodies'] ? Number.parseInt(String(oFlags['max-bodies']), 10) : Infinity;
      const bSilentFail = Boolean(oFlags['silent-fail']);

      try {
        const oSummary = await refreshBlogIndex(oDb, {
          username: typeof oFlags.username === 'string' ? oFlags.username : 'wyattdave',
          full: bFull,
          maxBodies: iMaxBodies,
          onProgress: bJson
            ? null
            : (iDone, iTotal, sTitle) => {
                oIo.stderr(`Cached body ${iDone}/${iTotal}: ${sTitle}\n`);
              },
        });

        emitOutput(
          oIo,
          bJson,
          { dbPath: sDbPath, ...oSummary },
          [
            `Synced ${oSummary.totalRemote} articles from Dev.to (@wyattdave).`,
            `Local archive: ${oSummary.totalLocal} posts (${oSummary.changedCount} new/updated).`,
            bFull
              ? `Full markdown bodies fetched: ${oSummary.bodiesFetched}.`
              : 'Metadata index updated (use --full to prefetch all markdown bodies).',
            `Database: ${sDbPath}`,
          ].join('\n')
        );
        return 0;
      } catch (oError) {
        const sMessage = oError instanceof Error ? oError.message : String(oError);
        if (bSilentFail) {
          oIo.stderr(`wyattblog postinstall notice: skipped initial sync (${sMessage})\n`);
          return 0;
        }
        throw oError;
      }
    }

    if (sCommand === 'status') {
      const iTotal = getDbArticleCount(oDb);
      const oBodyRow = oDb.prepare('SELECT COUNT(*) AS count FROM articles WHERE body_fetched = 1').get();
      const iBodies = oBodyRow ? Number(oBodyRow.count) : 0;
      const sLastSyncDate = getMetaValue(oDb, 'last_sync_date');
      const sLastSyncTs = getMetaValue(oDb, 'last_sync_timestamp');

      emitOutput(
        oIo,
        bJson,
        {
          dbPath: sDbPath,
          totalArticles: iTotal,
          cachedBodies: iBodies,
          lastSyncDate: sLastSyncDate,
          lastSyncTimestamp: sLastSyncTs,
        },
        [
          `Database: ${sDbPath}`,
          `Indexed articles: ${iTotal} (${iBodies} full markdown bodies cached)`,
          `Last daily sync: ${sLastSyncDate || 'never'} (${sLastSyncTs || 'n/a'})`,
        ].join('\n')
      );
      return 0;
    }

    // Automatic once-per-day refresh for all query/read commands
    const oAutoRefresh = await ensureDailyAutoRefresh(oDb, {
      noRefresh: Boolean(oFlags['no-refresh']),
      username: typeof oFlags.username === 'string' ? oFlags.username : 'wyattdave',
    });

    if (oAutoRefresh.refreshed && !bJson) {
      oIo.stderr(
        `[wyattblog] Daily sync complete (${oAutoRefresh.summary.totalLocal} articles indexed).\n`
      );
    }

    if (sCommand === 'list' || sCommand === 'ls') {
      const sTag = typeof oFlags.tag === 'string' ? oFlags.tag.trim().toLowerCase() : '';
      return await handlePaginatedArticleList(
        oDb,
        {
          tag: sTag,
          headingPrefix: sTag ? `Blogs tagged #${sTag}` : 'All @wyattdave blogs',
          flags: oFlags,
          defaultLimit: 25,
          jsonExtra: { tagFilter: sTag || null },
        },
        oIo,
        bJson
      );
    }

    if (sCommand === 'tags' || sCommand === 'tag') {
      const sRequestedTag = (aArgs[0] || (typeof oFlags.tag === 'string' ? oFlags.tag : '')).trim().toLowerCase();

      if (sRequestedTag) {
        return await handlePaginatedArticleList(
          oDb,
          {
            tag: sRequestedTag,
            headingPrefix: `Blogs tagged #${sRequestedTag}`,
            flags: oFlags,
            defaultLimit: 25,
            jsonExtra: { tag: sRequestedTag },
          },
          oIo,
          bJson
        );
      }

      const aTags = listTagsFromDb(oDb);
      const sLines =
        aTags.length === 0
          ? 'No tags indexed yet. Run "wyattblog refresh" first.'
          : [
              `Tags across @wyattdave archive (${aTags.length} tags):`,
              ...aTags.map((oTag) => `  #${oTag.tag.padEnd(24, ' ')} ${oTag.count}`),
            ].join('\n');

      emitOutput(oIo, bJson, { count: aTags.length, tags: aTags }, sLines);
      return 0;
    }

    if (sCommand === 'query' || sCommand === 'search' || sCommand === 'ask') {
      const sQuestion = aArgs.join(' ').trim();
      if (!sQuestion) {
        throw new Error('Please provide a query string. Example: wyattblog query "power automate exception handling"');
      }

      const iLimit = oFlags.limit ? Number.parseInt(String(oFlags.limit), 10) : 3;
      const sTag = typeof oFlags.tag === 'string' ? oFlags.tag : '';
      const bIncludeFull = Boolean(oFlags.full) || bJson;
      const aAllArticles = oDb.prepare('SELECT * FROM articles').all();
      const aMatches = rankArticlesBm25(aAllArticles, sQuestion, { limit: iLimit, tag: sTag });

      const aHydrated = [];
      for (let iIdx = 0; iIdx < aMatches.length; iIdx += 1) {
        const oMatch = aMatches[iIdx];
        let oArticle = oMatch.article;
        if (bIncludeFull && !oFlags['no-fetch']) {
          try {
            oArticle = await ensureArticleBodyCached(oDb, oArticle);
          } catch {
            // Keep metadata fallback if offline
          }
        }
        aHydrated.push({
          score: oMatch.score,
          matchedTerms: oMatch.matchedTerms,
          totalConcepts: oMatch.totalConcepts,
          matchedConcepts: oMatch.matchedConcepts,
          snippet: oMatch.snippet,
          article: oArticle,
        });
      }

      const sHuman =
        aHydrated.length === 0
          ? `No matching posts found in David Wyatt's archive for: "${sQuestion}"`
          : [
              `Top ${aHydrated.length} matching post(s) for "${sQuestion}":`,
              ...aHydrated.map((oMatch, iIdx) => {
                const aTags = parseTagsJson(oMatch.article.tags_json);
                const sConceptsNote =
                  oMatch.matchedConcepts && oMatch.matchedConcepts.length > 0
                    ? ` | Matched: ${oMatch.matchedConcepts.join(' + ')}`
                    : '';
                const aBlock = [
                  `${iIdx + 1}. ${oMatch.article.title} (score: ${oMatch.score}${sConceptsNote})`,
                  `   ID: ${oMatch.article.id} | Published: ${formatShortDate(oMatch.article.published_at)} | Tags: ${aTags.join(', ')}`,
                  `   URL: ${oMatch.article.url}`,
                  `   Excerpt: ${oMatch.snippet || oMatch.article.description}`,
                ];
                if (oFlags.full && oMatch.article.body_markdown) {
                  aBlock.push('   --- FULL MARKDOWN ---');
                  aBlock.push(oMatch.article.body_markdown);
                }
                return aBlock.join('\n');
              }),
              'Tip: Run "wyattblog read <ID>" (or add --pager) to open any post right in your terminal.',
            ].join('\n\n');

      emitOutput(
        oIo,
        bJson,
        {
          query: sQuestion,
          tagFilter: sTag || null,
          count: aHydrated.length,
          results: aHydrated.map((oMatch) => ({
            score: oMatch.score,
            matchedTerms: oMatch.matchedTerms,
            totalConcepts: oMatch.totalConcepts,
            matchedConcepts: oMatch.matchedConcepts,
            snippet: oMatch.snippet,
            ...serializeArticleForJson(oMatch.article, bIncludeFull),
          })),
        },
        sHuman
      );
      return 0;
    }

    if (sCommand === 'view' || sCommand === 'read' || sCommand === 'show') {
      return await renderArticleCommand(oDb, aArgs.join(' ').trim(), oFlags, oIo, bJson);
    }

    if (sCommand === 'open') {
      const sIdentifier = aArgs.join(' ').trim();
      if (!sIdentifier) {
        throw new Error('Please provide a blog ID, slug, or topic. Example: wyattblog open 1329073');
      }

      if (oFlags.terminal || oFlags.pager) {
        return await renderArticleCommand(oDb, sIdentifier, oFlags, oIo, bJson);
      }

      const oFound = resolveArticleForReading(oDb, sIdentifier);
      if (!oFound) {
        throw new Error(`No blog found matching "${sIdentifier}".`);
      }

      if (!oFlags['dry-run']) {
        await openUrlInBrowser(oFound.url);
      }

      emitOutput(
        oIo,
        bJson,
        {
          opened: !oFlags['dry-run'],
          id: oFound.id,
          title: oFound.title,
          url: oFound.url,
        },
        `${oFlags['dry-run'] ? 'Would open' : 'Opened'}: ${oFound.title}\n${oFound.url}`
      );
      return 0;
    }

    throw new Error(`Unknown command "${sCommand}". Run "wyattblog --help" to see available commands.`);
  } finally {
    oDb.close();
  }
};
