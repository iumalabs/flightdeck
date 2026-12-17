import { Hono } from "hono";
import { sessionAuth } from "../../auth/session.ts";
import type { SessionIdentity } from "../../auth/session.ts";
import { getBotUsername, getChat, listRecentChats, sendMessage } from "./telegram.ts";
import type { AlertsEnv } from "./notify.ts";

// Connects a project to the Telegram chat its alerts go to (issue #169).
export const telegramRoutes = new Hono<
  { Bindings: AlertsEnv; Variables: { identity: SessionIdentity } }
>();

telegramRoutes.use("*", sessionAuth);

interface ChatRow {
  chat_id: string;
  title: string;
}

function findChat(db: D1Database, projectId: string): Promise<ChatRow | null> {
  return db
    .prepare(`SELECT chat_id, title FROM telegram_chats WHERE project_id = ?1`)
    .bind(projectId)
    .first<ChatRow>();
}

function findProject(db: D1Database, projectId: string): Promise<{ name: string } | null> {
  return db.prepare(`SELECT name FROM projects WHERE id = ?1`).bind(projectId)
    .first<{ name: string }>();
}

telegramRoutes.get("/:projectId/telegram", async (c) => {
  if (!c.env.TELEGRAM_BOT_TOKEN) return c.json({ configured: false });
  const [bot, chat] = await Promise.all([
    getBotUsername(c.env),
    findChat(c.env.DB, c.req.param("projectId")),
  ]);
  return c.json({
    configured: true,
    botUsername: bot.ok ? bot.result : null,
    error: bot.ok ? null : bot.description,
    chat: chat && { id: chat.chat_id, title: chat.title },
  });
});

// Chats to choose from: those that wrote to the bot lately, and those other projects already use.
telegramRoutes.get("/:projectId/telegram/chats", async (c) => {
  if (!c.env.TELEGRAM_BOT_TOKEN) return c.text("Telegram is not configured", 409);
  const [recent, { results }] = await Promise.all([
    listRecentChats(c.env),
    c.env.DB.prepare(`SELECT DISTINCT chat_id, title FROM telegram_chats`).all<ChatRow>(),
  ]);
  if (!recent.ok) return c.text(recent.description, 502);
  const chats = new Map((results ?? []).map((row) => [row.chat_id, row.title]));
  for (const chat of recent.result) chats.set(chat.id, chat.title);
  return c.json({ chats: [...chats].map(([id, title]) => ({ id, title })) });
});

telegramRoutes.put("/:projectId/telegram", async (c) => {
  if (!c.env.TELEGRAM_BOT_TOKEN) return c.text("Telegram is not configured", 409);
  const projectId = c.req.param("projectId");
  const body = await c.req.json().catch(() => null) as { chatId?: unknown } | null;
  if (typeof body?.chatId !== "string" || !/^-?\d{1,20}$/.test(body.chatId)) {
    return c.text("Bad Request", 400);
  }
  const project = await findProject(c.env.DB, projectId);
  if (!project) return c.text("Not Found", 404);

  const chat = await getChat(c.env, body.chatId);
  if (!chat.ok) return c.text(chat.description, 502);
  // Doubles as the check that the bot may write there.
  const sent = await sendMessage(c.env, chat.result.id, {
    text:
      `FlightDeck alerts for ${project.name} are on. This chat gets new and returned issues, and uptime incidents.`,
    path: `/web-app?project=${projectId}`,
  });
  if (!sent.ok) return c.text(sent.description, 502);

  const previous = await findChat(c.env.DB, projectId);
  await c.env.DB.batch([
    c.env.DB
      .prepare(
        `INSERT INTO telegram_chats (project_id, chat_id, title) VALUES (?1, ?2, ?3)
         ON CONFLICT(project_id) DO UPDATE SET chat_id = ?2, title = ?3`,
      )
      .bind(projectId, chat.result.id, chat.result.title),
    c.env.DB
      .prepare(
        `INSERT INTO audit_log (id, actor_sub, action, before_json, after_json)
         VALUES (?1, ?2, 'telegram.connect', ?3, ?4)`,
      )
      .bind(
        crypto.randomUUID(),
        c.get("identity").sub,
        previous && JSON.stringify({ projectId, chatId: previous.chat_id }),
        JSON.stringify({ projectId, chatId: chat.result.id }),
      ),
  ]);
  return c.json({ chat: chat.result });
});

telegramRoutes.post("/:projectId/telegram/test", async (c) => {
  if (!c.env.TELEGRAM_BOT_TOKEN) return c.text("Telegram is not configured", 409);
  const projectId = c.req.param("projectId");
  const [chat, project] = await Promise.all([
    findChat(c.env.DB, projectId),
    findProject(c.env.DB, projectId),
  ]);
  if (!chat || !project) return c.text("Not Found", 404);
  const sent = await sendMessage(c.env, chat.chat_id, {
    text: `Test message from FlightDeck for ${project.name}`,
    path: `/web-app?project=${projectId}`,
  });
  return sent.ok ? c.body(null, 204) : c.text(sent.description, 502);
});

telegramRoutes.delete("/:projectId/telegram", async (c) => {
  const projectId = c.req.param("projectId");
  const previous = await findChat(c.env.DB, projectId);
  if (!previous) return c.body(null, 204);
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM telegram_chats WHERE project_id = ?1`).bind(projectId),
    c.env.DB
      .prepare(
        `INSERT INTO audit_log (id, actor_sub, action, before_json)
         VALUES (?1, ?2, 'telegram.disconnect', ?3)`,
      )
      .bind(
        crypto.randomUUID(),
        c.get("identity").sub,
        JSON.stringify({ projectId, chatId: previous.chat_id }),
      ),
  ]);
  return c.body(null, 204);
});
