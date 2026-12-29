import { bindings, defineConfig, exports, triggers } from "cf/config";

const ACCOUNT_ID = "8b655d0dde6d223b9ce11116a014973a";

// Each mode is a separate Worker with its own database, buckets, queues and Durable Object storage.
// They must never share a name: a preview deployment would then serve production traffic.
const ENVIRONMENTS = {
  production: {
    name: "flightdeck",
    databaseId: "c14cff3f-5025-46da-8d9a-5425ff6922f8",
    domains: ["flightdeck.iuma.dev"],
    // Base address for links in Telegram alerts.
    vars: { PUBLIC_URL: bindings.text("https://flightdeck.iuma.dev") },
    // The first removes data past its retention period, the second runs uptime checks. `scheduled()`
    // tells them apart by the expression.
    crons: ["0 3 * * *", "* * * * *"],
  },
  preview: {
    name: "flightdeck-preview",
    databaseId: "832ca74f-b6d9-4309-a815-311a61a70cb4",
    domains: [],
    vars: {},
    crons: ["* * * * *"],
  },
};

// Modes that only run on this machine: `deno task dev` and the Playwright suites.
const LOCAL_MODES = ["development", "test"];

export default defineConfig(({ mode = "production" }) => {
  const local = LOCAL_MODES.includes(mode);
  const environment = local ? "preview" : mode;
  if (environment !== "production" && environment !== "preview") {
    throw new Error(`Unknown mode "${mode}": use production or preview.`);
  }
  const { name, databaseId, domains, vars, crons } = ENVIRONMENTS[environment];
  const resource = (suffix: string) => `flightdeck-${environment}-${suffix}`;

  // Traces and logs have a queue each, so that a backlog in one does not delay the other.
  const consumer = (queue: string) =>
    triggers.queue({
      name: resource(queue),
      maxBatchSize: 50,
      maxBatchTimeout: 5,
      maxRetries: 3,
      deadLetterQueue: resource(`${queue}-dlq`),
    });

  return {
    accountId: ACCOUNT_ID,
    worker: {
      name,
      entrypoint: "worker/index.ts",
      compatibilityDate: "2026-08-18",
      // Uptime checks may target this Worker's own domain. Without the flag such a request looks for
      // an origin server behind the zone, finds none and fails with 522 (issue #59).
      compatibilityFlags: ["global_fetch_strictly_public"],

      // Never enable (constitution Principle I): the dashboard must not be reachable without Access.
      workersDev: false,
      // Must be put behind Cloudflare Access by hand, see README.
      previewUrls: true,
      domains,

      // Keeps errors, but not invocation logs: they record request URLs, and browser SDKs put the DSN
      // key in the query string (constitution Principle IX).
      observability: { enabled: true, logs: { enabled: true, invocationLogs: false } },

      assets: {
        notFoundHandling: "single-page-application",
        // Page loads of any other path get the app without running the Worker. /login has to run it,
        // or the visitor returning from Access gets a page instead of a session.
        runWorkerFirst: ["/login", "/logout", "/api/*"],
      },

      exports: {
        RateLimiter: exports.durableObject({ storage: "sqlite" }),
        LiveTail: exports.durableObject({ storage: "sqlite" }),
      },

      triggers: [
        ...crons.map((schedule) => triggers.scheduled({ schedule })),
        consumer("trace-ingest"),
        consumer("log-ingest"),
      ],

      env: {
        ASSETS: bindings.assets(),
        DB: bindings.d1({ name: `flightdeck-${environment}`, id: databaseId }),
        SOURCE_MAPS: bindings.r2({ name: resource("source-maps") }),
        // One bucket for all projects, with the project's id as the prefix. Log export creates
        // further buckets at run time, one for each project.
        LOGS: bindings.r2({ name: resource("logs") }),
        RATE_LIMITER: bindings.durableObject({ worker: name, exportName: "RateLimiter" }),
        LIVE_TAIL: bindings.durableObject({ worker: name, exportName: "LiveTail" }),
        TRACE_INGEST: bindings.queue({ name: resource("trace-ingest") }),
        LOG_INGEST: bindings.queue({ name: resource("log-ingest") }),

        // These identify the account and applications; they are not credentials.
        TEAM_DOMAIN: bindings.text("https://yugai.cloudflareaccess.com"),
        POLICY_AUD: bindings.text(
          "f79f510d9061fcd9fbf467b45ebc5bf03948636828a1639024ff127a5bcbf97d",
        ),
        CF_ACCOUNT_ID: bindings.text(ACCOUNT_ID),
        GITHUB_APP_ID: bindings.text("4675571"),
        // Shown by /api/version, to see from outside whose bindings a deployment has (issue #32).
        DEPLOY_ENV: bindings.text(environment),
        ...vars,

        // Signs the session cookie.
        SESSION_SECRET: bindings.secret(),
        GITHUB_APP_PRIVATE_KEY: bindings.secret(),
        // Creates the log export buckets: "Workers R2 Storage Write" and "Account API Tokens Write".
        CLOUDFLARE_R2_ADMIN_TOKEN: bindings.secret(),
        // Key for hashing sentry-cli tokens; only the hash is stored.
        API_TOKEN_PEPPER: bindings.secret(),

        // Optional, so not declared for deployments: those require every declared secret, and keep
        // the ones that were set but are not declared. Locally only declared ones can be read.
        ...(local && {
          TELEGRAM_BOT_TOKEN: bindings.secret(),
          TELEGRAM_API_URL: bindings.secret(),
          GITHUB_API_URL: bindings.secret(),
          PUBLIC_URL: bindings.secret(),
        }),
      },
    },
  };
});
