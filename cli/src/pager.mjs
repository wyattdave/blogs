import readline from 'node:readline';

const promptLine = (oRl, sPrompt) =>
  new Promise((fnResolve) => {
    oRl.question(sPrompt, (sAnswer) => {
      fnResolve(sAnswer);
    });
  });

export const calculatePagination = (iTotal, iLimit, iRequestedPage, bLast = false) => {
  const iSafeLimit = Math.max(1, iLimit);
  const iTotalPages = Math.max(1, Math.ceil(iTotal / iSafeLimit));
  const iRawPage = bLast ? iTotalPages : iRequestedPage;
  const iPage = Math.max(1, Math.min(iTotalPages, Number.isFinite(iRawPage) ? iRawPage : 1));
  const iOffset = (iPage - 1) * iSafeLimit;
  const iStartItem = iTotal === 0 ? 0 : iOffset + 1;
  const iEndItem = Math.min(iTotal, iOffset + iSafeLimit);

  return {
    page: iPage,
    pageSize: iSafeLimit,
    totalItems: iTotal,
    totalPages: iTotalPages,
    offset: iOffset,
    startItem: iStartItem,
    endItem: iEndItem,
    hasNext: iPage < iTotalPages,
    hasPrev: iPage > 1,
  };
};

export const runInteractiveListPager = async (oConfig) => {
  const {
    totalItems: iTotal,
    pageSize: iPageSize,
    initialPage: iInitialPage,
    fetchPage: fnFetchPage,
    renderPage: fnRenderPage,
    onReadArticle: fnOnReadArticle,
    onOpenArticle: fnOnOpenArticle,
    stdout: fnStdout,
  } = oConfig;

  const iTotalPages = Math.max(1, Math.ceil(iTotal / Math.max(1, iPageSize)));
  let iCurrentPage = Math.max(1, Math.min(iTotalPages, iInitialPage));

  const oRl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    let bRunning = true;
    while (bRunning) {
      const oPageMeta = calculatePagination(iTotal, iPageSize, iCurrentPage, false);
      const aArticles = fnFetchPage(oPageMeta.offset, oPageMeta.pageSize);
      const sRendered = fnRenderPage(aArticles, oPageMeta);

      fnStdout(`\n${sRendered}\n`);

      const aNavHints = [];
      if (oPageMeta.hasNext) aNavHints.push('[n]ext');
      if (oPageMeta.hasPrev) aNavHints.push('[p]rev');
      aNavHints.push('[f]irst', '[l]ast', '[1-' + oPageMeta.totalPages + '] page', '[r <#>] read', '[o <#>] open', '[q]uit');

      const sRaw = await promptLine(oRl, `Pager (${aNavHints.join(' | ')}): `);
      const sInput = String(sRaw || '').trim().toLowerCase();

      if (sInput === 'q' || sInput === 'quit' || sInput === 'exit') {
        bRunning = false;
      } else if (sInput === '' || sInput === 'n' || sInput === 'next') {
        if (oPageMeta.hasNext) {
          iCurrentPage += 1;
        } else {
          fnStdout('Already on the last page.\n');
        }
      } else if (sInput === 'p' || sInput === 'prev' || sInput === 'previous' || sInput === 'b') {
        if (oPageMeta.hasPrev) {
          iCurrentPage -= 1;
        } else {
          fnStdout('Already on the first page.\n');
        }
      } else if (sInput === 'f' || sInput === 'first') {
        iCurrentPage = 1;
      } else if (sInput === 'l' || sInput === 'last') {
        iCurrentPage = iTotalPages;
      } else if (/^\d+$/.test(sInput)) {
        const iTarget = Number.parseInt(sInput, 10);
        if (iTarget >= 1 && iTarget <= iTotalPages) {
          iCurrentPage = iTarget;
        } else {
          fnStdout(`Please enter a page number between 1 and ${iTotalPages}.\n`);
        }
      } else if (/^(?:r|read|v|view)\s+(\d+)$/.test(sInput)) {
        const iTargetNum = Number.parseInt(sInput.split(/\s+/)[1], 10);
        const oPicked =
          aArticles.find((_, iIdx) => oPageMeta.offset + iIdx + 1 === iTargetNum) ||
          aArticles.find((oArt) => oArt.id === iTargetNum);
        if (!oPicked) {
          fnStdout(`No blog on this page matched "${iTargetNum}". Use the row number or post ID.\n`);
        } else if (fnOnReadArticle) {
          await fnOnReadArticle(oPicked);
        }
      } else if (/^(?:o|open)\s+(\d+)$/.test(sInput)) {
        const iTargetNum = Number.parseInt(sInput.split(/\s+/)[1], 10);
        const oPicked =
          aArticles.find((_, iIdx) => oPageMeta.offset + iIdx + 1 === iTargetNum) ||
          aArticles.find((oArt) => oArt.id === iTargetNum);
        if (!oPicked) {
          fnStdout(`No blog on this page matched "${iTargetNum}". Use the row number or post ID.\n`);
        } else if (fnOnOpenArticle) {
          await fnOnOpenArticle(oPicked);
        }
      } else {
        fnStdout('Unknown key. Try n (next), p (prev), f (first), l (last), a page number, r <num>, o <num>, or q (quit).\n');
      }
    }
  } finally {
    oRl.close();
  }
};
