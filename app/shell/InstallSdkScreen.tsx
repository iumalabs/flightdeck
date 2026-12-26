import { useState } from "react";
import { CopyBlock, Empty, PageHeader, Section, Segmented } from "../ui/ui.tsx";
import { Link } from "../lib/navigation.tsx";
import { pathFor } from "./paths.ts";

type Platform = "browser" | "react" | "node" | "cloudflare" | "python";

interface Guide {
  label: string;
  install: string;
  setup: (dsn: string) => string;
  test: string;
}

const GUIDES: Record<Platform, Guide> = {
  browser: {
    label: "Browser",
    install: "npm install @sentry/browser",
    setup: (dsn) =>
      `import * as Sentry from "@sentry/browser";

Sentry.init({
  dsn: "${dsn}",
  environment: "production",
  release: "1.0.0", // the version of your app
  tracesSampleRate: 0.2,
});`,
    test: `setTimeout(() => {
  throw new Error("FlightDeck test error");
});`,
  },
  react: {
    label: "React",
    install: "npm install @sentry/react",
    setup: (dsn) =>
      `import * as Sentry from "@sentry/react";

Sentry.init({
  dsn: "${dsn}",
  environment: "production",
  release: "1.0.0", // the version of your app
  tracesSampleRate: 0.2,
});`,
    test: `setTimeout(() => {
  throw new Error("FlightDeck test error");
});`,
  },
  node: {
    label: "Node.js",
    install: "npm install @sentry/node",
    setup: (dsn) =>
      `// Import this file before anything else in your app.
import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: "${dsn}",
  environment: "production",
  release: "1.0.0", // the version of your app
  tracesSampleRate: 0.2,
});`,
    test: `Sentry.captureException(new Error("FlightDeck test error"));`,
  },
  cloudflare: {
    label: "Cloudflare Workers",
    install: "npm install @sentry/cloudflare",
    setup: (dsn) =>
      `// Needs "compatibility_flags": ["nodejs_compat"] in wrangler.jsonc.
import * as Sentry from "@sentry/cloudflare";

export default Sentry.withSentry(
  () => ({
    dsn: "${dsn}",
    environment: "production",
    release: "1.0.0", // the version of your app
    tracesSampleRate: 0.2,
  }),
  {
    fetch(request, env, ctx) {
      return new Response("OK");
    },
  },
);`,
    test: `// Inside your fetch handler:
throw new Error("FlightDeck test error");`,
  },
  python: {
    label: "Python",
    install: "pip install sentry-sdk",
    setup: (dsn) =>
      `import sentry_sdk

sentry_sdk.init(
    dsn="${dsn}",
    environment="production",
    release="1.0.0",  # the version of your app
    traces_sample_rate=0.2,
)`,
    test: `sentry_sdk.capture_exception(Exception("FlightDeck test error"))`,
  },
};

const PLATFORMS = (Object.keys(GUIDES) as Platform[])
  .map((value) => ({ value, label: GUIDES[value].label }));

export interface InstallSdkScreenProps {
  project: { name: string; dsn: string } | null;
}

export function InstallSdkScreen({ project }: InstallSdkScreenProps) {
  const [platform, setPlatform] = useState<Platform>("browser");
  if (!project) {
    return (
      <div>
        <PageHeader title="Install SDK" />
        <Empty
          title="You need a project first"
          body="A project gives you the DSN that the SDK sends data to."
          action={<Link href={pathFor("settings")}>Create a project</Link>}
        />
      </div>
    );
  }
  const guide = GUIDES[platform];
  return (
    <div style={{ maxWidth: 820 }}>
      <PageHeader
        title="Install SDK"
        subtitle={
          <>
            FlightDeck works with the standard Sentry SDKs. These steps send data to{" "}
            <strong>{project.name}</strong>.
          </>
        }
      />
      <Section title="Your DSN">
        <CopyBlock code={project.dsn} label="DSN" />
        <p className="fd-muted">
          Already using a Sentry SDK? Replace its DSN with this one and you are done.
        </p>
      </Section>
      <div className="fd-section" style={{ overflowX: "auto" }}>
        <Segmented
          label="Platform"
          options={PLATFORMS}
          value={platform}
          onChange={setPlatform}
        />
      </div>
      <Section title="1. Install the package">
        <CopyBlock key={`${platform}-install`} code={guide.install} label="Install command" />
      </Section>
      <Section title="2. Initialize it when your app starts">
        <CopyBlock key={`${platform}-setup`} code={guide.setup(project.dsn)} label="Setup code" />
        <p className="fd-muted">
          Set <code className="fd-mono">release</code>{" "}
          in every build, for example from your package.json or a git tag. It names the release in
          FlightDeck, so a version such as 1.23.1 reads better than a commit hash.
        </p>
      </Section>
      <Section title="3. Send a test error">
        <CopyBlock key={`${platform}-test`} code={guide.test} label="Test code" />
        <p className="fd-muted">
          It appears on the <Link href={pathFor("issues")}>issues page</Link> within seconds.
        </p>
      </Section>
    </div>
  );
}
