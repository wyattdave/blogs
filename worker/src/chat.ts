import { extractAiText } from './sync';
import { searchArticlesFts } from './search';
import type {
  ChatHistoryTurn,
  ChatRequestPayload,
  ChatSourceCitation,
  Env,
  SearchArticleMatch,
} from './types';

const DEFAULT_CHAT_MODEL = '@cf/meta/llama-3.1-8b-instruct-fp8';
const DEFAULT_FALLBACK_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
const MAX_MESSAGE_LENGTH = 1000;
const MAX_HISTORY_TURNS = 4;
const MAX_CONTEXT_CHARS = 14000; // ~3,500 tokens across retrieved articles
const TOP_ARTICLES_LIMIT = 3;

export interface ChatResponsePayload {
  answer: string;
  sources: ChatSourceCitation[];
  modelUsed: string;
  matchedCount: number;
}

export const validateChatPayload = (oRawBody: unknown): ChatRequestPayload => {
  if (!oRawBody || typeof oRawBody !== 'object') {
    throw new Error('Request body must be a JSON object.');
  }

  const oBody = oRawBody as { message?: unknown; history?: unknown };
  if (typeof oBody.message !== 'string') {
    throw new Error('Field "message" is required and must be a string.');
  }

  const sMessage = oBody.message.trim();
  if (sMessage.length === 0) {
    throw new Error('Field "message" cannot be empty.');
  }
  if (sMessage.length > MAX_MESSAGE_LENGTH) {
    throw new Error(`Field "message" must be ${MAX_MESSAGE_LENGTH} characters or fewer.`);
  }

  const aSafeHistory: ChatHistoryTurn[] = [];
  if (Array.isArray(oBody.history)) {
    oBody.history.slice(-MAX_HISTORY_TURNS).forEach((oTurn) => {
      if (
        oTurn &&
        typeof oTurn === 'object' &&
        ((oTurn as { role?: unknown }).role === 'user' ||
          (oTurn as { role?: unknown }).role === 'assistant') &&
        typeof (oTurn as { content?: unknown }).content === 'string'
      ) {
        const sContent = (oTurn as { content: string }).content.trim().slice(0, MAX_MESSAGE_LENGTH);
        if (sContent) {
          aSafeHistory.push({
            role: (oTurn as { role: 'user' | 'assistant' }).role,
            content: sContent,
          });
        }
      }
    });
  }

  return {
    message: sMessage,
    history: aSafeHistory,
  };
};

export const buildRetrievalQuery = (
  sMessage: string,
  aHistory: ChatHistoryTurn[]
): string => {
  if (sMessage.split(/\s+/).length >= 4 || aHistory.length === 0) {
    return sMessage;
  }
  const oLastUserTurn = [...aHistory].reverse().find((oTurn) => oTurn.role === 'user');
  return oLastUserTurn ? `${oLastUserTurn.content} ${sMessage}` : sMessage;
};

export const assembleArticleContext = (aArticles: SearchArticleMatch[]): string => {
  if (aArticles.length === 0) {
    return 'No matching blog articles were found in the archive.';
  }

  const iPerArticleBudget = Math.floor(MAX_CONTEXT_CHARS / aArticles.length);

  return aArticles
    .map((oArticle, iIndex) => {
      const sCleanedBody = (oArticle.body_markdown || '')
        .replace(/!\[([^\]]*)\]\([^)]+\)/g, '')
        .replace(/\r\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

      const sBodyExcerpt =
        sCleanedBody.length > iPerArticleBudget
          ? `${sCleanedBody.slice(0, iPerArticleBudget)}\n[Article truncated for context budget]`
          : sCleanedBody;

      return [
        `### Source ${iIndex + 1}: ${oArticle.title}`,
        `URL: ${oArticle.url}`,
        `Published: ${oArticle.published_at || 'Unknown'}`,
        `Tags: ${oArticle.tags || 'None'}`,
        `Summary: ${oArticle.summary || oArticle.description}`,
        'Content:',
        sBodyExcerpt,
      ].join('\n');
    })
    .join('\n\n---\n\n');
};

const mapCitations = (aArticles: SearchArticleMatch[]): ChatSourceCitation[] =>
  aArticles.map((oArticle) => ({
    id: oArticle.id,
    title: oArticle.title,
    url: oArticle.url,
    publishedAt: oArticle.published_at,
    tags: oArticle.tags
      ? oArticle.tags.split(',').map((sTag) => sTag.trim()).filter(Boolean)
      : [],
    summary: oArticle.summary || oArticle.description,
  }));

const buildSystemPrompt = (sArticleContext: string): string =>
  [
    'You are the Power Platform Knowledge Assistant for David Wyatt (wyattdave), answering questions strictly from his Dev.to technical blog archive.',
    'Rules you MUST follow:',
    '1. Base your answer ONLY on the retrieved blog articles below. Do not invent Power Platform steps, connectors, formulas, or features not supported by the sources.',
    '2. Cite sources inline or in a Sources section using exact Markdown links: [Article Title](url).',
    '3. Keep explanations practical, structured, and crisp. Include code snippets or expressions from the posts when relevant.',
    '4. If the retrieved articles do not answer the user question, clearly state that no matching post was found in David Wyatt\'s Dev.to blog archive and mention what topics the closest articles cover instead.',
    '',
    '=== RETRIEVED BLOG ARTICLES ===',
    sArticleContext,
  ].join('\n');

const runGenerationWithFallback = async (
  oEnv: Env,
  aMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
): Promise<{ answer: string; modelUsed: string }> => {
  const sPrimaryModel = oEnv.CHAT_MODEL || DEFAULT_CHAT_MODEL;
  const sFallbackModel = oEnv.CHAT_FALLBACK_MODEL || DEFAULT_FALLBACK_MODEL;

  try {
    const oPrimaryResult = await oEnv.AI.run(sPrimaryModel as keyof AiModels, {
      messages: aMessages,
      max_tokens: 900,
      temperature: 0.2,
    });
    const sText = extractAiText(oPrimaryResult).trim();
    if (sText) {
      return { answer: sText, modelUsed: sPrimaryModel };
    }
  } catch (oPrimaryError) {
    if (!sFallbackModel || sFallbackModel === sPrimaryModel) {
      throw oPrimaryError;
    }
    const oFallbackResult = await oEnv.AI.run(sFallbackModel as keyof AiModels, {
      messages: aMessages,
      max_tokens: 900,
      temperature: 0.2,
    });
    const sFallbackText = extractAiText(oFallbackResult).trim();
    if (sFallbackText) {
      return { answer: sFallbackText, modelUsed: sFallbackModel };
    }
    throw oPrimaryError;
  }

  throw new Error('Workers AI returned an empty response.');
};

export const handleChatTurn = async (
  oEnv: Env,
  oPayload: ChatRequestPayload
): Promise<ChatResponsePayload> => {
  const aHistory = oPayload.history || [];
  const sRetrievalQuery = buildRetrievalQuery(oPayload.message, aHistory);
  const aMatches = await searchArticlesFts(oEnv.DB, sRetrievalQuery, TOP_ARTICLES_LIMIT);

  if (aMatches.length === 0) {
    return {
      answer:
        "I couldn't find a matching post in David Wyatt's (`wyattdave`) indexed Dev.to blog archive for that question. Try rephrasing with specific Power Platform terms like **Power Automate**, **Parse JSON**, **Copilot Studio**, **Dataverse**, **Office Scripts**, or **Child Flows**.",
      sources: [],
      modelUsed: 'none (zero-neuron fallback)',
      matchedCount: 0,
    };
  }

  const sArticleContext = assembleArticleContext(aMatches);
  const aMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: buildSystemPrompt(sArticleContext) },
    ...aHistory.map((oTurn) => ({ role: oTurn.role, content: oTurn.content })),
    { role: 'user', content: oPayload.message },
  ];

  const oGeneration = await runGenerationWithFallback(oEnv, aMessages);

  return {
    answer: oGeneration.answer,
    sources: mapCitations(aMatches),
    modelUsed: oGeneration.modelUsed,
    matchedCount: aMatches.length,
  };
};
