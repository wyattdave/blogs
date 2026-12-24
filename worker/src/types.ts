export interface Env {
  AI: Ai;
  DB: D1Database;
  ASSETS?: Fetcher;
  ADMIN_SECRET?: string;
  GEMINI_API_KEY?: SecretsStoreSecret | string;
  GEMINI_MODEL?: string;
  GEMINI_PRE_PROMPT_MODEL?: string;
  GEMINI_INDEX_MODEL?: string;
  GEMINI_THINKING_LEVEL?: string;
  GEMINI_API_BASE_URL?: string;
  DEVTO_USER_AGENT?: string;
  SYNC_BATCH_LIMIT?: string;
  CHAT_MODEL?: string;
  CHAT_FALLBACK_MODEL?: string;
  INDEX_MODEL?: string;
  CHAT_RATE_LIMIT: RateLimit;
}

export interface DevToArticleSummary {
  id: number;
  title: string;
  description: string;
  url: string;
  slug: string;
  tag_list: string[] | string;
  published_timestamp: string;
  edited_at: string | null;
  user?: { username: string };
}

export interface DevToArticleDetail extends DevToArticleSummary {
  body_markdown: string;
  tags?: string[] | string;
}

export interface StoredArticle {
  id: number;
  title: string;
  slug: string;
  url: string;
  description: string;
  tags: string;
  published_at: string;
  edited_at: string | null;
  summary: string;
  keywords: string;
  body_markdown: string;
  indexed_at: string;
}

export interface SearchArticleMatch extends StoredArticle {
  rank: number;
}

export interface ChatHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatRequestPayload {
  message: string;
  history?: ChatHistoryTurn[];
}

export interface ChatSourceCitation {
  id: number;
  title: string;
  url: string;
  publishedAt: string;
  tags: string[];
  summary: string;
}

export interface SyncRunResult {
  totalRemote: number;
  totalStoredBefore: number;
  pendingCount: number;
  processedCount: number;
  remainingCount: number;
  indexedIds: number[];
  errors: Array<{ id: number; message: string }>;
}
