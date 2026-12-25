import { assertEquals } from "@std/assert";
import { EVENTS_PAGE_SIZE, listEvents, loadEvent } from "../../worker/modules/issues/events.ts";
import { open, seed } from "./support/issues-db.ts";

Deno.test("events are stepped through in order, also those received in the same second", async () => {
  const { sqlite, db } = open();
  seed(sqlite, {
    id: "a",
    events: [
      { id: "third", at: "2026-06-14 00:00:05" },
      { id: "first", at: "2026-06-14 00:00:01" },
      { id: "second-a", at: "2026-06-14 00:00:03" },
      { id: "second-b", at: "2026-06-14 00:00:03" },
    ],
  });
  seed(sqlite, { id: "b", events: [{ id: "other", at: "2026-06-14 00:00:04" }] });

  const seen = [];
  let event = await loadEvent(db, "a");
  assertEquals(event?.newerId, null);
  while (event) {
    seen.push(event.id);
    const older = event.olderId ? await loadEvent(db, "a", event.olderId) : null;
    if (older) assertEquals(older.newerId, event.id);
    event = older;
  }
  assertEquals(seen, ["third", "second-b", "second-a", "first"]);
  assertEquals((await listEvents(db, "a", null)).events.map((item) => item.id), seen);

  assertEquals(await loadEvent(db, "a", "other"), null);
  assertEquals(await loadEvent(db, "missing"), null);
});

Deno.test("the event list is paged without gaps or repeats", async () => {
  const { sqlite, db } = open();
  const count = EVENTS_PAGE_SIZE * 2 + 3;
  seed(sqlite, {
    id: "a",
    // Three events in every second.
    events: Array.from({ length: count }, (_, i) => ({
      id: `e${i}`,
      at: `2026-06-14 00:00:${String(Math.floor(i / 3)).padStart(2, "0")}`,
    })),
  });

  const sizes = [], ids: string[] = [];
  let before: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof listEvents>> = await listEvents(db, "a", before);
    sizes.push(page.events.length);
    ids.push(...page.events.map((event) => event.id));
    before = page.next;
  } while (before);
  assertEquals(sizes, [EVENTS_PAGE_SIZE, EVENTS_PAGE_SIZE, 3]);
  assertEquals(ids, Array.from({ length: count }, (_, i) => `e${count - 1 - i}`));
  assertEquals((await listEvents(db, "a", "missing")).events, []);
});

Deno.test("the list shows the message and user in every shape an SDK sends them", async () => {
  const cases: [unknown, string | null, string | null][] = [
    [
      { exception: { values: [{ value: "cause" }, { value: "thrown" }] }, user: { id: 7 } },
      "thrown",
      "7",
    ],
    [{ message: "plain", user: { email: "a@example.com", id: "1" } }, "plain", "a@example.com"],
    [{ message: { formatted: "got 5" }, user: { ip_address: "192.0.2.1" } }, "got 5", "192.0.2.1"],
    [{ message: { message: "got %d" } }, "got %d", null],
    [{ logentry: { message: "logged" }, user: null }, "logged", null],
    [{ exception: { values: [] } }, null, null],
    [{ message: "x".repeat(5000) }, "x".repeat(300), null],
  ];
  const { sqlite, db } = open();
  seed(sqlite, {
    id: "a",
    events: cases.map(([payload], i) => ({
      at: `2026-06-14 00:00:0${9 - i}`,
      payload: JSON.stringify(payload),
    })),
  });
  const { events } = await listEvents(db, "a", null);
  assertEquals(events.map((event) => [event.message, event.user]), cases.map((c) => c.slice(1)));
});
