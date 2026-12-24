import type { Env } from './types';

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiGenerationOptions {
  messages: AiChatMessage[];
  maxTokens: number;
  temperature: number;
  geminiModel?: string;
  geminiThinkingLevel?: string;
  cloudflarePrimaryModel: string;
  cloudflareFallbackModel?: string;
}

export interface AiGenerationResult {
  text: string;
  modelUsed: string;
  providerUsed: 'google-helium' | 'cloudflare-workers-ai';
  fallbackReason?: string;
}

export const DEFAULT_GEMINI_MODEL = 'gemini-helium';
const DEFAULT_GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_GEMINI_THINKING_LEVEL = 'low';
const GEMINI_TIMEOUT_MS = 20000;
const VALID_THINKING_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);

const isSecretsStoreBinding = (oValue: unknown): oValue is SecretsStoreSecret =>
  Boolean(oValue && typeof oValue === 'object' && typeof (oValue as SecretsStoreSecret).get === 'function');

export const resolveGeminiApiKey = async (oEnv: Env): Promise<string | null> => {
  const oSecret = oEnv.GEMINI_API_KEY;
  if (!oSecret) {
    return null;
  }

  try {
    const sRawKey = typeof oSecret === 'string'
      ? oSecret
      : isSecretsStoreBinding(oSecret)
        ? await oSecret.get()
        : '';
    const sTrimmed = (sRawKey || '').trim();
    if (!sTrimmed || sTrimmed.startsWith('REPLACE_WITH_')) {
      return null;
    }
    return sTrimmed;
  } catch (oError) {
    console.warn('Unable to read GEMINI_API_KEY from Secrets Store:', oError);
    return null;
  }
};

export const extractAiText = (oAiResult: unknown): string => {
  if (typeof oAiResult === 'string') {
    return oAiResult;
  }
  if (oAiResult && typeof oAiResult === 'object') {
    const oRecord = oAiResult as Record<string, unknown>;
    if (typeof oRecord.response === 'string') {
      return oRecord.response;
    }
    const aChoices = oRecord.choices as Array<{ message?: { content?: string } }> | undefined;
    if (Array.isArray(aChoices) && typeof aChoices[0]?.message?.content === 'string') {
      return aChoices[0].message.content;
    }
  }
  return '';
};

export const extractGeminiText = (oPayload: unknown): string => {
  if (!oPayload || typeof oPayload !== 'object') {
    return '';
  }

  const oRecord = oPayload as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: unknown; thought?: unknown }>;
      };
    }>;
  };

  const aParts = oRecord.candidates?.[0]?.content?.parts;
  if (!Array.isArray(aParts)) {
    return '';
  }

  return aParts
    .filter((oPart) => oPart && typeof oPart.text === 'string' && oPart.thought !== true)
    .map((oPart) => oPart.text as string)
    .join('')
    .trim();
};

export const buildGeminiGenerateContentBody = (
  aMessages: AiChatMessage[],
  iMaxOutputTokens: number,
  sThinkingLevel: string
): Record<string, unknown> => {
  const aSystemParts: string[] = [];
  const aContents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

  aMessages.forEach((oMessage) => {
    const sText = oMessage.content.trim();
    if (!sText) {
      return;
    }
    if (oMessage.role === 'system') {
      aSystemParts.push(sText);
      return;
    }
    aContents.push({
      role: oMessage.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: sText }],
    });
  });

  const sNormalizedThinking = VALID_THINKING_LEVELS.has(sThinkingLevel.toLowerCase())
    ? sThinkingLevel.toLowerCase()
    : DEFAULT_GEMINI_THINKING_LEVEL;

  const oBody: Record<string, unknown> = {
    contents: aContents,
    generationConfig: {
      maxOutputTokens: iMaxOutputTokens,
      thinkingConfig: {
        thinkingLevel: sNormalizedThinking,
      },
    },
  };

  if (aSystemParts.length > 0) {
    oBody.systemInstruction = {
      parts: [{ text: aSystemParts.join('\n\n') }],
    };
  }

  return oBody;
};

const callGeminiHelium = async (
  oEnv: Env,
  sApiKey: string,
  sModel: string,
  aMessages: AiChatMessage[],
  iMaxTokens: number,
  sThinkingLevel: string
): Promise<string> => {
  const sBaseUrl = (oEnv.GEMINI_API_BASE_URL || DEFAULT_GEMINI_API_BASE_URL).replace(/\/+$/, '');
  const sEndpoint = `${sBaseUrl}/models/${encodeURIComponent(sModel)}:generateContent`;

  // Give thinking models headroom so thought tokens do not starve the visible answer.
  const iGeminiMaxTokens = Math.max(iMaxTokens * 2, 2048);
  const oRequestBody = buildGeminiGenerateContentBody(aMessages, iGeminiMaxTokens, sThinkingLevel);

  const oController = new AbortController();
  const iTimerId = setTimeout(() => oController.abort(), GEMINI_TIMEOUT_MS);

  try {
    const oResponse = await fetch(sEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': sApiKey,
      },
      body: JSON.stringify(oRequestBody),
      signal: oController.signal,
    });

    if (!oResponse.ok) {
      const sErrorBody = await oResponse.text().catch(() => '');
      const sDetail = sErrorBody.slice(0, 240).replace(/\s+/g, ' ').trim();
      throw new Error(
        `Gemini API (${sModel}) returned HTTP ${oResponse.status}${sDetail ? `: ${sDetail}` : ''}`
      );
    }

    const oData = (await oResponse.json()) as unknown;
    const sText = extractGeminiText(oData);
    if (!sText) {
      throw new Error(`Gemini API (${sModel}) returned an empty response.`);
    }
    return sText;
  } finally {
    clearTimeout(iTimerId);
  }
};

const callCloudflareWorkersAi = async (
  oEnv: Env,
  sPrimaryModel: string,
  sFallbackModel: string | undefined,
  aMessages: AiChatMessage[],
  iMaxTokens: number,
  iTemperature: number
): Promise<{ text: string; modelUsed: string }> => {
  try {
    const oPrimaryResult = await oEnv.AI.run(sPrimaryModel as keyof AiModels, {
      messages: aMessages,
      max_tokens: iMaxTokens,
      temperature: iTemperature,
    });
    const sText = extractAiText(oPrimaryResult).trim();
    if (sText) {
      return { text: sText, modelUsed: sPrimaryModel };
    }
    throw new Error(`Workers AI (${sPrimaryModel}) returned an empty response.`);
  } catch (oPrimaryError) {
    if (!sFallbackModel || sFallbackModel === sPrimaryModel) {
      throw oPrimaryError;
    }
    const oFallbackResult = await oEnv.AI.run(sFallbackModel as keyof AiModels, {
      messages: aMessages,
      max_tokens: iMaxTokens,
      temperature: iTemperature,
    });
    const sFallbackText = extractAiText(oFallbackResult).trim();
    if (sFallbackText) {
      return { text: sFallbackText, modelUsed: sFallbackModel };
    }
    throw oPrimaryError;
  }
};

export const generateWithHeliumFallback = async (
  oEnv: Env,
  oOptions: AiGenerationOptions
): Promise<AiGenerationResult> => {
  const sGeminiModel = oOptions.geminiModel || oEnv.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  const sThinkingLevel =
    oOptions.geminiThinkingLevel || oEnv.GEMINI_THINKING_LEVEL || DEFAULT_GEMINI_THINKING_LEVEL;

  let sFallbackReason: string | undefined;
  const sGeminiKey = await resolveGeminiApiKey(oEnv);

  if (sGeminiKey) {
    try {
      const sText = await callGeminiHelium(
        oEnv,
        sGeminiKey,
        sGeminiModel,
        oOptions.messages,
        oOptions.maxTokens,
        sThinkingLevel
      );
      return {
        text: sText,
        modelUsed: sGeminiModel,
        providerUsed: 'google-helium',
      };
    } catch (oGeminiError) {
      sFallbackReason =
        oGeminiError instanceof Error ? oGeminiError.message : String(oGeminiError);
      console.warn(
        `Google Gemini Helium (${sGeminiModel}) failed; falling back to Cloudflare Workers AI:`,
        sFallbackReason
      );
    }
  }

  const oCloudflareResult = await callCloudflareWorkersAi(
    oEnv,
    oOptions.cloudflarePrimaryModel,
    oOptions.cloudflareFallbackModel,
    oOptions.messages,
    oOptions.maxTokens,
    oOptions.temperature
  );

  return {
    text: oCloudflareResult.text,
    modelUsed: oCloudflareResult.modelUsed,
    providerUsed: 'cloudflare-workers-ai',
    ...(sFallbackReason ? { fallbackReason: sFallbackReason } : {}),
  };
};
