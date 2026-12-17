// Minimal Telegram Bot API client. The token is part of the request URL, so neither URLs nor raw
// fetch errors are ever logged or returned (constitution Principle IX).

export interface TelegramEnv {
  /** Worker secret. Alerts are off without it. */
  TELEGRAM_BOT_TOKEN?: string;
  /** Overrides https://api.telegram.org, for a self-hosted Bot API server and for tests. */
  TELEGRAM_API_URL?: string;
  /** This deployment's own address, for links in messages, which are left out without it. */
  PUBLIC_URL?: string;
}

const TIMEOUT_MS = 5_000;
const MAX_TEXT_LENGTH = 1_000; // Telegram's own limit is 4096

export type TelegramResult<T> =
  | { ok: true; result: T }
  | { ok: false; description: string; migrateToChatId?: string };

async function call<T>(
  env: TelegramEnv,
  method: string,
  params: Record<string, unknown> = {},
): Promise<TelegramResult<T>> {
  try {
    const base = env.TELEGRAM_API_URL ?? "https://api.telegram.org";
    const res = await fetch(`${base}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await res.json() as {
      ok: boolean;
      result: T;
      description?: string;
      parameters?: { migrate_to_chat_id?: number };
    };
    if (body.ok) return { ok: true, result: body.result };
    return {
      ok: false,
      description: body.description ?? `Telegram answered with ${res.status}`,
      migrateToChatId: body.parameters?.migrate_to_chat_id?.toString(),
    };
  } catch {
    return { ok: false, description: "Telegram could not be reached" };
  }
}

export interface Message {
  text: string;
  /** Path inside FlightDeck that the message's button opens. */
  path?: string;
}

export function sendMessage(
  env: TelegramEnv,
  chatId: string,
  message: Message,
): Promise<TelegramResult<unknown>> {
  const text = message.text.length > MAX_TEXT_LENGTH
    ? `${message.text.slice(0, MAX_TEXT_LENGTH)}…`
    : message.text;
  return call(env, "sendMessage", {
    chat_id: chatId,
    // Sent as plain text (no parse_mode): error titles are untrusted and must not become markup.
    text,
    link_preview_options: { is_disabled: true },
    ...(env.PUBLIC_URL && message.path
      ? {
        reply_markup: {
          inline_keyboard: [[{
            text: "Open in FlightDeck",
            url: new URL(message.path, env.PUBLIC_URL).href,
          }]],
        },
      }
      : {}),
  });
}

interface RawChat {
  id: number;
  title?: string;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface Chat {
  id: string;
  title: string;
}

function toChat(raw: RawChat): Chat {
  const name = raw.title ?? [raw.first_name, raw.last_name].filter(Boolean).join(" ");
  const handle = raw.username ? `@${raw.username}` : "";
  return {
    id: String(raw.id),
    title: name && handle ? `${name} (${handle})` : name || handle || String(raw.id),
  };
}

export async function getBotUsername(env: TelegramEnv): Promise<TelegramResult<string>> {
  const res = await call<{ username: string }>(env, "getMe");
  return res.ok ? { ok: true, result: res.result.username } : res;
}

export async function getChat(env: TelegramEnv, chatId: string): Promise<TelegramResult<Chat>> {
  const res = await call<RawChat>(env, "getChat", { chat_id: chatId });
  return res.ok ? { ok: true, result: toChat(res.result) } : res;
}

// Chats the bot heard from lately. Telegram keeps these updates for 24 hours.
export async function listRecentChats(env: TelegramEnv): Promise<TelegramResult<Chat[]>> {
  type Update = Partial<
    Record<"message" | "channel_post" | "my_chat_member", { chat: RawChat }>
  >;
  const res = await call<Update[]>(env, "getUpdates", {
    allowed_updates: ["message", "channel_post", "my_chat_member"],
  });
  if (!res.ok) return res;
  const chats = new Map<string, Chat>();
  for (const update of res.result) {
    const source = update.message ?? update.channel_post ?? update.my_chat_member;
    if (source) chats.set(String(source.chat.id), toChat(source.chat));
  }
  return { ok: true, result: [...chats.values()] };
}
