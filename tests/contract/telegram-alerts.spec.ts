import { expect, test } from "@playwright/test";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "./support/seed-actor.ts";
import { startFakeTelegram } from "./support/telegram.ts";
import { mintTestSession } from "../e2e/support/session.ts";

test("a connected project alerts on new and returned issues and on incidents, once each", async ({ request }) => {
  await ensureContractTestActor();
  const session = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
  const headers = { Cookie: `fd_session=${session}` };
  const api = "/api/internal/v1";
  const telegram = startFakeTelegram();
  try {
    const project = await (await request.post(`${api}/projects`, {
      headers,
      data: { name: `alerts-${crypto.randomUUID()}` },
    })).json();
    const base = `${api}/projects/${project.id}/telegram`;
    const dsnKey = new URL(project.dsn).username;

    expect(await (await request.get(base, { headers })).json()).toEqual({
      configured: true,
      botUsername: "flightdeck_test_bot",
      error: null,
      chat: null,
    });
    const { chats } = await (await request.get(`${base}/chats`, { headers })).json();
    expect(chats).toEqual([{ id: telegram.chatId, title: "Ops" }]);

    const unknown = await request.put(base, { headers, data: { chatId: "42" } });
    expect(unknown.status()).toBe(502);
    expect(await unknown.text()).toBe("Bad Request: chat not found");
    expect((await request.put(base, { headers, data: { chatId: telegram.chatId } })).status())
      .toBe(200);
    expect(telegram.sent).toHaveLength(1);
    expect(telegram.sent[0].text).toContain(project.name);

    const title = `AlertError-${crypto.randomUUID()}`;
    const send = async (type: string, level = "error", eventId = crypto.randomUUID()) => {
      const payload = JSON.stringify({
        event_id: eventId,
        level,
        environment: "production",
        exception: { values: [{ type, value: "boom" }] },
      });
      const res = await request.post(
        `/api/${project.id}/envelope?sentry_key=${dsnKey}&sentry_version=7`,
        {
          data: [
            JSON.stringify({ event_id: eventId }),
            JSON.stringify({ type: "event", length: new TextEncoder().encode(payload).length }),
            payload,
          ].join("\n"),
        },
      );
      expect(res.status()).toBe(200);
    };

    await send(title);
    await send(title); // a repeat is not news
    await send(`${title}-info`, "info"); // neither is an informational message
    await expect.poll(() => telegram.sent.length).toBe(2);
    expect(telegram.sent[1].text).toBe(
      `New issue in ${project.name}\n${title}: boom\nerror · production`,
    );
    const { issues } = await (await request.get(`${api}/issues?project=${project.id}`, { headers }))
      .json();
    const issue = issues.find((i: { title: string }) => i.title === `${title}: boom`);
    expect(telegram.sent[1].reply_markup?.inline_keyboard[0][0].url).toBe(
      `https://flightdeck.example/web-app/issues/${issue.id}?project=${project.id}`,
    );

    await request.post(`${api}/issues/${issue.id}/resolve`, { headers, data: { mode: "exact" } });
    await send(title);
    await expect.poll(() => telegram.sent.length).toBe(3);
    expect(telegram.sent[2].text).toContain("Resolved issue came back");

    const check = await (await request.post(`${api}/checks?project=${project.id}`, {
      headers,
      data: {
        name: "Home page",
        type: "http",
        target: "http://127.0.0.1:1",
        intervalSeconds: 60,
        failureThreshold: 1,
        recoveryThreshold: 1,
      },
    })).json();
    await request.post(`${api}/checks/${check.id}/trigger`, { headers });
    await request.post(`${api}/checks/${check.id}/trigger`, { headers });
    await expect.poll(() => telegram.sent.length).toBe(4);
    expect(telegram.sent[3].text).toContain("Home page is down");

    expect((await request.delete(base, { headers })).status()).toBe(204);
    await send(`${title}-after-disconnect`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(telegram.sent).toHaveLength(4);
  } finally {
    await telegram.stop();
  }
});

test("Telegram settings need a session", async ({ request }) => {
  for (const path of ["telegram", "telegram/chats"]) {
    expect((await request.get(`/api/internal/v1/projects/1/${path}`)).status()).toBe(403);
  }
  const put = await request.put("/api/internal/v1/projects/1/telegram", { data: { chatId: "1" } });
  expect(put.status()).toBe(403);
});
