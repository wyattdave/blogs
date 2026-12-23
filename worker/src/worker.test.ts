import { describe, expect, it } from 'vitest';
import { assembleArticleContext, buildRetrievalQuery, validateChatPayload } from './chat';
import { buildFtsQuery, extractSearchTerms } from './search';
import { cleanMarkdownForEnrichment, hasArticleChanged, parseEnrichmentJson } from './sync';
import type { SearchArticleMatch } from './types';

describe('worker search helpers', () => {
  it('extracts meaningful Power Platform search tokens without stop words', () => {
    const aTerms = extractSearchTerms('How do I handle Parse JSON null values in Power Automate?');
    expect(aTerms).toEqual(['handle', 'parse', 'json', 'null', 'values', 'power', 'automate']);
  });

  it('builds safe FTS5 OR prefix queries', () => {
    const sQuery = buildFtsQuery('Copilot Studio Child Agents!');
    expect(sQuery).toBe('"copilot"* OR "studio"* OR "child"* OR "agents"*');
  });
});

describe('worker sync helpers', () => {
  it('detects new and edited articles', () => {
    const oRemote = {
      id: 101,
      title: 'Test',
      description: 'Desc',
      url: 'https://dev.to/wyattdave/test',
      slug: 'test',
      tag_list: ['powerplatform'],
      published_timestamp: '2026-01-01T00:00:00Z',
      edited_at: null,
    };

    expect(hasArticleChanged(oRemote, undefined)).toBe(true);
    expect(
      hasArticleChanged(oRemote, {
        id: 101,
        published_at: '2026-01-01T00:00:00Z',
        edited_at: null,
      })
    ).toBe(false);
    expect(
      hasArticleChanged(
        { ...oRemote, edited_at: '2026-02-01T00:00:00Z' },
        { id: 101, published_at: '2026-01-01T00:00:00Z', edited_at: null }
      )
    ).toBe(true);
  });

  it('parses fenced AI JSON enrichment and falls back gracefully', () => {
    const oParsed = parseEnrichmentJson(
      '```json\n{"summary":"Explains Parse JSON null handling.","keywords":["Power Automate","Parse JSON","Null"]}\n```',
      'Fallback description',
      ['powerplatform']
    );
    expect(oParsed.summary).toBe('Explains Parse JSON null handling.');
    expect(oParsed.keywords).toEqual(['Power Automate', 'Parse JSON', 'Null']);

    const oFallback = parseEnrichmentJson('not valid json', 'Fallback description', ['dataverse']);
    expect(oFallback.summary).toBe('Fallback description');
    expect(oFallback.keywords).toEqual(['dataverse']);
  });

  it('strips image URLs during markdown cleaning', () => {
    const sClean = cleanMarkdownForEnrichment('Hello ![Flow diagram](https://example.com/a.png) world');
    expect(sClean).toBe('Hello [Image: Flow diagram] world');
  });
});

describe('worker chat helpers', () => {
  it('validates chat payload bounds and history', () => {
    const oValid = validateChatPayload({
      message: '  How do Child Flows work?  ',
      history: [{ role: 'user', content: 'Previous question' }],
    });
    expect(oValid.message).toBe('How do Child Flows work?');
    expect(oValid.history?.length).toBe(1);

    expect(() => validateChatPayload({ message: '   ' })).toThrow();
    expect(() => validateChatPayload({ message: 'x'.repeat(1001) })).toThrow();
  });

  it('enriches short follow-ups with previous user turn', () => {
    const sQuery = buildRetrievalQuery('what about licensing?', [
      { role: 'user', content: 'Copilot Studio Child Agents' },
      { role: 'assistant', content: 'Child agents help split orchestration.' },
    ]);
    expect(sQuery).toBe('Copilot Studio Child Agents what about licensing?');
  });

  it('assembles bounded source context with URLs', () => {
    const aMock: SearchArticleMatch[] = [
      {
        id: 1,
        title: 'Parse JSON Tips',
        slug: 'parse-json-tips',
        url: 'https://dev.to/wyattdave/parse-json-tips',
        description: 'Tips',
        tags: 'powerautomate, json',
        published_at: '2026-01-01T00:00:00Z',
        edited_at: null,
        summary: 'How to fix null schema errors.',
        keywords: 'Parse JSON, Power Automate',
        body_markdown: 'Allow ["string","null"] in your schema.',
        indexed_at: '2026-01-02T00:00:00Z',
        rank: -4.2,
      },
    ];
    const sContext = assembleArticleContext(aMock);
    expect(sContext).toContain('URL: https://dev.to/wyattdave/parse-json-tips');
    expect(sContext).toContain('Allow ["string","null"] in your schema.');
  });
});
