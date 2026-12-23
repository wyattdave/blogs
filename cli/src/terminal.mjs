import { spawn } from 'node:child_process';

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  underline: '\x1b[4m',
  crimson: '\x1b[38;2;229;0;109m',
  sand: '\x1b[38;2;211;204;189m',
  ivory: '\x1b[38;2;250;249;241m',
  muted: '\x1b[90m',
  codeBg: '\x1b[48;2;35;34;33m',
  cyan: '\x1b[36m',
};

const supportsColor = (bForcePlain = false) => {
  if (bForcePlain || process.env.NO_COLOR) {
    return false;
  }
  return Boolean(process.stdout.isTTY);
};

const wrapPlainLine = (sLine, iWidth) => {
  if (sLine.length <= iWidth) {
    return [sLine];
  }
  const aWords = sLine.split(/\s+/);
  const aWrapped = [];
  let sCurrent = '';

  aWords.forEach((sWord) => {
    if (!sCurrent) {
      sCurrent = sWord;
    } else if (sCurrent.length + 1 + sWord.length <= iWidth) {
      sCurrent += ` ${sWord}`;
    } else {
      aWrapped.push(sCurrent);
      sCurrent = sWord;
    }
  });

  if (sCurrent) {
    aWrapped.push(sCurrent);
  }
  return aWrapped;
};

const formatInlineMarkdown = (sLine, bColor) => {
  let sText = sLine;

  // Replace Dev.to liquid tags like {% cta url %} text {% endcta %}
  sText = sText.replace(
    /\{%\s*cta\s+([^\s%]+)\s*%\}([\s\S]*?)\{%\s*endcta\s*%\}/gi,
    (_, sUrl, sLabel) => `${sLabel.trim()} (${sUrl})`
  );
  sText = sText.replace(/\{%[^%]+%\}/g, '');

  // Images -> [Image: alt]
  sText = sText.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, sAlt) =>
    bColor
      ? `${ANSI.muted}[Image: ${sAlt || 'diagram'}]${ANSI.reset}`
      : `[Image: ${sAlt || 'diagram'}]`
  );

  // Links -> Label (url)
  sText = sText.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, sLabel, sUrl) =>
    bColor
      ? `${ANSI.underline}${ANSI.crimson}${sLabel}${ANSI.reset} ${ANSI.muted}(${sUrl})${ANSI.reset}`
      : `${sLabel} (${sUrl})`
  );

  // Inline code
  sText = sText.replace(/`([^`]+)`/g, (_, sCode) =>
    bColor ? `${ANSI.sand}${sCode}${ANSI.reset}` : `\`${sCode}\``
  );

  // Bold
  sText = sText.replace(/\*\*([^*]+)\*\*/g, (_, sBold) =>
    bColor ? `${ANSI.bold}${sBold}${ANSI.reset}` : sBold
  );

  // Italic
  sText = sText.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, (_, sPre, sItal) =>
    bColor ? `${sPre}${ANSI.italic}${sItal}${ANSI.reset}` : `${sPre}${sItal}`
  );
  sText = sText.replace(/(^|\s)_([^_]+)_(?=\s|$|[.,!?;:])/g, (_, sPre, sItal) =>
    bColor ? `${sPre}${ANSI.italic}${sItal}${ANSI.reset}` : `${sPre}${sItal}`
  );

  return sText;
};

export const renderMarkdownForTerminal = (oArticle, aTags, oOptions = {}) => {
  const bColor = supportsColor(Boolean(oOptions.plain));
  const iColumns = Math.max(60, Math.min(104, Number(process.stdout.columns || 92)));
  const sRule = '─'.repeat(Math.min(iColumns, 78));
  const sDate = oArticle.published_at ? String(oArticle.published_at).slice(0, 10) : '----------';

  const aOut = [];

  if (bColor) {
    aOut.push(`${ANSI.crimson}${ANSI.bold}${sRule}${ANSI.reset}`);
    aOut.push(`${ANSI.bold}${ANSI.ivory}${oArticle.title}${ANSI.reset}`);
    aOut.push(
      `${ANSI.sand}ID #${oArticle.id}  |  Published ${sDate}  |  ${oArticle.reading_time_minutes || 0} min read${ANSI.reset}`
    );
    aOut.push(`${ANSI.muted}Tags: ${aTags.map((sTag) => `#${sTag}`).join(' ') || 'none'}${ANSI.reset}`);
    aOut.push(`${ANSI.underline}${ANSI.crimson}${oArticle.url}${ANSI.reset}`);
    aOut.push(`${ANSI.crimson}${sRule}${ANSI.reset}`);
  } else {
    aOut.push(sRule);
    aOut.push(oArticle.title);
    aOut.push(`ID #${oArticle.id} | Published ${sDate} | ${oArticle.reading_time_minutes || 0} min read`);
    aOut.push(`Tags: ${aTags.map((sTag) => `#${sTag}`).join(' ') || 'none'}`);
    aOut.push(`URL: ${oArticle.url}`);
    aOut.push(sRule);
  }

  aOut.push('');

  const sBody = String(oArticle.body_markdown || oArticle.description || '').replace(/\r\n/g, '\n');
  const aLines = sBody.split('\n');
  let bInCodeFence = false;

  aLines.forEach((sRawLine) => {
    const sTrimmed = sRawLine.trim();

    if (sTrimmed.startsWith('```')) {
      bInCodeFence = !bInCodeFence;
      const sLang = sTrimmed.slice(3).trim();
      if (bInCodeFence) {
        aOut.push(
          bColor
            ? `${ANSI.muted}┌─ code${sLang ? ` (${sLang})` : ''} ${'─'.repeat(Math.max(8, 42 - sLang.length))}${ANSI.reset}`
            : `--- code${sLang ? ` (${sLang})` : ''} ---`
        );
      } else {
        aOut.push(bColor ? `${ANSI.muted}└${'─'.repeat(50)}${ANSI.reset}` : '--- end code ---');
      }
      return;
    }

    if (bInCodeFence) {
      aOut.push(bColor ? `${ANSI.muted}│ ${ANSI.reset}${ANSI.sand}${sRawLine}${ANSI.reset}` : `  ${sRawLine}`);
      return;
    }

    if (/^---+$/.test(sTrimmed) || /^\*\*\*+$/.test(sTrimmed)) {
      aOut.push(bColor ? `${ANSI.muted}${'─'.repeat(48)}${ANSI.reset}` : '------------------------------------------------');
      return;
    }

    if (sTrimmed === '&nbsp;') {
      aOut.push('');
      return;
    }

    const oHeading = sTrimmed.match(/^(#{1,4})\s+(.+)$/);
    if (oHeading) {
      const iLevel = oHeading[1].length;
      const sTitle = formatInlineMarkdown(oHeading[2], bColor);
      if (bColor) {
        const sPrefix = iLevel <= 2 ? `${ANSI.crimson}${ANSI.bold}` : `${ANSI.sand}${ANSI.bold}`;
        aOut.push('');
        aOut.push(`${sPrefix}${sTitle}${ANSI.reset}`);
      } else {
        aOut.push('');
        aOut.push(iLevel <= 2 ? sTitle.toUpperCase() : sTitle);
      }
      return;
    }

    if (sTrimmed.startsWith('> ')) {
      const sQuote = formatInlineMarkdown(sTrimmed.slice(2), bColor);
      aOut.push(bColor ? `${ANSI.crimson}▎${ANSI.reset} ${ANSI.italic}${sQuote}${ANSI.reset}` : `> ${sQuote}`);
      return;
    }

    const oBullet = sRawLine.match(/^(\s*)[-*]\s+(.+)$/);
    if (oBullet) {
      const sIndent = oBullet[1] || '';
      const sContent = formatInlineMarkdown(oBullet[2], bColor);
      const sDot = bColor ? `${ANSI.crimson}•${ANSI.reset}` : '*';
      aOut.push(`${sIndent}  ${sDot} ${sContent}`);
      return;
    }

    const oNumbered = sRawLine.match(/^(\s*)(\d+)\.\s+(.+)$/);
    if (oNumbered) {
      const sIndent = oNumbered[1] || '';
      const sNum = oNumbered[2];
      const sContent = formatInlineMarkdown(oNumbered[3], bColor);
      aOut.push(
        bColor ? `${sIndent}  ${ANSI.crimson}${sNum}.${ANSI.reset} ${sContent}` : `${sIndent}  ${sNum}. ${sContent}`
      );
      return;
    }

    if (!sTrimmed) {
      aOut.push('');
      return;
    }

    // Wrap plain text before adding ANSI codes if it's a long paragraph without links/markdown
    const bHasMarkdownSyntax = /[\[*`_{!]/.test(sTrimmed);
    if (!bHasMarkdownSyntax && sTrimmed.length > iColumns) {
      wrapPlainLine(sTrimmed, iColumns).forEach((sChunk) => aOut.push(sChunk));
    } else {
      aOut.push(formatInlineMarkdown(sTrimmed, bColor));
    }
  });

  aOut.push('');
  return aOut.join('\n');
};

export const displayInPager = (sText) =>
  new Promise((fnResolve) => {
    const sPagerEnv = process.env.PAGER;
    let sCmd = sPagerEnv || 'less';
    let aArgs = sPagerEnv ? [] : ['-R', '-F', '-X'];

    if (!sPagerEnv && process.platform === 'win32') {
      // Git Bash has `less`; fallback to stdout if not available
      sCmd = 'less';
      aArgs = ['-R', '-F', '-X'];
    }

    const oChild = spawn(sCmd, aArgs, {
      stdio: ['pipe', 'inherit', 'inherit'],
    });

    oChild.on('error', () => {
      process.stdout.write(`${sText}\n`);
      fnResolve(false);
    });

    oChild.on('close', () => {
      fnResolve(true);
    });

    oChild.stdin.write(`${sText}\n`);
    oChild.stdin.end();
  });
