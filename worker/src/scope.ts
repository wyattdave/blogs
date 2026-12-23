const AUTHOR_PATH = '/wyattdave/';
export const ARCHIVE_AUTHOR = 'wyattdave';

const PRODUCTS = [
  'power platform', 'power automate', 'power apps', 'power app', 'power pages',
  'power bi', 'power fx', 'copilot studio', 'dataverse', 'ai builder', 'code apps',
  'power virtual agents', 'power virtual agent',
];

// Use exact product phrases (including common compact spellings), not "power" or "copilot" alone.
const productPatterns = PRODUCTS.map((product) =>
  new RegExp(`\\b${product.replaceAll(' ', '[\\s_-]*')}\\b`, 'gi')
);

export const hasPlatformTopic = (text: string): boolean =>
  productPatterns.some((pattern) => text.search(pattern) !== -1);

export const stripPlatformTopics = (text: string): string =>
  productPatterns.reduce((remaining, pattern) => remaining.replace(pattern, ' '), text);

export const isArchiveUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.href === value && url.origin === 'https://dev.to' && !url.username &&
      !url.password && !url.search && !url.hash && url.pathname.startsWith(AUTHOR_PATH) &&
      /^[a-z0-9-]+$/.test(url.pathname.slice(AUTHOR_PATH.length));
  } catch {
    return false;
  }
};

export const isPlatformArticle = (article: { url: string; title: string; tags: string }): boolean =>
  isArchiveUrl(article.url) && hasPlatformTopic(`${article.title} ${article.tags}`);
