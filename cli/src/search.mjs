import { parseTagsJson } from './db.mjs';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does', 'for',
  'from', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'me', 'my', 'of', 'on',
  'or', 'should', 'that', 'the', 'their', 'there', 'these', 'this', 'to', 'use',
  'using', 'was', 'we', 'what', 'when', 'where', 'which', 'who', 'why', 'with',
  'would', 'you', 'your', 'about', 'tell', 'explain', 'help', 'please', 'want',
  'blog', 'blogs', 'post', 'posts', 'article', 'articles', 'find', 'show',
]);

// Multi-word Power Platform domain concepts treated as cohesive search facets
const COMPOUND_CONCEPTS = [
  { phrase: 'power automate', canonical: 'powerautomate', aliases: ['flow', 'flows'] },
  { phrase: 'power apps', canonical: 'powerapps', aliases: ['canvas', 'modeldriven'] },
  { phrase: 'power platform', canonical: 'powerplatform', aliases: [] },
  { phrase: 'power pages', canonical: 'powerpages', aliases: ['portals'] },
  { phrase: 'power fx', canonical: 'powerfx', aliases: ['fx'] },
  { phrase: 'power bi', canonical: 'powerbi', aliases: [] },
  { phrase: 'copilot studio', canonical: 'copilotstudio', aliases: ['copilot', 'agent', 'agents'] },
  { phrase: 'child agent', canonical: 'childagent', aliases: ['child', 'agents'] },
  { phrase: 'child agents', canonical: 'childagent', aliases: ['child', 'agents'] },
  { phrase: 'child flow', canonical: 'childflow', aliases: ['child', 'flows'] },
  { phrase: 'child flows', canonical: 'childflow', aliases: ['child', 'flows'] },
  { phrase: 'parse json', canonical: 'parsejson', aliases: ['json', 'schema'] },
  { phrase: 'office scripts', canonical: 'officescripts', aliases: ['excel', 'typescript'] },
  { phrase: 'office script', canonical: 'officescripts', aliases: ['excel', 'typescript'] },
  { phrase: 'exception handling', canonical: 'exceptionhandling', aliases: ['exception', 'exceptions', 'error', 'errors', 'failure'], skipPartSynonyms: ['handling', 'handle'] },
  { phrase: 'error handling', canonical: 'exceptionhandling', aliases: ['error', 'errors', 'exception', 'exceptions', 'failure'], skipPartSynonyms: ['handling', 'handle'] },
  { phrase: 'low code', canonical: 'lowcode', aliases: ['nocode'] },
  { phrase: 'no code', canonical: 'nocode', aliases: ['lowcode'] },
  { phrase: 'code apps', canonical: 'codeapps', aliases: ['powerapps'] },
  { phrase: 'ai builder', canonical: 'aibuilder', aliases: ['ai'] },
  { phrase: 'sharepoint list', canonical: 'sharepoint', aliases: ['list', 'lists'] },
  { phrase: 'fetch xml', canonical: 'fetchxml', aliases: ['dataverse', 'xml'] },
];

// Single-word synonym groups (stems / related concepts)
const SYNONYM_GROUPS = [
  ['exception', 'exceptions', 'error', 'errors', 'failure', 'fault'],
  ['handle', 'handling', 'handled', 'manage', 'managing', 'catch', 'catching', 'recover', 'recovery'],
  ['powerautomate', 'flow', 'flows', 'workflow', 'workflows', 'automation', 'rpa'],
  ['powerapps', 'canvas', 'app', 'apps'],
  ['copilotstudio', 'copilot', 'bot', 'bots', 'agent', 'agents'],
  ['dataverse', 'cds', 'dynamics', 'entity', 'table', 'tables'],
  ['json', 'schema', 'payload', 'parse'],
  ['null', 'empty', 'blank', 'coalesce'],
  ['security', 'dlp', 'role', 'roles', 'permission', 'permissions', 'governance'],
  ['performance', 'speed', 'fast', 'faster', 'optimize', 'optimise', 'boost', 'batch', 'concurrency'],
  ['expression', 'expressions', 'formula', 'formulas', 'function', 'functions'],
  ['loop', 'loops', 'apply', 'each', 'foreach', 'batch'],
  ['deploy', 'deployment', 'alm', 'pipeline', 'pipelines', 'solution', 'solutions'],
  ['regex', 'regular', 'pattern'],
  ['xml', 'xpath'],
  ['api', 'http', 'rest', 'webhook', 'connector', 'connectors'],
  ['trigger', 'triggers', 'schedule', 'scheduled', 'recurrence'],
  ['approval', 'approvals'],
  ['email', 'outlook', 'mail'],
  ['excel', 'spreadsheet', 'officescripts'],
  ['sharepoint', 'sp'],
  ['teams', 'adaptive', 'card', 'cards'],
  ['ai', 'llm', 'gpt', 'prompt', 'prompts', 'generative', 'tokens', 'credits'],
];

const SYNONYM_MAP = new Map();
SYNONYM_GROUPS.forEach((aGroup) => {
  aGroup.forEach((sWord) => {
    const oExisting = SYNONYM_MAP.get(sWord) || new Set();
    aGroup.forEach((sPeer) => {
      if (sPeer !== sWord) {
        oExisting.add(sPeer);
      }
    });
    SYNONYM_MAP.set(sWord, oExisting);
  });
});

export const stemToken = (sWord) => {
  const sLower = String(sWord || '').toLowerCase().trim();
  if (sLower.length <= 3) return sLower;

  if (sLower.endsWith('ies') && sLower.length > 4) {
    return `${sLower.slice(0, -3)}y`;
  }
  if (sLower.endsWith('ing') && sLower.length > 5) {
    const sBase = sLower.slice(0, -3);
    if (sBase.endsWith('dl') || sBase.endsWith('bl') || sBase.endsWith('tl') || sBase.endsWith('pl')) {
      return `${sBase}e`;
    }
    return sBase;
  }
  if (sLower.endsWith('ed') && sLower.length > 4) {
    const sBase = sLower.slice(0, -2);
    if (sBase.endsWith('dl') || sBase.endsWith('bl') || sBase.endsWith('tl') || sBase.endsWith('pl')) {
      return `${sBase}e`;
    }
    return sBase;
  }
  if (sLower.endsWith('es') && sLower.length > 4 && !sLower.endsWith('ses')) {
    return sLower.slice(0, -2);
  }
  if (sLower.endsWith('s') && sLower.length > 3 && !sLower.endsWith('ss')) {
    return sLower.slice(0, -1);
  }
  return sLower;
};

// Damerau-Levenshtein distance (capped at maxDistance=2 for fast typo tolerance)
export const editDistanceWithin = (sLeft, sRight, iMax = 2) => {
  if (sLeft === sRight) return 0;
  const iLenA = sLeft.length;
  const iLenB = sRight.length;
  if (Math.abs(iLenA - iLenB) > iMax) return iMax + 1;
  if (iLenA < 4 || iLenB < 4) return iMax + 1;

  const aMatrix = Array.from({ length: iLenA + 1 }, () => new Array(iLenB + 1).fill(0));
  for (let iRow = 0; iRow <= iLenA; iRow += 1) aMatrix[iRow][0] = iRow;
  for (let iCol = 0; iCol <= iLenB; iCol += 1) aMatrix[0][iCol] = iCol;

  for (let iRow = 1; iRow <= iLenA; iRow += 1) {
    let iRowMin = iMax + 1;
    for (let iCol = 1; iCol <= iLenB; iCol += 1) {
      const iCost = sLeft[iRow - 1] === sRight[iCol - 1] ? 0 : 1;
      let iVal = Math.min(
        aMatrix[iRow - 1][iCol] + 1,
        aMatrix[iRow][iCol - 1] + 1,
        aMatrix[iRow - 1][iCol - 1] + iCost
      );
      if (
        iRow > 1 &&
        iCol > 1 &&
        sLeft[iRow - 1] === sRight[iCol - 2] &&
        sLeft[iRow - 2] === sRight[iCol - 1]
      ) {
        iVal = Math.min(iVal, aMatrix[iRow - 2][iCol - 2] + 1);
      }
      aMatrix[iRow][iCol] = iVal;
      if (iVal < iRowMin) iRowMin = iVal;
    }
    if (iRowMin > iMax) return iMax + 1;
  }

  return aMatrix[iLenA][iLenB];
};

export const tokenizeQuery = (sQuery) => {
  const aTokens = String(sQuery || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]+/g, ' ')
    .split(/\s+/)
    .map((sToken) => sToken.trim())
    .filter((sToken) => sToken.length >= 2 && !STOP_WORDS.has(sToken));

  const aUnique = Array.from(new Set(aTokens));
  if (aUnique.length > 0) {
    return aUnique;
  }

  return String(sQuery || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter((sToken) => sToken.length >= 2);
};

/**
 * Parses a natural query into weighted semantic concepts (facets).
 * Example: "power automate exception handling" becomes:
 *  - Concept 1: "power automate" (canonical: powerautomate, exact phrase, aliases)
 *  - Concept 2: "exception handling" (canonical: exceptionhandling, synonyms: error/errors/catch/try/scope)
 */
export const buildQueryConcepts = (sQuery) => {
  const sNormalized = String(sQuery || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!sNormalized) return [];

  const aConcepts = [];
  let sRemaining = ` ${sNormalized} `;

  COMPOUND_CONCEPTS.forEach((oDef) => {
    const sNeedle = ` ${oDef.phrase} `;
    if (sRemaining.includes(sNeedle)) {
      const aParts = oDef.phrase.split(' ');
      const oPrimary = new Set([oDef.canonical, ...aParts]);
      const oExpanded = new Set(oDef.aliases || []);

      const aSkipSyns = new Set(oDef.skipPartSynonyms || []);
      aParts.forEach((sPart) => {
        const sStem = stemToken(sPart);
        if (sStem.length >= 3) oPrimary.add(sStem);
        if (!aSkipSyns.has(sPart) && !aSkipSyns.has(sStem)) {
          const oSyns = SYNONYM_MAP.get(sPart) || SYNONYM_MAP.get(sStem);
          if (oSyns) {
            oSyns.forEach((sSyn) => oExpanded.add(sSyn));
          }
        }
      });

      const oCanonicalSyns = SYNONYM_MAP.get(oDef.canonical);
      if (oCanonicalSyns) {
        oCanonicalSyns.forEach((sSyn) => oExpanded.add(sSyn));
      }

      oPrimary.forEach((sTerm) => oExpanded.delete(sTerm));

      aConcepts.push({
        label: oDef.phrase,
        phrase: oDef.phrase,
        canonical: oDef.canonical,
        primaryTerms: Array.from(oPrimary),
        synonymTerms: Array.from(oExpanded),
        isCompound: true,
      });

      sRemaining = sRemaining.split(sNeedle).join(' ');
    }
  });

  const aLeftoverTokens = tokenizeQuery(sRemaining);
  aLeftoverTokens.forEach((sToken) => {
    const sStem = stemToken(sToken);
    const oPrimary = new Set([sToken]);
    if (sStem && sStem !== sToken && sStem.length >= 3) {
      oPrimary.add(sStem);
    }

    const oExpanded = new Set();
    const oDirectSyns = SYNONYM_MAP.get(sToken);
    const oStemSyns = SYNONYM_MAP.get(sStem);
    if (oDirectSyns) oDirectSyns.forEach((sSyn) => oExpanded.add(sSyn));
    if (oStemSyns) oStemSyns.forEach((sSyn) => oExpanded.add(sSyn));
    // Fuzzy synonym lookup for misspelled domain words (e.g. 'exeception' -> 'exception' -> error/catch/try)
    if (oExpanded.size === 0 && sToken.length >= 5) {
      for (const [sKey, oPeers] of SYNONYM_MAP.entries()) {
        if (sKey.length >= 5 && editDistanceWithin(sToken, sKey, 2) <= 2) {
          oPrimary.add(sKey);
          oPeers.forEach((sSyn) => oExpanded.add(sSyn));
          break;
        }
      }
    }
    oPrimary.forEach((sTerm) => oExpanded.delete(sTerm));

    aConcepts.push({
      label: sToken,
      phrase: '',
      canonical: sToken,
      primaryTerms: Array.from(oPrimary),
      synonymTerms: Array.from(oExpanded),
      isCompound: false,
    });
  });

  return aConcepts;
};

const tokenizeDocument = (sText) =>
  String(sText || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

const matchTermInTokens = (aDocTokens, aDocStems, sQueryTerm, bAllowFuzzy = true) => {
  const sQueryStem = stemToken(sQueryTerm);
  let iHits = 0;

  for (let iIdx = 0; iIdx < aDocTokens.length; iIdx += 1) {
    const sDocToken = aDocTokens[iIdx];
    const sDocStem = aDocStems[iIdx];

    if (sDocToken === sQueryTerm) {
      iHits += 1.0;
    } else if (sDocStem === sQueryStem && sQueryStem.length >= 3) {
      iHits += 0.9;
    } else if (sQueryTerm.length >= 4 && sDocToken.startsWith(sQueryTerm)) {
      iHits += 0.7;
    } else if (bAllowFuzzy && sQueryTerm.length >= 5 && sDocToken.length >= 5) {
      const iMaxDist = sQueryTerm.length >= 7 ? 2 : 1;
      const iDist = editDistanceWithin(sQueryTerm, sDocToken, iMaxDist);
      if (iDist <= iMaxDist) {
        iHits += iDist === 1 ? 0.65 : 0.45;
      }
    }
  }

  return iHits;
};

const scoreConceptInField = (oField, oConcept) => {
  let iScore = 0;
  let bDirectMatch = false;
  let bSynonymMatch = false;

  if (oConcept.phrase && oField.rawLower.includes(oConcept.phrase)) {
    iScore += 2.2;
    bDirectMatch = true;
  }
  if (oConcept.canonical && oField.tokens.includes(oConcept.canonical)) {
    iScore += 1.8;
    bDirectMatch = true;
  }

  // For compound concepts, require either phrase/canonical or meaningful primary term hits
  if (oConcept.isCompound) {
    const aParts = oConcept.phrase.split(' ');
    const iPartsPresent = aParts.filter(
      (sPart) => matchTermInTokens(oField.tokens, oField.stems, sPart, true) > 0
    ).length;

    if (iPartsPresent === aParts.length && !bDirectMatch) {
      iScore += 1.4;
      bDirectMatch = true;
    } else if (iPartsPresent > 0 && !bDirectMatch) {
      // Partial hit on a compound concept (e.g. "handling" alone from "exception handling")
      // Check if it's a strong primary word vs generic word like "handling" or "power"
      const aWeakWords = new Set(['power', 'handling', 'handle', 'code', 'list', 'child', 'studio', 'office', 'apps']);
      const bStrongPartHit = aParts.some(
        (sPart) => !aWeakWords.has(sPart) && matchTermInTokens(oField.tokens, oField.stems, sPart, true) > 0
      );
      if (bStrongPartHit) {
        iScore += 0.95;
        bDirectMatch = true;
      }
    }
  } else {
    oConcept.primaryTerms.forEach((sTerm) => {
      const iHits = matchTermInTokens(oField.tokens, oField.stems, sTerm, true);
      if (iHits > 0) {
        iScore += Math.min(iHits, 3.0);
        bDirectMatch = true;
      }
    });
  }

  // Synonym matches (weighted lower than direct matches, no fuzzy to avoid drift)
  if (!bDirectMatch && oConcept.synonymTerms.length > 0) {
    let iSynHits = 0;
    oConcept.synonymTerms.forEach((sSyn) => {
      const iHits = matchTermInTokens(oField.tokens, oField.stems, sSyn, false);
      if (iHits > 0) {
        iSynHits += Math.min(iHits, 2.0);
      }
    });
    if (iSynHits > 0) {
      iScore += Math.min(iSynHits, 2.0) * 0.72;
      bSynonymMatch = true;
    }
  }

  return { score: iScore, direct: bDirectMatch, synonym: bSynonymMatch };
};

const prepareField = (sText) => {
  const sRawLower = String(sText || '').toLowerCase();
  const aTokens = tokenizeDocument(sRawLower);
  const aStems = aTokens.map(stemToken);
  return { rawLower: sRawLower, tokens: aTokens, stems: aStems };
};

const buildSnippet = (oArticle, aConcepts) => {
  const sSource = (oArticle.body_markdown || oArticle.description || '').replace(/\r\n/g, '\n');
  if (!sSource) return '';

  const sLower = sSource.toLowerCase();
  const aSearchNeedles = [];
  aConcepts.forEach((oConcept) => {
    if (oConcept.phrase) aSearchNeedles.push(oConcept.phrase);
    aSearchNeedles.push(...oConcept.primaryTerms, ...oConcept.synonymTerms);
  });

  let iMatchPos = -1;
  aSearchNeedles.forEach((sNeedle) => {
    if (iMatchPos === -1 && sNeedle.length >= 3) {
      const iPos = sLower.indexOf(sNeedle);
      if (iPos >= 0) {
        iMatchPos = iPos;
      }
    }
  });

  if (iMatchPos === -1) {
    return sSource.slice(0, 260).replace(/\s+/g, ' ').trim();
  }

  const iStart = Math.max(0, iMatchPos - 90);
  const iEnd = Math.min(sSource.length, iMatchPos + 210);
  const sPrefix = iStart > 0 ? '...' : '';
  const sSuffix = iEnd < sSource.length ? '...' : '';
  return `${sPrefix}${sSource.slice(iStart, iEnd).replace(/\s+/g, ' ').trim()}${sSuffix}`;
};

export const rankArticlesBm25 = (aArticles, sQuery, oOptions = {}) => {
  const iLimit = Number.isFinite(oOptions.limit) ? Math.max(1, oOptions.limit) : 5;
  const sTagFilter = typeof oOptions.tag === 'string' ? oOptions.tag.trim().toLowerCase() : '';
  const aConcepts = buildQueryConcepts(sQuery);

  if (aConcepts.length === 0 || aArticles.length === 0) {
    return [];
  }

  const aFiltered = sTagFilter
    ? aArticles.filter((oArticle) => parseTagsJson(oArticle.tags_json).includes(sTagFilter))
    : aArticles;

  if (aFiltered.length === 0) {
    return [];
  }

  const aDocs = aFiltered.map((oArticle) => {
    const oTitle = prepareField(oArticle.title);
    const oTags = prepareField(oArticle.tags_text);
    const oDesc = prepareField(oArticle.description);
    const oBody = prepareField(oArticle.body_markdown);
    return {
      article: oArticle,
      title: oTitle,
      tags: oTags,
      desc: oDesc,
      body: oBody,
      metaLength: Math.max(1, oTitle.tokens.length + oTags.tokens.length + oDesc.tokens.length),
    };
  });

  const iDocCount = aDocs.length;
  const iAvgDocLength =
    aDocs.reduce((iSum, oDoc) => iSum + oDoc.metaLength, 0) / Math.max(1, iDocCount);

  // Precompute per-concept field scores & document frequency (IDF)
  const aDocConceptScores = aDocs.map(() => new Array(aConcepts.length));
  const aConceptDf = new Array(aConcepts.length).fill(0);

  aDocs.forEach((oDoc, iDocIdx) => {
    aConcepts.forEach((oConcept, iConceptIdx) => {
      const oTitleHit = scoreConceptInField(oDoc.title, oConcept);
      const oTagHit = scoreConceptInField(oDoc.tags, oConcept);
      const oDescHit = scoreConceptInField(oDoc.desc, oConcept);
      const oBodyHit = scoreConceptInField(oDoc.body, oConcept);

      // Normalize body contribution gently so cached full bodies enrich relevance without penalizing or drowning title/tag matches
      const iBodyScaled = oBodyHit.score > 0 ? Math.min(2.5, Math.log1p(oBodyHit.score)) : 0;
      const iWeightedTf =
        oTitleHit.score * 7.5 +
        oTagHit.score * 5.0 +
        oDescHit.score * 3.0 +
        iBodyScaled * 1.4;

      const bDirect = oTitleHit.direct || oTagHit.direct || oDescHit.direct || oBodyHit.direct;
      const bSynonym = oTitleHit.synonym || oTagHit.synonym || oDescHit.synonym || oBodyHit.synonym;
      const bMatched = bDirect || bSynonym;

      if (bMatched) {
        aConceptDf[iConceptIdx] += 1;
      }

      aDocConceptScores[iDocIdx][iConceptIdx] = {
        weightedTf: iWeightedTf,
        matched: bMatched,
        direct: bDirect,
        synonym: bSynonym,
        label: oConcept.label,
      };
    });
  });

  const iK1 = 1.4;
  const iB = 0.65;

  const aScored = aDocs
    .map((oDoc, iDocIdx) => {
      let iScore = 0;
      let iMatchedConcepts = 0;
      let iDirectConcepts = 0;
      const aMatchedLabels = [];

      aConcepts.forEach((_, iConceptIdx) => {
        const oHit = aDocConceptScores[iDocIdx][iConceptIdx];
        if (!oHit.matched || oHit.weightedTf <= 0) {
          return;
        }
        iMatchedConcepts += 1;
        if (oHit.direct) iDirectConcepts += 1;
        aMatchedLabels.push(oHit.label);

        const iDf = aConceptDf[iConceptIdx];
        const iIdf = Math.log(1 + (iDocCount - iDf + 0.5) / (iDf + 0.5));
        const iNorm =
          (oHit.weightedTf * (iK1 + 1)) /
          (oHit.weightedTf + iK1 * (1 - iB + iB * (oDoc.metaLength / iAvgDocLength)));
        iScore += iIdf * iNorm;
      });

      if (iMatchedConcepts === 0) {
        return null;
      }

      // Strongly reward articles that match ALL requested concepts (AND-first semantics)
      const iCoverage = iMatchedConcepts / aConcepts.length;
      if (aConcepts.length >= 2) {
        if (iMatchedConcepts === aConcepts.length) {
          iScore *= 2.4;
        } else {
          iScore *= 0.35 + iCoverage * 0.45;
        }
      }

      // Prefer direct concept matches over synonym-only matches
      if (iDirectConcepts > 0) {
        iScore *= 1 + (iDirectConcepts / aConcepts.length) * 0.45;
      }

      return {
        article: oDoc.article,
        score: Number(iScore.toFixed(3)),
        matchedTerms: iMatchedConcepts,
        totalConcepts: aConcepts.length,
        matchedConcepts: aMatchedLabels,
        snippet: buildSnippet(oDoc.article, aConcepts),
      };
    })
    .filter(Boolean)
    .sort((oLeft, oRight) => {
      if (oRight.score !== oLeft.score) {
        return oRight.score - oLeft.score;
      }
      return String(oRight.article.published_at || '').localeCompare(
        String(oLeft.article.published_at || '')
      );
    });

  // If multi-concept query has full-coverage matches, prefer them cleanly over noisy partial-only posts
  const aFullMatches =
    aConcepts.length >= 2
      ? aScored.filter((oItem) => oItem.matchedTerms === aConcepts.length)
      : [];

  if (aFullMatches.length >= iLimit) {
    return aFullMatches.slice(0, iLimit);
  }

  return aScored.slice(0, iLimit);
};
