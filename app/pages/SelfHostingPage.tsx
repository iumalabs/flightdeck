interface Deployment {
  name: string;
  body: string;
  spec: string;
}

const DEPLOYMENT: Deployment = {
  name: "Cloudflare",
  body:
    "Workers for ingest, D1 for metadata, R2 for payloads and Access for auth. No servers to patch.",
  spec: "deno task deploy:production · free tier friendly",
};

interface Setting {
  key: string;
  kind: "variable" | "secret";
  note: string;
}

// Every key here is read by the Worker; tests/unit/self-hosting-config.test.ts checks it.
export const SETTINGS: Setting[] = [
  {
    key: "TEAM_DOMAIN",
    kind: "variable",
    note: "Your Cloudflare Access team address, used to verify sign-in tokens.",
  },
  {
    key: "POLICY_AUD",
    kind: "variable",
    note: "Audience tag of the Access application that protects /login.",
  },
  {
    key: "CF_ACCOUNT_ID",
    kind: "variable",
    note: "Your Cloudflare account ID, used for log export.",
  },
  {
    key: "PUBLIC_URL",
    kind: "variable",
    note: "Address of your deployment, used for links in Telegram alerts.",
  },
  {
    key: "GITHUB_APP_ID",
    kind: "variable",
    note:
      "Your GitHub App, used to name the commit that likely caused an issue and to create GitHub issues.",
  },
  { key: "SESSION_SECRET", kind: "secret", note: "Signs session cookies." },
  { key: "API_TOKEN_PEPPER", kind: "secret", note: "Mixed into the stored hashes of API tokens." },
  { key: "GITHUB_APP_PRIVATE_KEY", kind: "secret", note: "Private key of the GitHub App." },
  {
    key: "CLOUDFLARE_R2_ADMIN_TOKEN",
    kind: "secret",
    note: "Creates storage buckets and credentials for log export.",
  },
  {
    key: "TELEGRAM_BOT_TOKEN",
    kind: "secret",
    note: "Optional. The bot that sends issue and uptime alerts.",
  },
];

export function SelfHostingPage() {
  return (
    <div style={{ maxWidth: 1140, margin: "0 auto", padding: "60px 28px 88px" }}>
      <div style={{ maxWidth: 640, marginBottom: 40 }}>
        <div
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            letterSpacing: ".14em",
            textTransform: "uppercase",
            color: "var(--accent)",
            marginBottom: 16,
          }}
        >
          Self-hosting
        </div>
        <h1
          style={{
            fontFamily: "var(--font-display)",
            fontSize: 44,
            fontWeight: 600,
            letterSpacing: "-.035em",
            lineHeight: 1.05,
            margin: "0 0 16px",
          }}
        >
          Your data, your infrastructure
        </h1>
        <p style={{ fontSize: 16, lineHeight: 1.6, color: "var(--fg2)", margin: 0 }}>
          Deploy FlightDeck into your own Cloudflare account. No cluster to run, no image to pull —
          just Workers, D1 and R2.
        </p>
      </div>

      <div
        style={{
          maxWidth: 420,
          margin: "0 auto 36px",
          background: "var(--panel)",
          border: "1px solid var(--line)",
          padding: 28,
          textAlign: "center",
        }}
      >
        <div
          style={{
            fontFamily: "var(--font-display)",
            fontSize: 20,
            fontWeight: 600,
            letterSpacing: "-.02em",
            marginBottom: 8,
          }}
        >
          {DEPLOYMENT.name}
        </div>
        <div
          style={{ fontSize: 13.5, lineHeight: 1.55, color: "var(--fg2)", marginBottom: 16 }}
        >
          {DEPLOYMENT.body}
        </div>
        <div
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: 11.5,
            color: "var(--fg3)",
            borderTop: "1px solid var(--line2)",
            paddingTop: 12,
          }}
        >
          {DEPLOYMENT.spec}
        </div>
      </div>

      <h2
        style={{
          fontFamily: "var(--font-display)",
          fontSize: 24,
          fontWeight: 600,
          letterSpacing: "-.03em",
          margin: "0 0 16px",
        }}
      >
        Configuration
      </h2>
      <p style={{ fontSize: 14, lineHeight: 1.6, color: "var(--fg2)", margin: "0 0 16px" }}>
        Storage needs no connection strings: the D1 database, R2 buckets and queues are bound to the
        Worker in cloudflare.config.ts. Variables go in the same file; secrets are set with the cf
        command line tool.
      </p>
      <div style={{ border: "1px solid var(--line)", background: "var(--panel)" }}>
        {SETTINGS.map((e) => (
          <div
            key={e.key}
            style={{
              display: "flex",
              gap: 18,
              padding: "12px 18px",
              borderBottom: "1px solid var(--line2)",
              alignItems: "baseline",
              flexWrap: "wrap",
            }}
          >
            <span
              style={{
                width: 230,
                flex: "none",
                fontFamily: "var(--font-mono)",
                fontSize: 12.5,
                color: "var(--accent)",
              }}
            >
              {e.key}
            </span>
            <span
              style={{
                width: 90,
                flex: "none",
                fontFamily: "var(--font-mono)",
                fontSize: 12.5,
                color: "var(--fg2)",
              }}
            >
              {e.kind}
            </span>
            <span style={{ flex: 1, minWidth: 180, fontSize: 13, color: "var(--fg3)" }}>
              {e.note}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
