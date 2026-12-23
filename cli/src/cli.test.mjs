import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseCliArguments, runCliCommand } from './commands.mjs';
import {
  findArticleByIdentifier,
  getLocalDateStamp,
  listArticlesFromDb,
  listTagsFromDb,
  openBlogDatabase,
  setMetaValue,
  updateArticleBody,
  upsertArticleMetadata,
} from './db.mjs';
import { buildQueryConcepts, editDistanceWithin, rankArticlesBm25, stemToken, tokenizeQuery } from './search.mjs';

const createTempDbPath = () => {
  const sDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyattblog-test-'));
  return path.join(sDir, 'test.sqlite');
};

const seedSampleArticles = (oDb) => {
  const aFixtures = [
    {
      id: 1001,
      title: 'Copilot Studio - When to use Child Agents',
      slug: 'copilot-studio-when-to-use-child-agents',
      url: 'https://dev.to/wyattdave/copilot-studio-when-to-use-child-agents',
      description: 'Deciding between topics, connected agents, and child agents in Copilot Studio.',
      tag_list: ['copilotstudio', 'powerplatform', 'agents'],
      published_timestamp: '2026-03-01T10:00:00Z',
      edited_at: null,
      reading_time_minutes: 6,
      positive_reactions_count: 42,
      body: 'Child Agents let you modularize orchestration inside Copilot Studio when instructions grow complex.',
    },
    {
      id: 1002,
      title: 'Power Automate Parse JSON Null Handling Guide',
      slug: 'power-automate-parse-json-null-handling',
      url: 'https://dev.to/wyattdave/power-automate-parse-json-null-handling',
      description: 'Stop Parse JSON actions from failing on null fields.',
      tag_list: ['powerautomate', 'powerplatform', 'json'],
      published_timestamp: '2026-02-14T10:00:00Z',
      edited_at: null,
      reading_time_minutes: 5,
      positive_reactions_count: 85,
      body: 'Update your Parse JSON schema type to ["string", "null"] or use coalesce() expressions in Power Automate.',
    },
    {
      id: 1003,
      title: 'Office Scripts and Power Automate Batch Patterns',
      slug: 'office-scripts-power-automate-batch',
      url: 'https://dev.to/wyattdave/office-scripts-power-automate-batch',
      description: 'Speed up Excel processing with Office Scripts.',
      tag_list: ['officescripts', 'powerautomate', 'excel'],
      published_timestamp: '2026-01-20T10:00:00Z',
      edited_at: null,
      reading_time_minutes: 7,
      positive_reactions_count: 61,
      body: 'Pass JSON arrays directly into Office Scripts instead of looping Add a row into a table.',
    },
    {
      id: 1004,
      title: 'The Ultimate Way to Handle Power Automate Errors',
      slug: 'the-ultimate-way-to-handle-power-automate-errors',
      url: 'https://dev.to/wyattdave/the-ultimate-way-to-handle-power-automate-errors',
      description: 'Use try/catch scopes and run-after patterns to catch flow failures.',
      tag_list: ['powerautomate', 'powerplatform', 'rpa'],
      published_timestamp: '2025-06-23T10:00:00Z',
      edited_at: null,
      reading_time_minutes: 8,
      positive_reactions_count: 120,
      body: 'Use Scope actions for try and catch blocks to capture failed actions and log errors.',
    },
    {
      id: 1005,
      title: 'Power Automate - Handling XML',
      slug: 'power-automate-handling-xml',
      url: 'https://dev.to/wyattdave/power-automate-handling-xml',
      description: 'Parsing XML documents with XPath in Power Automate.',
      tag_list: ['powerautomate', 'xml'],
      published_timestamp: '2024-12-02T10:00:00Z',
      edited_at: null,
      reading_time_minutes: 5,
      positive_reactions_count: 45,
      body: 'Power Automate is built on JSON, so use xpath() when working with XML payloads.',
    },
  ];

  aFixtures.forEach((oItem) => {
    upsertArticleMetadata(oDb, oItem, oItem.tag_list);
    updateArticleBody(oDb, oItem.id, oItem.body);
  });
  setMetaValue(oDb, 'last_sync_date', getLocalDateStamp());
};

test('parseCliArguments handles flags and positional args', () => {
  const oParsed = parseCliArguments(['query', 'Parse', 'JSON', '--limit', '5', '--json', '-t', 'powerautomate']);
  assert.equal(oParsed.command, 'query');
  assert.deepEqual(oParsed.args, ['Parse', 'JSON']);
  assert.equal(oParsed.flags.limit, '5');
  assert.equal(oParsed.flags.json, true);
  assert.equal(oParsed.flags.tag, 'powerautomate');
});

test('concept-aware search understands compounds, synonyms, stemming, and typos', () => {
  const aConcepts = buildQueryConcepts('power automate exception handling');
  assert.equal(aConcepts.length, 2);
  assert.equal(aConcepts[0].canonical, 'powerautomate');
  assert.equal(aConcepts[1].canonical, 'exceptionhandling');
  assert.equal(stemToken('handling'), 'handle');
  assert.equal(editDistanceWithin('exeception', 'exception', 2), 1);

  const sDbPath = createTempDbPath();
  const { oDb } = openBlogDatabase(sDbPath);
  try {
    seedSampleArticles(oDb);
    const aAll = oDb.prepare('SELECT * FROM articles').all();

    // Searching "power automate exception handling" should rank "Handle Power Automate Errors" above "Handling XML"
    const aMatches = rankArticlesBm25(aAll, 'power automate exception handling', { limit: 3 });
    assert.equal(aMatches[0].article.id, 1004);
    assert.equal(aMatches[0].matchedTerms, 2);

    // Typo tolerance: "exeception" should still match error/exception handling
    const aTypoMatches = rankArticlesBm25(aAll, 'power automate exeception', { limit: 2 });
    assert.equal(aTypoMatches[0].article.id, 1004);
  } finally {
    oDb.close();
  }
});

test('SQLite DB stores articles, normalizes tags, and ranks BM25 matches accurately', () => {
  const sDbPath = createTempDbPath();
  const { oDb } = openBlogDatabase(sDbPath);
  try {
    seedSampleArticles(oDb);

    const aTags = listTagsFromDb(oDb);
    assert.ok(aTags.some((oTag) => oTag.tag === 'powerautomate' && oTag.count === 4));

    const aPowerAutomate = listArticlesFromDb(oDb, { tag: 'powerautomate' });
    assert.equal(aPowerAutomate.length, 4);

    const oBySlug = findArticleByIdentifier(oDb, 'copilot-studio-when-to-use-child-agents');
    assert.equal(oBySlug.id, 1001);

    const aAll = oDb.prepare('SELECT * FROM articles').all();
    const aMatches = rankArticlesBm25(aAll, 'How do I fix Parse JSON null errors in Power Automate?', { limit: 2 });
    assert.equal(aMatches.length, 2);
    assert.equal(aMatches[0].article.id, 1002);
    assert.deepEqual(tokenizeQuery('What is Child Agents?'), ['child', 'agents']);
  } finally {
    oDb.close();
  }
});

test('CLI commands support agent JSON and terminal reading (view/read/open --terminal)', async () => {
  const sDbPath = createTempDbPath();
  const { oDb } = openBlogDatabase(sDbPath);
  seedSampleArticles(oDb);
  oDb.close();

  const captureCommand = async (aArgs) => {
    let sOut = '';
    let sErr = '';
    const iCode = await runCliCommand([...aArgs, '--db', sDbPath, '--no-refresh'], {
      stdout: (sChunk) => {
        sOut += sChunk;
      },
      stderr: (sChunk) => {
        sErr += sChunk;
      },
    });
    return { iCode, sOut, sErr };
  };

  const oQuery = await captureCommand(['query', 'Child Agents Copilot Studio', '--json']);
  assert.equal(oQuery.iCode, 0);
  const oQueryJson = JSON.parse(oQuery.sOut);
  assert.equal(oQueryJson.results[0].id, 1001);
  assert.ok(oQueryJson.results[0].bodyMarkdown.includes('modularize orchestration'));

  const oTags = await captureCommand(['tags', '--json']);
  assert.equal(oTags.iCode, 0);
  const oTagsJson = JSON.parse(oTags.sOut);
  assert.ok(oTagsJson.tags.some((oTag) => oTag.tag === 'powerplatform' && oTag.count === 3));

  const oView = await captureCommand(['view', '1002', '--json']);
  assert.equal(oView.iCode, 0);
  const oViewJson = JSON.parse(oView.sOut);
  assert.equal(oViewJson.id, 1002);
  assert.ok(oViewJson.bodyMarkdown.includes('coalesce()'));

  // open --terminal resolves by topic query and renders in terminal
  const oTerm = await captureCommand(['open', 'power automate exception handling', '--terminal', '--plain']);
  assert.equal(oTerm.iCode, 0);
  assert.ok(oTerm.sOut.includes('The Ultimate Way to Handle Power Automate Errors'));

  const oOpen = await captureCommand(['open', '1003', '--dry-run', '--json']);
  assert.equal(oOpen.iCode, 0);
  const oOpenJson = JSON.parse(oOpen.sOut);
  assert.equal(oOpenJson.url, 'https://dev.to/wyattdave/office-scripts-power-automate-batch');
});

test('list command supports --page, --last, --all, and pagination metadata', async () => {
  const sDbPath = createTempDbPath();
  const { oDb } = openBlogDatabase(sDbPath);
  seedSampleArticles(oDb);
  oDb.close();

  const captureCommand = async (aArgs) => {
    let sOut = '';
    const iCode = await runCliCommand([...aArgs, '--db', sDbPath, '--no-refresh'], {
      stdout: (sChunk) => {
        sOut += sChunk;
      },
      stderr: () => {},
    });
    return { iCode, sOut };
  };

  // Page 1 of 3 (2 items per page across 5 seeded posts)
  const oPage1 = await captureCommand(['list', '--limit', '2', '--page', '1', '--json']);
  assert.equal(oPage1.iCode, 0);
  const oP1 = JSON.parse(oPage1.sOut);
  assert.equal(oP1.pagination.page, 1);
  assert.equal(oP1.pagination.totalPages, 3);
  assert.equal(oP1.pagination.hasNext, true);
  assert.equal(oP1.pagination.hasPrev, false);
  assert.equal(oP1.articles.length, 2);

  // Page 2 (next 2)
  const oPage2 = await captureCommand(['list', '--limit', '2', '--page', '2', '--json']);
  const oP2 = JSON.parse(oPage2.sOut);
  assert.equal(oP2.pagination.page, 2);
  assert.equal(oP2.pagination.hasNext, true);
  assert.equal(oP2.pagination.hasPrev, true);
  assert.notEqual(oP2.articles[0].id, oP1.articles[0].id);

  // --last jumps to final page
  const oLast = await captureCommand(['list', '--limit', '2', '--last', '--json']);
  const oPLast = JSON.parse(oLast.sOut);
  assert.equal(oPLast.pagination.page, 3);
  assert.equal(oPLast.pagination.hasNext, false);
  assert.equal(oPLast.articles.length, 1);
  assert.equal(oPLast.articles[0].id, 1005);

  // --all returns every post on one page
  const oAll = await captureCommand(['list', '--all', '--json']);
  const oPAll = JSON.parse(oAll.sOut);
  assert.equal(oPAll.count, 5);
  assert.equal(oPAll.pagination.totalPages, 1);
});
