import { expect, test } from "@playwright/test";
import { mintTestSession } from "./support/session.ts";
import { getDsnKey } from "../contract/support/dsn-key.ts";

// spec.md User Story 1 (live tail) and User Story 2 (search), end to end through the actual UI —
// Playwright's native WebSocket support (research.md §10, specs/004-structured-logs:
// page.waitForEvent('websocket')) rather than a separate raw-WebSocket test client.

function buildLogEnvelope(eventId: string, records: Record<string, unknown>[]): string {
  const payload = JSON.stringify({ items: records });
  const payloadBytes = new TextEncoder().encode(payload).length;
  const envelopeHeader = JSON.stringify({ event_id: eventId });
  const itemHeader = JSON.stringify({
    type: "log",
    item_count: records.length,
    content_type: "application/vnd.sentry.items.log+json",
    length: payloadBytes,
  });
  return [envelopeHeader, itemHeader, payload].join("\n");
}

test("live tail shows a log line within moments of it being emitted", async ({ browser, request, baseURL }) => {
  const dsnKey = await getDsnKey();
  const token = await mintTestSession({
    sub: "e2e-live-tail",
    email: "live-tail@example.com",
    role: "member",
  });
  const context = await browser.newContext();
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.goto("/");

  // Registered BEFORE the click that triggers LogsScreen to mount and open its WebSocket — the
  // connection can open synchronously within the same tick as the click, so listening only after
  // the click risks missing the event entirely (confirmed live: this exact ordering timed out).
  const wsPromise = page.waitForEvent("websocket", (ws) => ws.url().includes("/live-tail"));
  await page.getByText("Logs", { exact: true }).click();
  await expect(page.getByText("Live tail")).toBeVisible();
  const ws = await wsPromise;

  const uniqueBody = `live-tail-line-${crypto.randomUUID().slice(0, 8)}`;
  const framePromise = ws.waitForEvent("framereceived", {
    predicate: (frame) => {
      const text = typeof frame.payload === "string" ? frame.payload : "";
      return text.includes(uniqueBody);
    },
    timeout: 15_000,
  });

  const body = buildLogEnvelope(crypto.randomUUID(), [
    { timestamp: Date.now() / 1000, level: "info", body: uniqueBody },
  ]);
  const ingest = await request.post(`/api/1/envelope?sentry_key=${dsnKey}&sentry_version=7`, {
    data: body,
  });
  expect(ingest.status()).toBe(200);

  await framePromise;
  await expect(page.getByText(uniqueBody)).toBeVisible();

  await context.close();
});

// T044 (specs/004-structured-logs convergence): a client retry of the same envelope submission —
// or Cloudflare Queues' at-least-once redelivery of the same message — must not show its lines
// twice in live tail, mirroring the durable-storage-side dedup covered by
// tests/contract/log-ingest.spec.ts's "does not duplicate search results" test.
test("a retried envelope submission (same header event_id) does not broadcast its log line to live tail twice", async ({ browser, request, baseURL }) => {
  const dsnKey = await getDsnKey();
  const token = await mintTestSession({
    sub: "e2e-live-tail-dedup",
    email: "live-tail-dedup@example.com",
    role: "member",
  });
  const context = await browser.newContext();
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.goto("/");

  const wsPromise = page.waitForEvent("websocket", (ws) => ws.url().includes("/live-tail"));
  await page.getByText("Logs", { exact: true }).click();
  await expect(page.getByText("Live tail")).toBeVisible();
  const ws = await wsPromise;

  const uniqueBody = `live-tail-dedup-${crypto.randomUUID().slice(0, 8)}`;
  let matchingFrames = 0;
  ws.on("framereceived", (frame) => {
    const text = typeof frame.payload === "string" ? frame.payload : "";
    if (text.includes(uniqueBody)) matchingFrames++;
  });

  const eventId = crypto.randomUUID();
  const body = buildLogEnvelope(eventId, [
    { timestamp: Date.now() / 1000, level: "info", body: uniqueBody },
  ]);
  const url = `/api/1/envelope?sentry_key=${dsnKey}&sentry_version=7`;

  const first = await request.post(url, { data: body });
  expect(first.status()).toBe(200);
  await expect(page.getByText(uniqueBody)).toBeVisible();

  // The retry is recognized by the log_batches row that the queue consumer writes, and the queue
  // holds a batch for up to 5 seconds (cloudflare.config.ts's maxBatchTimeout), so wait for the line to
  // become searchable.
  await expect.poll(async () => {
    const res = await context.request.get(`/api/internal/v1/logs/search?q=${uniqueBody}`);
    return (await res.json()).lines?.length ?? 0;
  }, { timeout: 20_000 }).toBe(1);

  // Retry the IDENTICAL envelope (same header event_id) — simulates a client retry or Cloudflare
  // Queues' at-least-once redelivery of the same submission.
  const second = await request.post(url, { data: body });
  expect(second.status()).toBe(200); // still accepted, just a no-op on the duplicate submission

  await page.waitForTimeout(3000); // let a redundant broadcast arrive, if any
  expect(matchingFrames).toBe(1); // not 2 — the retried submission's broadcast was suppressed

  await context.close();
});

test("search finds ingested log lines by text and level, and cross-links to a trace", async ({ browser, request, baseURL }) => {
  const dsnKey = await getDsnKey();
  const traceId = crypto.randomUUID().replace(/-/g, "");
  const rootSpanId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const uniqueWord = `searchable-${crypto.randomUUID().slice(0, 8)}`;
  const opName = `e2e-logs-trace-${traceId.slice(0, 8)}`;

  const logBody = buildLogEnvelope(crypto.randomUUID(), [
    { timestamp: Date.now() / 1000, trace_id: traceId, level: "info", body: uniqueWord },
  ]);
  const logIngest = await request.post(`/api/1/envelope?sentry_key=${dsnKey}&sentry_version=7`, {
    data: logBody,
  });
  expect(logIngest.status()).toBe(200);

  const startTimestamp = Date.now() / 1000 - 5;
  const txnPayload = JSON.stringify({
    event_id: crypto.randomUUID(),
    type: "transaction",
    start_timestamp: startTimestamp,
    timestamp: startTimestamp + 0.5,
    transaction_info: { transaction: opName },
    contexts: { trace: { trace_id: traceId, span_id: rootSpanId, op: "http.server" } },
    spans: [],
  });
  const txnBytes = new TextEncoder().encode(txnPayload).length;
  const txnEnvelope = [
    JSON.stringify({ event_id: crypto.randomUUID() }),
    JSON.stringify({ type: "transaction", length: txnBytes }),
    txnPayload,
  ].join("\n");
  const txnIngest = await request.post(`/api/1/envelope?sentry_key=${dsnKey}&sentry_version=7`, {
    data: txnEnvelope,
  });
  expect(txnIngest.status()).toBe(200);

  // Bounded wait for both queue consumers' async writes (research.md §9/§10).
  await new Promise((resolve) => setTimeout(resolve, 7000));

  const token = await mintTestSession({
    sub: "e2e-logs-search",
    email: "logs-search@example.com",
    role: "member",
  });
  const context = await browser.newContext();
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.goto("/");

  await page.getByText("Logs", { exact: true }).click();
  await page.getByText("Search", { exact: true }).click();
  await page.getByPlaceholder("Search log content…").fill(uniqueWord);
  await page.getByRole("search").getByRole("button", { name: "Search" }).click();
  await expect(page.getByText(uniqueWord)).toBeVisible();

  await page.getByText("View trace →").click();
  await expect(page.getByRole("heading", { name: opName })).toBeVisible();
  await expect(page.getByText("Logs during this trace")).toBeVisible();
  await expect(page.getByText(uniqueWord)).toBeVisible();

  await context.close();
});

// Regression test for issue #67: the search toolbar row (input/level-select/Search button) was a
// plain `display: flex` with no wrapping, so at narrow viewport widths it overflowed sideways
// instead of wrapping — and the app shell's content pane had no `overflowX` containment either, so
// the overflow propagated all the way out to a page-level horizontal scrollbar with the Search
// button partially cut off past the viewport's right edge. Reproduces the issue's exact 616×743
// repro viewport.
test("the Search toolbar wraps instead of overflowing at a narrow viewport, and the Search button stays reachable", async ({ browser, baseURL }) => {
  const token = await mintTestSession({
    sub: "e2e-logs-search-narrow",
    email: "logs-search-narrow@example.com",
    role: "member",
  });
  const context = await browser.newContext();
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.setViewportSize({ width: 616, height: 743 });
  await page.goto("/");

  await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByText("Logs", { exact: true }).click();
  await page.getByText("Search", { exact: true }).click();

  const searchButton = page.getByRole("search").getByRole("button", { name: "Search" });
  await expect(searchButton).toBeVisible();

  // No page-level horizontal scroll — the toolbar row must wrap/clip locally, not push the whole
  // document wider than the viewport.
  const overflowsHorizontally = await page.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth
  );
  expect(overflowsHorizontally).toBe(false);

  // The Search button must be fully within the viewport's width, not just "visible" while
  // partially clipped past the right edge.
  const box = await searchButton.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x + box!.width).toBeLessThanOrEqual(616);

  // And it must actually be clickable at this viewport, not just present in the DOM.
  await searchButton.click();

  await context.close();
});
