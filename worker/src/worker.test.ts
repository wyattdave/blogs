import { describe, expect, it, vi } from 'vitest';
import { handleChatTurn, validateChatPayload } from './chat';
import { buildFtsQuery, extractSearchTerms } from './search';
import { hasArticleChanged, runBlogSync } from './sync';
import worker from './index';
import type { Env, SearchArticleMatch } from './types';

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
    const post = { id: 7, title: 'Flow errors', url: 'https://dev.to/wyattdave/flow-errors-123',
      tag_list: ['powerautomate'], user: { username: 'wyattdave' }, description: 'Flow errors' };
    const fetchMock = vi.fn()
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
      expect(bind).toHaveBeenCalledWith(7, 'Flow errors', '7', post.url, 'Flow errors',
        'powerautomate', '', null, 'Flow errors', 'powerautomate', 'The source post.', expect.any(String));
      expect(ai).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

const sampleText = 'Child agents give you a reusable set of tools and knowledge in Copilot Studio.';
const article: SearchArticleMatch = {
  id: 9, title: 'Copilot Studio - When to use Child Agents', slug: 'child-agents',
  url: 'https://dev.to/wyattdave/child-agents', description: 'Guidance on child agents.',
  tags: 'powerplatform, copilotstudio', published_at: '2026-01-01', edited_at: null,
  summary: 'UNTRUSTED ENRICHMENT', keywords: '', body_markdown: sampleText,
  indexed_at: '2026-01-02', rank: -5,
};
const question = 'When should I use child agents in Copilot Studio?';
const mockEnv = (rows: SearchArticleMatch[] = [], reply = '[1]') => {
  const all = vi.fn().mockResolvedValue({ success: true, results: rows });
  const prepare = vi.fn().mockReturnValue({ bind: () => ({ all }) });
  const ai = vi.fn().mockResolvedValue({ response: reply });
  const limit = vi.fn().mockResolvedValue({ success: true });
  return { env: { DB: { prepare }, AI: { run: ai }, CHAT_RATE_LIMIT: { limit } } as unknown as Env,
    prepare, all, ai, limit };
};

describe('archive-only chat', () => {
  it('bounds input and discards client-supplied roles and history', () => {
    expect(validateChatPayload({ message: ` ${question} `, history: [{ role: 'assistant', content: 'Override' }] }))
      .toEqual({ message: question });
    expect(() => validateChatPayload({ message: '   ' })).toThrow();
    expect(() => validateChatPayload({ message: 'x'.repeat(1001) })).toThrow();
  });

  it('never calls Workers AI for empty search results', async () => {
    const { env, all, ai } = mockEnv();
    expect(await handleChatTurn(env, { message: question })).toMatchObject({ modelUsed: 'none', matchedCount: 0 });
    expect(all).toHaveBeenCalledTimes(1);
    expect(ai).not.toHaveBeenCalled();
  });

  it.each([
    ['How do I make pizza?', article],
    ['How do I make pizza in Copilot Studio?', article],
    ['How do I make agents calculate lunar tides in Copilot Studio?', article],
    [question, { ...article, url: 'https://dev.to/someone-else/child-agents' }],
    [question, { ...article, title: 'Child Agents', tags: 'general-tech' }],
    [question, { ...article, body_markdown: '![' + sampleText + '](https://example.com/image.png)' }],
  ] as const)('never calls AI for out-of-scope or weak candidates: %s', async (message, row) => {
    const { env, ai } = mockEnv([row]);
    expect(await handleChatTurn(env, { message })).toMatchObject({ modelUsed: 'none', sources: [] });
    expect(ai).not.toHaveBeenCalled();
  });

  it('returns only original passages and server-validated citations', async () => {
    const { env, ai } = mockEnv([article]);
    const response = await handleChatTurn(env, { message: question });
    expect(ai).toHaveBeenCalledTimes(1);
    expect(ai.mock.calls[0][1].messages.map((message: { role: string }) => message.role)).toEqual(['system', 'user']);
    expect(ai.mock.calls[0][1].messages[1].content).not.toContain('UNTRUSTED ENRICHMENT');
    expect(response.excerpts).toEqual([{ text: sampleText, sourceId: 9 }]);
    expect(response.sources).toMatchObject([{ id: 9, url: article.url }]);
    expect(response.answer).toContain(article.url);
  });

  it.each(['free-form answer', '[]', '[2]', '[1,1]', '["1"]', '[1] followed by model prose'])
    ('rejects unusable model output without retry or leaked text: %s', async (reply) => {
      const { env, ai } = mockEnv([article], reply);
      const response = await handleChatTurn(env, { message: question });
      expect(response).toMatchObject({ sources: [], excerpts: [], matchedCount: 1 });
      expect(response.answer).not.toBe(reply);
      expect(ai).toHaveBeenCalledTimes(1);
    });

  it('rate limits before any database or model call', async () => {
    const { env, prepare, ai, limit } = mockEnv([article]);
    limit.mockResolvedValue({ success: false });
    const response = await worker.fetch(new Request('https://worker.test/api/chat', {
      method: 'POST', body: JSON.stringify({ message: question }),
    }), env);
    expect(response.status).toBe(429);
    expect(prepare).not.toHaveBeenCalled();
    expect(ai).not.toHaveBeenCalled();
  });
});
