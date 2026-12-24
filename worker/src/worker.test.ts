import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildGeminiGenerateContentBody,
  extractGeminiText,
  generateWithHeliumFallback,
  resolveGeminiApiKey,
} from './ai';
import { assembleArticleContext, buildRetrievalQuery, validateChatPayload } from './chat';
import { buildFtsQuery, extractSearchTerms } from './search';
import { cleanMarkdownForEnrichment, hasArticleChanged, parseEnrichmentJson } from './sync';
import type { Env, SearchArticleMatch } from './types';

afterEach(() => {
  vi.restoreAllMocks();
});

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

describe('worker Gemini Helium + Cloudflare AI fallback', () => {
  const createMockEnv = (
    oOverrides: Partial<Env> = {}
  ): { oEnv: Env; fnAiRun: ReturnType<typeof vi.fn> } => {
    const fnAiRun = vi.fn().mockResolvedValue({ response: 'Cloudflare fallback answer' });
    const oEnv = {
      AI: { run: fnAiRun } as unknown as Ai,
      DB: {} as D1Database,
      ...oOverrides,
    } as Env;
    return { oEnv, fnAiRun };
  };

  it('resolves GEMINI_API_KEY from Cloudflare Secrets Store binding or string secret', async () => {
    const { oEnv: oStoreEnv } = createMockEnv({
      GEMINI_API_KEY: { get: vi.fn().mockResolvedValue('  AIza-store-key  ') },
    });
    expect(await resolveGeminiApiKey(oStoreEnv)).toBe('AIza-store-key');

    const { oEnv: oStringEnv } = createMockEnv({ GEMINI_API_KEY: 'AIza-string-key' });
    expect(await resolveGeminiApiKey(oStringEnv)).toBe('AIza-string-key');

    const { oEnv: oPlaceholderEnv } = createMockEnv({
      GEMINI_API_KEY: 'REPLACE_WITH_YOUR_KEY',
    });
    expect(await resolveGeminiApiKey(oPlaceholderEnv)).toBeNull();
  });

  it('builds Gemini generateContent body and strips thought parts when extracting text', () => {
    const oBody = buildGeminiGenerateContentBody(
      [
        { role: 'system', content: 'Ground answers in archive.' },
        { role: 'user', content: 'First Q' },
        { role: 'assistant', content: 'First A' },
        { role: 'user', content: 'Follow up' },
      ],
      2048,
      'low'
    );

    expect(oBody.systemInstruction).toEqual({
      parts: [{ text: 'Ground answers in archive.' }],
    });
    expect(oBody.contents).toEqual([
      { role: 'user', parts: [{ text: 'First Q' }] },
      { role: 'model', parts: [{ text: 'First A' }] },
      { role: 'user', parts: [{ text: 'Follow up' }] },
    ]);
    expect(oBody.generationConfig).toEqual({
      maxOutputTokens: 2048,
      thinkingConfig: { thinkingLevel: 'low' },
    });

    const sExtracted = extractGeminiText({
      candidates: [
        {
          content: {
            parts: [
              { thought: true, text: 'internal reasoning' },
              { text: 'Use ' },
              { text: 'Parse JSON.' },
            ],
          },
        },
      ],
    });
    expect(sExtracted).toBe('Use Parse JSON.');
  });

  it('uses Google Gemini Helium first when Secrets Store key is configured', async () => {
    const fnFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: 'Helium grounded answer' }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const { oEnv, fnAiRun } = createMockEnv({
      GEMINI_API_KEY: { get: vi.fn().mockResolvedValue('AIza-test-key') },
    });

    const oResult = await generateWithHeliumFallback(oEnv, {
      messages: [
        { role: 'system', content: 'System prompt' },
        { role: 'user', content: 'How do child flows work?' },
      ],
      maxTokens: 900,
      temperature: 0.2,
      cloudflarePrimaryModel: '@cf/meta/llama-3.1-8b-instruct-fp8',
      cloudflareFallbackModel: '@cf/meta/llama-4-scout-17b-16e-instruct',
    });

    expect(oResult.providerUsed).toBe('google-helium');
    expect(oResult.modelUsed).toBe('gemini-helium');
    expect(oResult.text).toBe('Helium grounded answer');
    expect(fnAiRun).not.toHaveBeenCalled();
    expect(fnFetch).toHaveBeenCalledTimes(1);
    const [sCalledUrl, oFetchInit] = fnFetch.mock.calls[0];
    expect(sCalledUrl).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent'
    );
    expect((oFetchInit?.headers as Record<string, string>)['x-goog-api-key']).toBe('AIza-test-key');
  });

  it('flips to Cloudflare Workers AI when Gemini Helium returns an HTTP error', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429 })
    );

    const { oEnv, fnAiRun } = createMockEnv({
      GEMINI_API_KEY: { get: vi.fn().mockResolvedValue('AIza-test-key') },
    });

    const oResult = await generateWithHeliumFallback(oEnv, {
      messages: [{ role: 'user', content: 'Test question' }],
      maxTokens: 900,
      temperature: 0.2,
      cloudflarePrimaryModel: '@cf/meta/llama-3.1-8b-instruct-fp8',
      cloudflareFallbackModel: '@cf/meta/llama-4-scout-17b-16e-instruct',
    });

    expect(oResult.providerUsed).toBe('cloudflare-workers-ai');
    expect(oResult.modelUsed).toBe('@cf/meta/llama-3.1-8b-instruct-fp8');
    expect(oResult.text).toBe('Cloudflare fallback answer');
    expect(oResult.fallbackReason).toContain('HTTP 429');
    expect(fnAiRun).toHaveBeenCalledTimes(1);
  });

  it('flips to Cloudflare Workers AI when Secrets Store get() throws or key is missing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fnFetch = vi.spyOn(globalThis, 'fetch');

    const { oEnv, fnAiRun } = createMockEnv({
      GEMINI_API_KEY: { get: vi.fn().mockRejectedValue(new Error('Secrets Store unavailable')) },
    });

    const oResult = await generateWithHeliumFallback(oEnv, {
      messages: [{ role: 'user', content: 'Test question' }],
      maxTokens: 900,
      temperature: 0.2,
      cloudflarePrimaryModel: '@cf/meta/llama-3.1-8b-instruct-fp8',
    });

    expect(oResult.providerUsed).toBe('cloudflare-workers-ai');
    expect(oResult.text).toBe('Cloudflare fallback answer');
    expect(fnFetch).not.toHaveBeenCalled();
    expect(fnAiRun).toHaveBeenCalledTimes(1);
  });
});
