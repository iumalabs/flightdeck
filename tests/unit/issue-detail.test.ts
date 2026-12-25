import { assertEquals } from "@std/assert";
import { shapeEvent } from "../../worker/modules/issues/events.ts";
import type { EventPayload } from "../../worker/modules/ingest/types.ts";

Deno.test("shapeEvent maps the latest exception's stack frames", () => {
  const payload: EventPayload = {
    exception: {
      values: [{
        type: "TypeError",
        value: "boom",
        stacktrace: {
          frames: [
            { filename: "vendor.js", function: "dispatch", in_app: false },
            { filename: "CartSummary.tsx", function: "useCheckout", in_app: true },
          ],
        },
      }],
    },
  };

  const shaped = shapeEvent(payload);
  assertEquals(shaped.stacktrace?.frames?.length, 2);
  assertEquals(shaped.stacktrace?.frames?.[1].function, "useCheckout");
});

Deno.test("shapeEvent uses the last exception value when several are chained", () => {
  const payload: EventPayload = {
    exception: {
      values: [
        { type: "OperationalError", value: "root cause" },
        { type: "TypeError", value: "surfaced error" },
      ],
    },
  };

  const shaped = shapeEvent(payload);
  assertEquals(shaped.stacktrace, null);
});

Deno.test("shapeEvent normalizes breadcrumbs given as a plain array", () => {
  const payload: EventPayload = {
    breadcrumbs: [
      { category: "nav", message: "clicked checkout" },
      { category: "http", message: "POST /api/checkout" },
    ],
  };

  const shaped = shapeEvent(payload);
  assertEquals(shaped.breadcrumbs.length, 2);
  assertEquals(shaped.breadcrumbs[0].message, "clicked checkout");
});

Deno.test("shapeEvent normalizes breadcrumbs given as a { values } wrapper", () => {
  const payload: EventPayload = {
    breadcrumbs: { values: [{ category: "nav", message: "opened cart" }] },
  };

  const shaped = shapeEvent(payload);
  assertEquals(shaped.breadcrumbs.length, 1);
  assertEquals(shaped.breadcrumbs[0].category, "nav");
});

Deno.test("shapeEvent defaults breadcrumbs to an empty array when absent", () => {
  const shaped = shapeEvent({ message: "disk full" });
  assertEquals(shaped.breadcrumbs, []);
});

Deno.test("shapeEvent passes through tags and contexts, defaulting to empty objects", () => {
  const withData = shapeEvent({
    tags: { env: "prod" },
    contexts: { runtime: { name: "node" } },
  });
  assertEquals(withData.tags, { env: "prod" });
  assertEquals(withData.contexts, { runtime: { name: "node" } });

  const withoutData = shapeEvent({ message: "disk full" });
  assertEquals(withoutData.tags, {});
  assertEquals(withoutData.contexts, {});
});

Deno.test("shapeEvent returns null stacktrace when there's no exception", () => {
  const shaped = shapeEvent({ message: "disk full" });
  assertEquals(shaped.stacktrace, null);
});

// issue #130 — `user` (Sentry.setUser) must be carried through from the raw payload the same way
// tags/contexts already are, and default to null when absent.
Deno.test("shapeEvent passes through user, defaulting to null", () => {
  const withUser = shapeEvent({
    user: { id: "qa-user-42", email: "qa-user-42@example.com" },
  });
  assertEquals(withUser.user, { id: "qa-user-42", email: "qa-user-42@example.com" });

  const withoutUser = shapeEvent({ message: "disk full" });
  assertEquals(withoutUser.user, null);
});
