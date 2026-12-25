import { useState } from "react";
import { useApi } from "../lib/use-api.ts";
import { Button, CopyBlock, LoadError, Loading, Section } from "../ui/ui.tsx";

interface Chat {
  id: string;
  title: string;
}

interface TelegramStatus {
  configured: boolean;
  botUsername?: string | null;
  error?: string | null;
  chat?: Chat | null;
}

type Notice = { tone: "success" | "danger"; text: string };

export function TelegramSettings({ project }: { project: { id: string; name: string } | null }) {
  return project && (
    <Section title="Telegram alerts">
      <div className="fd-card fd-card-pad" style={{ maxWidth: 720 }}>
        <TelegramConnection key={project.id} project={project} />
      </div>
    </Section>
  );
}

function TelegramConnection({ project }: { project: { id: string; name: string } }) {
  const path = `/projects/${project.id}/telegram`;
  const status = useApi<TelegramStatus>(path);
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  // Telegram's own explanation ("bot was blocked by the user") is the useful part of a failure.
  const request = async (method: string, suffix = "", body?: unknown): Promise<Response | null> => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/internal/v1${path}${suffix}`, {
        method,
        credentials: "same-origin",
        ...(body
          ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
          : {}),
      });
      if (res.ok) return res;
      const reason = res.status === 502 ? await res.text() : `error ${res.status}`;
      setNotice({ tone: "danger", text: `That didn't work: ${reason}` });
    } catch {
      setNotice({ tone: "danger", text: "FlightDeck could not be reached. Try again." });
    } finally {
      setBusy(false);
    }
    return null;
  };

  const findChats = async () => {
    const res = await request("GET", "/chats");
    if (res) setChats((await res.json() as { chats: Chat[] }).chats);
  };

  const connect = async (chat: Chat) => {
    if (!await request("PUT", "", { chatId: chat.id })) return;
    setChats(null);
    setNotice({ tone: "success", text: "Connected. A confirmation is in the chat." });
    status.reload();
  };

  const sendTest = async () => {
    if (await request("POST", "/test")) {
      setNotice({ tone: "success", text: "Test message sent." });
    }
  };

  const disconnect = async () => {
    if (!await request("DELETE")) return;
    setNotice({ tone: "success", text: "Disconnected." });
    status.reload();
  };

  if (status.loading) return <Loading rows={1} />;
  if (!status.data) {
    return status.error && (
      <LoadError what="Telegram settings" error={status.error} onRetry={status.reload} />
    );
  }
  const { configured, botUsername, error, chat } = status.data;

  if (!configured) {
    return (
      <>
        <p style={{ marginTop: 0 }}>
          Get a message when a new error appears, a resolved one comes back, or a check goes down.
          To turn this on, create a bot with{" "}
          <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a>{" "}
          and store its token as a Worker secret:
        </p>
        <CopyBlock
          code="deno run -A npm:cf workers secrets update TELEGRAM_BOT_TOKEN --worker flightdeck"
          label="Command"
        />
        <p className="fd-muted" style={{ marginBottom: 0 }}>
          The token takes effect at once.
        </p>
      </>
    );
  }

  return (
    <>
      {error && (
        <p role="alert" className="fd-tone-danger" style={{ marginTop: 0 }}>
          Telegram rejected the bot: {error}. Check the TELEGRAM_BOT_TOKEN secret.
        </p>
      )}
      {chat
        ? (
          <>
            <p style={{ marginTop: 0 }}>
              Alerts for <strong>{project.name}</strong> go to <strong>{chat.title}</strong>.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              <Button disabled={busy} onClick={sendTest}>Send a test message</Button>
              <Button disabled={busy} onClick={findChats}>Change chat</Button>
              <Button variant="quiet" disabled={busy} onClick={disconnect}>
                Disconnect Telegram
              </Button>
            </div>
          </>
        )
        : (
          <>
            <p style={{ marginTop: 0 }}>
              Open {botUsername
                ? (
                  <a href={`https://t.me/${botUsername}`} target="_blank" rel="noreferrer">
                    @{botUsername}
                  </a>
                )
                : "your bot"} in Telegram and press Start, or add it to a group and send{" "}
              <code className="fd-mono">/start</code> there. Then choose the chat here.
            </p>
            <Button variant="primary" disabled={busy} onClick={findChats}>Find chats</Button>
          </>
        )}

      {chats && (
        <div style={{ marginTop: 16 }}>
          {chats.length === 0
            ? (
              <p className="fd-muted" style={{ margin: 0 }}>
                No chats yet. Send the bot a message and search again.
              </p>
            )
            : (
              <ul className="fd-card" style={{ listStyle: "none", margin: 0, padding: 0 }}>
                {chats.map((option) => (
                  <li
                    key={option.id}
                    className="fd-row fd-user-row"
                    style={{ padding: "10px 16px" }}
                  >
                    <span className="fd-truncate">{option.title}</span>
                    <Button
                      disabled={busy || option.id === chat?.id}
                      onClick={() => connect(option)}
                      aria-label={`Send alerts to ${option.title}`}
                    >
                      {option.id === chat?.id ? "Connected" : "Connect"}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
        </div>
      )}
      <div role="status">
        {notice && (
          <p className={`fd-tone-${notice.tone}`} style={{ margin: "14px 0 0" }}>{notice.text}</p>
        )}
      </div>
    </>
  );
}
