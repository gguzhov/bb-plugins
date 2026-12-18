/**
 * "Has the open PDF changed on disk?" and "where was the reader?" for the Update PDF button.
 *
 * The check asks bb's file route with the loaded version's ETag and a one-byte range:
 * an unchanged file answers 304 with no body, a changed one 206 with a single byte.
 * The whole file is never downloaded by a check.
 */
import type { PdfVersion } from "./pdf-loader.ts";

export const CHECK_INTERVAL_MS = 2000;
const CHECK_TIMEOUT_MS = 10_000;

export type Verdict = "changed" | "same" | "unknown";

/** bb weakens ETags when it compresses a response; compare the opaque part only. */
function opaqueTag(tag: string): string {
  return tag.trim().replace(/^W\//u, "");
}

export function versionVerdict(
  known: PdfVersion,
  response: { status: number; etag: string | null; lastModified: string | null },
): Verdict {
  if (response.status === 304) return "same";
  // 404 (deleted), 409 (bb saw the file change mid-read), 5xx: the file is not readable now.
  if (response.status !== 200 && response.status !== 206) return "unknown";
  if (known.etag && response.etag) return opaqueTag(known.etag) === opaqueTag(response.etag) ? "same" : "changed";
  if (known.lastModified && response.lastModified) {
    return known.lastModified === response.lastModified ? "same" : "changed";
  }
  return "unknown";
}

export async function checkPdfChanged(
  url: string,
  known: PdfVersion,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<Verdict> {
  if (!known.etag && !known.lastModified) return "unknown";
  const headers: Record<string, string> = { range: "bytes=0-0" };
  if (known.etag) headers["if-none-match"] = known.etag;
  try {
    const response = await fetchImpl(url, {
      credentials: "same-origin",
      cache: "no-store",
      headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]),
    });
    void response.body?.cancel().catch(() => {});
    return versionVerdict(known, {
      status: response.status,
      etag: response.headers.get("etag"),
      lastModified: response.headers.get("last-modified"),
    });
  } catch {
    return "unknown";
  }
}

/** Reading position: the page at the top of the view and how far into it (up to 1). */
export type ReadingSpot = { page: number; fraction: number };

/**
 * Where the reader left each PDF. bb rebuilds the tab on every chat switch, so without
 * this a PDF that changed meanwhile would open on page 1 with no sign of the change.
 */
const lastViews = new Map<string, { version: PdfVersion; spot: ReadingSpot }>();

export function rememberView(url: string, version: PdfVersion, spot: ReadingSpot): void {
  lastViews.set(url, { version, spot });
}

export function lastSpot(url: string): ReadingSpot | null {
  return lastViews.get(url)?.spot ?? null;
}

/** Whether `version` differs from the one the reader saw last time. */
export function changedSinceLastView(url: string, version: PdfVersion): boolean {
  const last = lastViews.get(url);
  return last !== undefined && versionVerdict(last.version, { status: 200, ...version }) === "changed";
}

/** `pages` are page boxes in scroll-content coordinates, in page order. */
export function readingSpot(pages: { top: number; height: number }[], scrollTop: number): ReadingSpot {
  if (pages.length === 0) return { page: 1, fraction: 0 };
  let index = pages.findIndex((page) => page.top + page.height > scrollTop);
  if (index < 0) index = pages.length - 1;
  const page = pages[index]!;
  // Negative inside the padding or gap above the page, so the restored view does not jump by it.
  const fraction = page.height > 0 ? Math.min(1, (scrollTop - page.top) / page.height) : 0;
  return { page: index + 1, fraction };
}

/** Scroll position for a spot in a (possibly shorter) new document. */
export function spotTop(pages: { top: number; height: number }[], spot: ReadingSpot): number {
  if (pages.length === 0) return 0;
  if (spot.page > pages.length) return pages[pages.length - 1]!.top;
  const page = pages[Math.max(1, spot.page) - 1]!;
  return page.top + spot.fraction * page.height;
}

/** Zoom after an update: "fit width" stays fit for the new pages, any other zoom is kept as is. */
export function scaleAfterUpdate(scale: number, oldFitScale: number, newFitScale: number): number {
  return Math.abs(scale - oldFitScale) < 1e-6 ? newFitScale : scale;
}
