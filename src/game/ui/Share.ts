/**
 * Share helper adapted from SOTKI build assets (`share-BoDj8q0f.js`).
 * Uses Web Share API when available, falls back to clipboard copy.
 */

export interface ShareOptions {
  title?: string;
  text: string;
  url?: string;
  onCopied?: (text: string) => void;
  onShared?: () => void;
  onError?: (err: unknown) => void;
}

export async function shareText(opts: ShareOptions): Promise<boolean> {
  const title = opts.title || 'CHIPS';
  const url = opts.url || (typeof location !== 'undefined' ? location.href : '');
  const text = opts.text || '';
  try {
    if (typeof navigator !== 'undefined' && typeof (navigator as any).share === 'function') {
      await (navigator as any).share({ title, text, url });
      opts.onShared?.();
      return true;
    }
    const payload = [text, url].filter(Boolean).join('\n');
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(payload);
      opts.onCopied?.(payload);
      return true;
    }
    // Last resort
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = payload;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      opts.onCopied?.(payload);
      return true;
    }
    return false;
  } catch (err) {
    opts.onError?.(err);
    return false;
  }
}
