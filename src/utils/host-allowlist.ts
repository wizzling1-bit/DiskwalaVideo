import { APP_CONFIG } from './config';

export type SupportedProvider = 'terabox' | 'diskwala' | 'flezen';

export interface ValidationResult {
  isValid: boolean;
  provider: SupportedProvider | null;
  error?: string;
  cleanUrl?: string;
}

/**
 * Validates a user-submitted URL against the approved host allowlist.
 * Supports TeraBox domains, Diskwala, and Flezen.
 * Ensures strict security against lookalike domains, non-HTTP(S) schemes, and SSRF attacks.
 */
export function validateSourceUrl(inputUrl: string): ValidationResult {
  if (!inputUrl || typeof inputUrl !== 'string') {
    return {
      isValid: false,
      provider: null,
      error: 'Please enter or paste a valid link.'
    };
  }

  // 1. Clean up surrounding quotes, brackets, and whitespace
  let cleaned = inputUrl.trim().replace(/^["'`<(\[]+|["'`>)\]]+$/g, '');
  if (!cleaned) {
    return {
      isValid: false,
      provider: null,
      error: 'Please enter or paste a valid link.'
    };
  }

  // 2. Auto-extract URL if user pasted message containing text (e.g. from Telegram/WhatsApp)
  const urlMatch = cleaned.match(/https?:\/\/[^\s"'`<>]+/i) || cleaned.match(/(?:www\.)?[a-zA-Z0-9-]+\.[a-zA-Z]{2,}(?:\/[^\s"'`<>]*)?/i);
  if (urlMatch) {
    cleaned = urlMatch[0];
  }

  let parsed: URL;
  try {
    // Add https:// if user omitted protocol for convenience
    const formatted = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    parsed = new URL(formatted);
  } catch {
    return {
      isValid: false,
      provider: null,
      error: 'Invalid URL format. Please provide a full link starting with http:// or https://'
    };
  }

  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    return {
      isValid: false,
      provider: null,
      error: 'Only HTTP and HTTPS links are supported.'
    };
  }

  const hostname = parsed.hostname.toLowerCase();

  const allowedDomains = APP_CONFIG.supportedHosts.filter((domain) => !domain.startsWith('www.'));
  const matchesDomain = (domain: string) => hostname === domain || hostname.endsWith(`.${domain}`);
  if (!allowedDomains.some(matchesDomain)) {
    return {
      isValid: false,
      provider: null,
      error: 'Unsupported host. Supported links: Terabox, Diskwala, or Flezen.'
    };
  }

  let provider: SupportedProvider = 'terabox';
  if (matchesDomain('diskwala.com')) provider = 'diskwala';
  else if (matchesDomain('flezen.com')) provider = 'flezen';

  return {
    isValid: true,
    provider,
    cleanUrl: parsed.toString()
  };
}
