import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { changedSinceLastView, checkPdfChanged, lastSpot, readingSpot, rememberView, scaleAfterUpdate, spotTop, versionVerdict } from "./pdf-update.ts";

const known = { etag: '"5f2-18c0"', lastModified: "Thu, 10 Dec 2026 10:00:00 GMT" };

function fakeFetch(status: number, headers: Record<string, string> = {}, seen: RequestInit[] = []): typeof fetch {
  return (async (_url: string, init: RequestInit) => {
    seen.push(init);
    return new Response(status === 304 ? null : status === 206 ? "%" : "x", { status, headers });
  }) as unknown as typeof fetch;
}

describe("versionVerdict", () => {
  it("304 means the file is unchanged", () => {
    assert.equal(versionVerdict(known, { status: 304, etag: null, lastModified: null }), "same");
  });
  it("a different ETag means changed; the same ETag, also weakened by compression, means unchanged", () => {
    assert.equal(versionVerdict(known, { status: 206, etag: '"5f3-18c1"', lastModified: null }), "changed");
    assert.equal(versionVerdict(known, { status: 200, etag: 'W/"5f2-18c0"', lastModified: null }), "same");
  });
  it("falls back to Last-Modified when there is no ETag", () => {
    const onlyDate = { etag: null, lastModified: known.lastModified };
    assert.equal(versionVerdict(onlyDate, { status: 206, etag: null, lastModified: known.lastModified }), "same");
    assert.equal(
      versionVerdict(onlyDate, { status: 206, etag: null, lastModified: "Thu, 10 Dec 2026 10:05:00 GMT" }),
      "changed",
    );
  });
  it("deleted, mid-write or failing files are never reported as changed", () => {
    for (const status of [404, 409, 500, 503]) {
      assert.equal(versionVerdict(known, { status, etag: '"other"', lastModified: null }), "unknown");
    }
    assert.equal(versionVerdict(known, { status: 206, etag: null, lastModified: null }), "unknown");
  });
});

describe("checkPdfChanged", () => {
  it("asks for one byte with the loaded ETag, never the whole file", async () => {
    const seen: RequestInit[] = [];
    const verdict = await checkPdfChanged("/f.pdf", known, new AbortController().signal, fakeFetch(304, {}, seen));
    assert.equal(verdict, "same");
    const headers = seen[0]!.headers as Record<string, string>;
    assert.equal(headers.range, "bytes=0-0");
    assert.equal(headers["if-none-match"], known.etag);
    assert.equal(seen[0]!.cache, "no-store");
  });
  it("reports a new ETag as changed", async () => {
    const verdict = await checkPdfChanged(
      "/f.pdf",
      known,
      new AbortController().signal,
      fakeFetch(206, { etag: '"600-18c9"', "content-range": "bytes 0-0/1536" }),
    );
    assert.equal(verdict, "changed");
  });
  it("a deleted file or a network error is unknown, not changed", async () => {
    assert.equal(await checkPdfChanged("/f.pdf", known, new AbortController().signal, fakeFetch(404)), "unknown");
    const failing = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    assert.equal(await checkPdfChanged("/f.pdf", known, new AbortController().signal, failing), "unknown");
  });
  it("does not ask at all without validators", async () => {
    const seen: RequestInit[] = [];
    const verdict = await checkPdfChanged(
      "/f.pdf",
      { etag: null, lastModified: null },
      new AbortController().signal,
      fakeFetch(206, {}, seen),
    );
    assert.equal(verdict, "unknown");
    assert.equal(seen.length, 0);
  });
});

describe("reading position across an update", () => {
  // Three 1000px pages with 16px gaps.
  const pages = [0, 1016, 2032].map((top) => ({ top, height: 1000 }));

  it("keeps the page and the place on it", () => {
    const spot = readingSpot(pages, 1016 + 250);
    assert.deepEqual(spot, { page: 2, fraction: 0.25 });
    assert.equal(spotTop(pages, spot), 1016 + 250);
  });
  it("maps to the same page when the new pages have another size", () => {
    const spot = readingSpot(pages, 2032 + 500);
    const bigger = [0, 1216, 2432].map((top) => ({ top, height: 1200 }));
    assert.equal(spotTop(bigger, spot), 2432 + 600);
  });
  it("goes to the last page when the new document is shorter", () => {
    const spot = readingSpot(pages, 2032 + 500);
    assert.equal(spotTop(pages.slice(0, 2), spot), 1016);
  });
  it("keeps the view still when it is in the padding above the first page", () => {
    const padded = pages.map((page) => ({ ...page, top: page.top + 16 }));
    assert.equal(spotTop(padded, readingSpot(padded, 0)), 0);
    assert.equal(spotTop(padded, readingSpot(padded, 1020)), 1020);
  });
  it("handles the top of the document and an empty one", () => {
    assert.deepEqual(readingSpot(pages, 0), { page: 1, fraction: 0 });
    assert.deepEqual(readingSpot([], 300), { page: 1, fraction: 0 });
    assert.equal(spotTop([], { page: 3, fraction: 0.5 }), 0);
  });
});

describe("returning to a PDF", () => {
  it("knows the place and whether the file changed meanwhile", () => {
    assert.equal(lastSpot("/a.pdf"), null);
    assert.equal(changedSinceLastView("/a.pdf", known), false);
    rememberView("/a.pdf", known, { page: 3, fraction: 0.2 });
    assert.deepEqual(lastSpot("/a.pdf"), { page: 3, fraction: 0.2 });
    assert.equal(changedSinceLastView("/a.pdf", { ...known, etag: 'W/"5f2-18c0"' }), false);
    assert.equal(changedSinceLastView("/a.pdf", { ...known, etag: '"5f3-18c1"' }), true);
    assert.equal(changedSinceLastView("/b.pdf", known), false);
  });
});

describe("scaleAfterUpdate", () => {
  it("keeps a manual zoom", () => {
    assert.equal(scaleAfterUpdate(1.5, 0.8, 0.8), 1.5);
    assert.equal(scaleAfterUpdate(1.5, 0.8, 0.6), 1.5);
  });
  it("keeps fit width fit for the new pages", () => {
    assert.equal(scaleAfterUpdate(0.8, 0.8, 0.8), 0.8);
    assert.equal(scaleAfterUpdate(0.8, 0.8, 0.6), 0.6);
  });
});
