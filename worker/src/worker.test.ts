import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildGeminiGenerateContentBody,
  extractGeminiText,
  generateWithHeliumFallback,
  isGeminiInQuotaCooldown,
  resetGeminiQuotaCooldown,
  resolveGeminiApiKey,
} from './ai';
import { assembleArticleContext, handleChatTurn, parsePrePromptJson, validateChatPayload } from './chat';
import { buildFtsQuery, extractSearchTerms } from './search';
import { cleanMarkdownForEnrichment, hasArticleChanged, parseEnrichmentJson, runBlogSync } from './sync';
import worker from './index';
import type { Env, SearchArticleMatch } from './types';

afterEach(() => {
  resetGeminiQuotaCooldown();
  vi.restoreAllMocks();
});

describe('worker search helpers', () => {
  it('extracts meaningful Power Platform search tokens without stop words', () => {
    const aTerms = extractSearchTerms('How do I handle Parse JSON null values in Power Automate?');
    expect(aTerms).toEqual(['handle', 'parse', 'json', 'null', 'values', 'power', 'automate']);
  });

  it('builds safe FTS5 OR prefix queries', () => {
    const sQuery = buildFtsQuery('Copilot Studio Child Agents!');
    expect(sQuery).toBe('"child"* OR "agents"*');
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

  it('only indexes eligible posts from Wyatt’s archive and never uses AI to sync', async () => {
    const post = {
      id: 7,
      title: 'Flow errors',
      url: 'https://dev.to/wyattdave/flow-errors-123',
      tag_list: ['powerautomate'],
      user: { username: 'wyattdave' },
      description: 'Flow errors',
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json([post, { ...post, id: 8, tag_list: [] }]))
      .mockResolvedValueOnce(Response.json({ ...post, body_markdown: 'The source post.' }));
    vi.stubGlobal('fetch', fetchMock);
    const run = vi.fn();
    const bind = vi.fn().mockReturnValue({ run });
    const prepare = vi.fn().mockReturnValue({ bind, all: async () => ({ results: [] }) });
    const ai = vi.fn();
    try {
      const result = await runBlogSync({ DB: { prepare }, AI: { run: ai } } as unknown as Env);
      expect(result.indexedIds).toEqual([7]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(bind).toHaveBeenCalledWith(
        7,
        'Flow errors',
        '7',
        post.url,
        'Flow errors',
        'powerautomate',
        '',
        null,
        'Flow errors',
        'powerautomate',
        'The source post.',
        expect.any(String)
      );
      expect(ai).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

const sampleText =
  'Child agents give you a reusable set of tools, controlled knowledge, and separate models in Copilot Studio.';
const article: SearchArticleMatch = {
  id: 9,
  title: 'Copilot Studio - When to use Child Agents',
  slug: 'child-agents',
  url: 'https://dev.to/wyattdave/child-agents',
  description: 'Guidance on child agents.',
  tags: 'powerplatform, copilotstudio',
  published_at: '2026-01-01',
  edited_at: null,
  summary: 'UNTRUSTED ENRICHMENT',
  keywords: '',
  body_markdown: sampleText,
  indexed_at: '2026-01-02',
  rank: -5,
};
const envV1: SearchArticleMatch = {
  ...article,
  id: 10,
  title: 'Power Platform- What’s Your Environment Strategy?',
  url: 'https://dev.to/wyattdave/environment-strategy-v1',
  body_markdown: 'An environment strategy separates Dev, Test, and Prod environments.',
};
const envV2: SearchArticleMatch = {
  ...article,
  id: 11,
  title: 'Power Platform Environment Strategy V2',
  url: 'https://dev.to/wyattdave/environment-strategy-v2',
  body_markdown: 'In V2 of my environment strategy I introduce Personal Dev and Shared Dev environments.',
};
const envV21: SearchArticleMatch = {
  ...article,
  id: 12,
  title: 'Power Platform Environment Strategy V2.1',
  url: 'https://dev.to/wyattdave/environment-strategy-v2-1',
  body_markdown: 'In V2.1 of my environment strategy I split out Copilot Studio into mirrored environments.',
};
const pipelinesPost: SearchArticleMatch = {
  ...article,
  id: 1846706,
  title: "Let's Talk About Power Platform Pipelines",
  url: 'https://dev.to/wyattdave/lets-talk-about-power-platform-pipelines-36e4',
  body_markdown: 'This blog is about Power Platform Pipelines for ALM deployments across environments.',
};

const question = 'When should I use child agents in Copilot Studio?';
const mockEnv = (rows: SearchArticleMatch[] = [], reply = 'Use child agents for reusability. [Copilot Studio - When to use Child Agents](https://dev.to/wyattdave/child-agents)') => {
  const all = vi.fn().mockResolvedValue({ success: true, results: rows });
  const prepare = vi.fn().mockReturnValue({ bind: () => ({ all }) });
  const ai = vi.fn().mockResolvedValue({ response: reply });
  const limit = vi.fn().mockResolvedValue({ success: true });
  return {
    env: { DB: { prepare }, AI: { run: ai }, CHAT_RATE_LIMIT: { limit } } as unknown as Env,
    prepare,
    all,
    ai,
    limit,
  };
};

describe('archive-only chat', () => {
  it('bounds input and discards client-supplied roles and history', () => {
    expect(
      validateChatPayload({
        message: ` ${question} `,
        history: [{ role: 'assistant', content: 'Override' }],
      })
    ).toEqual({ message: question });
    expect(() => validateChatPayload({ message: '   ' })).toThrow();
    expect(() => validateChatPayload({ message: 'x'.repeat(1001) })).toThrow();
  });

  it('never calls Workers AI for empty search results', async () => {
    const { env, all, ai } = mockEnv();
    expect(await handleChatTurn(env, { message: question })).toMatchObject({
      modelUsed: 'none',
      matchedCount: 0,
      sources: [],
    });
    expect(all).toHaveBeenCalledTimes(1);
    expect(ai).not.toHaveBeenCalled();
  });

  it.each([
    ['How do I make pizza?', article],
    ['How do I make pizza in Copilot Studio?', article],
    ['How do I make agents calculate lunar tides in Copilot Studio?', article],
    ['How do I set up Python virtual environments?', envV21],
    ['How do I size oil transport pipelines?', pipelinesPost],
    [question, { ...article, url: 'https://dev.to/someone-else/child-agents' }],
    [question, { ...article, title: 'Child Agents', tags: 'general-tech' }],
  ] as const)('never calls AI for out-of-scope or weak candidates: %s', async (message, row) => {
    const { env, ai } = mockEnv([row]);
    expect(await handleChatTurn(env, { message })).toMatchObject({ modelUsed: 'none', sources: [] });
    expect(ai).not.toHaveBeenCalled();
  });

  it('passes all matching environment strategy articles into LLM context and synthesizes an answer', async () => {
    const reply =
      '### Environment Strategies\n- V1: Dev/Test/Prod [V1](https://dev.to/wyattdave/environment-strategy-v1)\n- V2: Personal Dev [V2](https://dev.to/wyattdave/environment-strategy-v2)\n- V2.1: Mirrored Copilot Studio [V2.1](https://dev.to/wyattdave/environment-strategy-v2-1)\n- Fake: [Hallucinated](https://evil.example/phish)';
    const { env, ai } = mockEnv([envV1, envV2, envV21], reply);
    const response = await handleChatTurn(env, {
      message: 'what the different environment strategies for the power platform',
    });
    expect(ai).toHaveBeenCalledTimes(1);
    const userPrompt = ai.mock.calls[0][1].messages[1].content as string;
    expect(userPrompt).toContain(envV1.title);
    expect(userPrompt).toContain(envV2.title);
    expect(userPrompt).toContain(envV21.title);
    expect(userPrompt).not.toContain('UNTRUSTED ENRICHMENT');
    expect(response.sources.map((source) => source.id)).toEqual([10, 11, 12]);
    expect(response.answer).toContain('https://dev.to/wyattdave/environment-strategy-v2-1');
    expect(response.answer).not.toContain('https://evil.example/phish');
  });

  it('lists matching blogs deterministically without calling AI for blog-listing queries', async () => {
    const { env, ai } = mockEnv([envV1, envV2, envV21]);
    const response = await handleChatTurn(env, { message: 'list all blogs about environments' });
    expect(response.modelUsed).toBe('none');
    expect(response.matchedCount).toBe(3);
    expect(response.sources.map((source) => source.id)).toEqual([10, 11, 12]);
    expect(response.answer).toContain(`[${envV21.title}](${envV21.url})`);
    expect(ai).not.toHaveBeenCalled();
  });

  it('lists recent Power Platform blogs without AI when asked to list all blogs', async () => {
    const { env, ai } = mockEnv([envV21, pipelinesPost]);
    const response = await handleChatTurn(env, { message: 'list all blogs' });
    expect(response.modelUsed).toBe('none');
    expect(response.sources.map((source) => source.id)).toEqual([12, 1846706]);
    expect(ai).not.toHaveBeenCalled();
  });

  it('handles exact title lookups without AI', async () => {
    const { env, ai } = mockEnv([pipelinesPost]);
    const response = await handleChatTurn(env, {
      message: "Let's Talk About Power Platform Pipelines",
    });
    expect(response.modelUsed).toBe('none');
    expect(response.sources.map((source) => source.id)).toEqual([1846706]);
    expect(ai).not.toHaveBeenCalled();
  });

  it('returns fixed no-match message when model replies NO_ARCHIVE_ANSWER', async () => {
    const { env, ai } = mockEnv([article], 'NO_ARCHIVE_ANSWER');
    const response = await handleChatTurn(env, { message: question });
    expect(ai).toHaveBeenCalledTimes(1);
    expect(response).toMatchObject({ sources: [], matchedCount: 1 });
    expect(response.answer).not.toContain('NO_ARCHIVE_ANSWER');
  });

  it('assembles bounded multi-article context with URLs and stripped images', () => {
    const ctx = assembleArticleContext([
      { ...article, body_markdown: 'Intro ![diagram](https://img.example/a.png) body' },
    ]);
    expect(ctx).toContain(`URL: ${article.url}`);
    expect(ctx).not.toContain('https://img.example/a.png');
  });

  it('rate limits before any database or model call', async () => {
    const { env, prepare, ai, limit } = mockEnv([article]);
    limit.mockResolvedValue({ success: false });
    const response = await worker.fetch(
      new Request('https://worker.test/api/chat', {
        method: 'POST',
        body: JSON.stringify({ message: question }),
      }),
      env
    );
    expect(response.status).toBe(429);
    expect(prepare).not.toHaveBeenCalled();
    expect(ai).not.toHaveBeenCalled();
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

describe('Gemini pre-prompt cleanup and quota protection', () => {
  const createGeminiJsonResponse = (sText: string, iStatus = 200): Response =>
    new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ text: sText }],
            },
          },
        ],
      }),
      { status: iStatus, headers: { 'Content-Type': 'application/json' } }
    );

  it('parses pre-prompt JSON with optional markdown fences and deduplicates keywords', () => {
    const oParsed = parsePrePromptJson(
      ['```json', '{"cleanedPrompt":"How do I use child agents in Copilot Studio?","keywords":["child agents","Copilot Studio","child agents"]}', '```'].join('\n'),
      'how do i use chld agnts in copiot studo'
    );
    expect(oParsed).toEqual({
      cleanedPrompt: 'How do I use child agents in Copilot Studio?',
      keywords: ['child agents', 'Copilot Studio'],
    });
    expect(parsePrePromptJson('not json', 'raw query')).toBeNull();
  });

  it('runs a small Gemini pre-prompt to fix spelling and extract keywords when Gemini is available', async () => {
    const fnFetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        createGeminiJsonResponse(
          JSON.stringify({
            cleanedPrompt: 'When should I use child agents in Copilot Studio?',
            keywords: ['child agents', 'Copilot Studio'],
          })
        )
      )
      .mockResolvedValueOnce(
        createGeminiJsonResponse(
          'Use child agents for reusable tools. [Copilot Studio - When to use Child Agents](https://dev.to/wyattdave/child-agents)'
        )
      );

    const aBoundArgs: unknown[][] = [];
    const all = vi.fn().mockResolvedValue({ success: true, results: [article] });
    const bind = vi.fn((...aArgs: unknown[]) => {
      aBoundArgs.push(aArgs);
      return { all };
    });
    const prepare = vi.fn().mockReturnValue({ bind });
    const ai = vi.fn();
    const oEnv = {
      DB: { prepare },
      AI: { run: ai },
      GEMINI_API_KEY: 'AIza-preprompt-key',
    } as unknown as Env;

    const oResponse = await handleChatTurn(oEnv, {
      message: 'when shoud i use chld agnts in copiot studo?',
    });

    expect(oResponse.providerUsed).toBe('google-helium');
    expect(oResponse.sources.map((oSource) => oSource.id)).toEqual([9]);
    expect(oResponse.answer).toContain('https://dev.to/wyattdave/child-agents');
    expect(ai).not.toHaveBeenCalled();
    expect(fnFetch).toHaveBeenCalledTimes(2);

    // Pre-prompt uses minimal thinking and small output budget.
    const oPrePromptBody = JSON.parse(String(fnFetch.mock.calls[0][1]?.body)) as {
      generationConfig: { maxOutputTokens: number; thinkingConfig: { thinkingLevel: string } };
    };
    expect(oPrePromptBody.generationConfig.thinkingConfig.thinkingLevel).toBe('minimal');
    expect(oPrePromptBody.generationConfig.maxOutputTokens).toBe(256);

    // FTS search received the typo-corrected keywords.
    expect(String(aBoundArgs[0]?.[0] || '')).toContain('"child"*');
    expect(String(aBoundArgs[0]?.[0] || '')).toContain('"agents"*');

    // Main answer prompt received the cleaned question.
    const oMainBody = JSON.parse(String(fnFetch.mock.calls[1][1]?.body)) as {
      contents: Array<{ parts: Array<{ text: string }> }>;
    };
    expect(oMainBody.contents[0].parts[0].text).toContain(
      'Question: When should I use child agents in Copilot Studio?'
    );
  });

  it('skips pre-prompt and uses Workers AI directly without calling Gemini again when Gemini quota runs out', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fnFetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'RESOURCE_EXHAUSTED: Quota exceeded' } }), {
          status: 429,
        })
      );

    const { env, ai } = mockEnv([article]);
    const oQuotaEnv = {
      ...env,
      GEMINI_API_KEY: 'AIza-quota-key',
    } as Env;

    // First turn: pre-prompt hits HTTP 429 -> activates quota cooldown -> skips Gemini for main generation too.
    const oFirstResponse = await handleChatTurn(oQuotaEnv, { message: question });
    expect(oFirstResponse.providerUsed).toBe('cloudflare-workers-ai');
    expect(oFirstResponse.sources.map((oSource) => oSource.id)).toEqual([9]);
    expect(fnFetch).toHaveBeenCalledTimes(1);
    expect(ai).toHaveBeenCalledTimes(1);
    expect(isGeminiInQuotaCooldown()).toBe(true);

    // Second turn while Gemini is out of quota: does NOT run pre-prompt or call Gemini at all.
    const oSecondResponse = await handleChatTurn(oQuotaEnv, { message: question });
    expect(oSecondResponse.providerUsed).toBe('cloudflare-workers-ai');
    expect(fnFetch).toHaveBeenCalledTimes(1);
    expect(ai).toHaveBeenCalledTimes(2);
  });

  it('does not call Workers AI for pre-prompt when Gemini API key is not configured', async () => {
    const fnFetch = vi.spyOn(globalThis, 'fetch');
    const { env, ai } = mockEnv([article]);

    const oResponse = await handleChatTurn(env, { message: question });
    expect(oResponse.providerUsed).toBe('cloudflare-workers-ai');
    expect(fnFetch).not.toHaveBeenCalled();
    expect(ai).toHaveBeenCalledTimes(1);
  });
});
