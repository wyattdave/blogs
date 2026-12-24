import { resolveGeminiApiKey } from './ai';
import { handleChatTurn, validateChatPayload } from './chat';
import { getArchiveStats } from './search';
import { runBlogSync } from './sync';
import type { Env } from './types';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const createJsonResponse = (oPayload: unknown, iStatus = 200): Response =>
  new Response(JSON.stringify(oPayload, null, 2), {
    status: iStatus,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });

const isAuthorizedAdmin = (oRequest: Request, oEnv: Env): boolean => {
  const sExpectedSecret = oEnv.ADMIN_SECRET?.trim();
  if (!sExpectedSecret) {
    return false;
  }
  const sAuthHeader = oRequest.headers.get('Authorization') || '';
  if (!sAuthHeader.startsWith('Bearer ')) {
    return false;
  }
  const sProvided = sAuthHeader.slice('Bearer '.length).trim();
  return sProvided.length > 0 && sProvided === sExpectedSecret;
};

const isQuotaError = (oError: unknown): boolean => {
  const sMsg = oError instanceof Error ? oError.message.toLowerCase() : String(oError).toLowerCase();
  return sMsg.includes('quota') || sMsg.includes('neuron') || sMsg.includes('429') || sMsg.includes('limit');
};

export default {
  async fetch(oRequest: Request, oEnv: Env): Promise<Response> {
    const oUrl = new URL(oRequest.url);
    const sPath = oUrl.pathname;
    const sMethod = oRequest.method.toUpperCase();

    if (sMethod === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (sMethod === 'GET' && sPath === '/api/health') {
      const sGeminiKey = await resolveGeminiApiKey(oEnv);
      return createJsonResponse({
        status: 'ok',
        service: 'wyattdave-blog-chatbot',
        primaryProvider: sGeminiKey ? 'google-helium' : 'cloudflare-workers-ai',
        fallbackProvider: 'cloudflare-workers-ai',
        timestamp: new Date().toISOString(),
      });
    }

    if (sMethod === 'GET' && sPath === '/api/stats') {
      try {
        const oStats = await getArchiveStats(oEnv.DB);
        return createJsonResponse(oStats);
      } catch (oError) {
        const sMessage = oError instanceof Error ? oError.message : 'Unable to read archive stats.';
        return createJsonResponse({ error: sMessage }, 500);
      }
    }

    if (sMethod === 'POST' && sPath === '/api/chat') {
      try {
        const oRawBody = await oRequest.json().catch(() => null);
        const oPayload = validateChatPayload(oRawBody);
        const key = oRequest.headers.get('CF-Connecting-IP') || 'unknown-client';
        if (!(await oEnv.CHAT_RATE_LIMIT.limit({ key })).success) {
          return createJsonResponse({ error: 'Too many questions. Try again in a minute.' }, 429);
        }
        const oChatResponse = await handleChatTurn(oEnv, oPayload);
        return createJsonResponse(oChatResponse, 200);
      } catch (oError) {
        if (isQuotaError(oError)) {
          return createJsonResponse(
            {
              error:
                'Both Google Gemini Helium and Cloudflare Workers AI free-tier quotas have been reached. Please try again later or use the local @wyattdave/blogs CLI.',
            },
            429
          );
        }
        const sMessage = oError instanceof Error ? oError.message : 'Invalid chat request.';
        const iStatus = sMessage.startsWith('Field ') || sMessage.startsWith('Request body') ? 400 : 500;
        if (iStatus === 400) return createJsonResponse({ error: sMessage }, 400);
        console.error('Chat request failed:', oError);
        return createJsonResponse({ error: 'Archive chat is temporarily unavailable.' }, 500);
      }
    }

    if (sMethod === 'POST' && sPath === '/api/sync') {
      if (!oEnv.ADMIN_SECRET) {
        return createJsonResponse(
          { error: 'ADMIN_SECRET is not configured on this Worker.' },
          503
        );
      }
      if (!isAuthorizedAdmin(oRequest, oEnv)) {
        return createJsonResponse({ error: 'Unauthorized.' }, 401);
      }

      try {
        const sLimitParam = oUrl.searchParams.get('limit');
        const iLimitOverride = sLimitParam ? Number.parseInt(sLimitParam, 10) : undefined;
        const oSyncResult = await runBlogSync(oEnv, iLimitOverride);
        return createJsonResponse(oSyncResult, 200);
      } catch (oError) {
        const sMessage = oError instanceof Error ? oError.message : 'Sync failed.';
        return createJsonResponse({ error: sMessage }, 500);
      }
    }

    if (sPath.startsWith('/api/')) {
      return createJsonResponse({ error: 'Not found.' }, 404);
    }

    // Serve static Web UI (worker/public/index.html, worker/public/dev.to.png)
    if (oEnv.ASSETS) {
      return oEnv.ASSETS.fetch(oRequest);
    }

    return createJsonResponse({ error: 'Static assets binding not configured.' }, 404);
  },

  async scheduled(_oController: ScheduledController, oEnv: Env, oContext: ExecutionContext): Promise<void> {
    oContext.waitUntil(
      runBlogSync(oEnv).catch((oError) => {
        console.error('Scheduled wyattdave blog sync failed:', oError);
      })
    );
  },
};
