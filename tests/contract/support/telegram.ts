// Stand-in for the Telegram Bot API. The Worker under test is pointed at it by
// both Playwright configs.
export const FAKE_TELEGRAM_PORT = 8791;
export const FAKE_TELEGRAM_TOKEN = "123:contract-test-only";

export interface SentMessage {
  chat_id: string;
  text: string;
  reply_markup?: { inline_keyboard: { text: string; url: string }[][] };
}

export function startFakeTelegram() {
  const sent: SentMessage[] = [];
  const chat = { id: -100200, title: "Ops" };
  const server = Deno.serve(
    { port: FAKE_TELEGRAM_PORT, hostname: "127.0.0.1", onListen: () => {} },
    async (req) => {
      const [, bot, method] = new URL(req.url).pathname.split("/");
      const params = await req.json() as SentMessage;
      if (bot !== `bot${FAKE_TELEGRAM_TOKEN}`) {
        return Response.json({ ok: false, description: "Unauthorized" }, { status: 401 });
      }
      switch (method) {
        case "getMe":
          return Response.json({ ok: true, result: { username: "flightdeck_test_bot" } });
        case "getUpdates":
          return Response.json({
            ok: true,
            result: [{ message: { chat } }, { my_chat_member: { chat } }, { poll: {} }],
          });
        case "getChat":
          return String(params.chat_id) === String(chat.id)
            ? Response.json({ ok: true, result: chat })
            : Response.json({ ok: false, description: "Bad Request: chat not found" }, {
              status: 400,
            });
        default:
          sent.push(params);
          return Response.json({ ok: true, result: {} });
      }
    },
  );
  return { sent, chatId: String(chat.id), stop: () => server.shutdown() };
}
