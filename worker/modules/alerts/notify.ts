import { releaseLabel } from "../releases/commit-name.ts";
import { sendMessage } from "./telegram.ts";
import type { Message, TelegramEnv } from "./telegram.ts";

export type AlertsEnv = TelegramEnv & { DB: D1Database };

// Anyone holding a project's public DSN can create new issues at will, so issue alerts are capped
// per project. Incident alerts are not: a flood of errors must not hide an outage.
const WINDOW_MINUTES = 10;
export const MAX_ISSUE_ALERTS_PER_WINDOW = 10;

// Levels SDKs use for messages a developer chose to record, not for something that broke.
const QUIET_LEVELS = new Set(["debug", "info", "log"]);

// Delivery is best effort: one attempt, and it never throws into ingest or a check run.
async function deliver(
  env: AlertsEnv,
  projectId: string,
  chatId: string,
  message: Message,
): Promise<void> {
  let sent = await sendMessage(env, chatId, message);
  // A group gets a new id when Telegram upgrades it to a supergroup.
  if (!sent.ok && sent.migrateToChatId) {
    const newId = sent.migrateToChatId;
    await env.DB
      .prepare(`UPDATE telegram_chats SET chat_id = ?2 WHERE project_id = ?1 AND chat_id = ?3`)
      .bind(projectId, newId, chatId)
      .run();
    sent = await sendMessage(env, newId, message);
  }
  if (!sent.ok) console.error(`alerts: Telegram rejected a message: ${sent.description}`);
}

export interface IssueAlert {
  kind: "new" | "regressed";
  issueId: string;
  title: string;
  culprit: string | null;
  level: string;
  environment?: string;
  release?: string;
}

export async function notifyIssue(
  env: AlertsEnv,
  projectId: string,
  alert: IssueAlert,
): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN || QUIET_LEVELS.has(alert.level)) return;
  try {
    // Finds the chat and counts this alert in one statement, so concurrent requests cannot both
    // take the last place in the window.
    const chat = await env.DB
      .prepare(
        `UPDATE telegram_chats SET
           window_count = CASE WHEN window_started_at <= datetime('now', ?2) THEN 1 ELSE window_count + 1 END,
           window_started_at = CASE WHEN window_started_at <= datetime('now', ?2) THEN datetime('now') ELSE window_started_at END
         WHERE project_id = ?1
         RETURNING chat_id, window_count,
           (SELECT name FROM projects WHERE id = telegram_chats.project_id) AS project_name`,
      )
      .bind(projectId, `-${WINDOW_MINUTES} minutes`)
      .first<{ chat_id: string; window_count: number; project_name: string }>();
    if (!chat || chat.window_count > MAX_ISSUE_ALERTS_PER_WINDOW + 1) return;

    if (chat.window_count === MAX_ISSUE_ALERTS_PER_WINDOW + 1) {
      await deliver(env, projectId, chat.chat_id, {
        text:
          `Many issues in ${chat.project_name}\nFurther issue alerts are paused for up to ${WINDOW_MINUTES} minutes. Nothing is lost: every issue is in FlightDeck.`,
        path: `/web-app/issues?project=${projectId}`,
      });
      return;
    }

    const heading = alert.kind === "new" ? "New issue in" : "Resolved issue came back in";
    const details = [
      alert.level,
      alert.environment,
      alert.release && releaseLabel(alert.release),
    ].filter(Boolean).join(" · ");
    await deliver(env, projectId, chat.chat_id, {
      text: [
        `${heading} ${chat.project_name}`,
        alert.title.slice(0, 500),
        alert.culprit?.slice(0, 200),
        details,
      ].filter(Boolean).join("\n"),
      path: `/web-app/issues/${alert.issueId}?project=${projectId}`,
    });
  } catch (err) {
    console.error("alerts: issue alert failed", err instanceof Error ? err.name : "unknown");
  }
}

export async function notifyIncident(
  env: AlertsEnv,
  incident: { checkId: string; checkName: string; opened: boolean; detail: string | null },
): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  try {
    const chat = await env.DB
      .prepare(
        `SELECT t.chat_id, t.project_id, p.name AS project_name
         FROM checks c JOIN telegram_chats t ON t.project_id = c.project_id
         JOIN projects p ON p.id = c.project_id
         WHERE c.id = ?1`,
      )
      .bind(incident.checkId)
      .first<{ chat_id: string; project_id: number; project_name: string }>();
    if (!chat) return;
    const projectId = String(chat.project_id);
    await deliver(env, projectId, chat.chat_id, {
      text: [
        `${incident.checkName} is ${incident.opened ? "down" : "back up"}`,
        `Project: ${chat.project_name}`,
        incident.opened ? incident.detail : null,
      ].filter(Boolean).join("\n"),
      path: `/web-app/uptime/${incident.checkId}?project=${projectId}`,
    });
  } catch (err) {
    console.error("alerts: incident alert failed", err instanceof Error ? err.name : "unknown");
  }
}
