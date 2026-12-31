export interface ActivityEntry {
  id: number;
  action: string;
  actor: string | null;
  createdAt: string;
  details: Record<string, unknown>;
}

const ACTIONS: Record<string, string> = {
  "api_token.generate": "created a sentry-cli token",
  "api_token.revoke": "revoked a sentry-cli token",
  "check.create": "added an uptime check",
  "check.delete": "deleted an uptime check",
  "check.update": "changed an uptime check",
  "dsn.revoke_previous": "revoked the old DSN of a project",
  "dsn.rotate": "replaced the DSN of a project",
  "github.connect": "connected a GitHub repository",
  "github.create_issue": "created a GitHub issue",
  "github.disconnect": "disconnected the GitHub repository",
  "issue.ignore": "ignored an issue",
  "issue.resolve": "resolved an issue",
  "issue.unresolve": "reopened an issue",
  "log_export.provision": "created log export credentials",
  "log_export.revoke": "revoked log export access",
  "member.role": "changed a user's role",
  "project.create": "created a project",
  "project.delete": "deleted a project",
  "release.create": "created a release",
  "release.delete": "deleted a release",
  "release.deploy": "recorded a deploy",
  "release.update": "updated a release",
  "release.upload_sourcemap": "uploaded source maps",
  "source_map.delete": "deleted a source map",
  "source_map.delete_upload": "deleted an upload of source maps",
  "source_map.upload": "uploaded a source map",
  "telegram.connect": "connected a Telegram chat",
  "telegram.disconnect": "disconnected the Telegram chat",
};

// An action added later still shows up, under its raw name.
export function describeAction(action: string): string {
  return ACTIONS[action] ?? action;
}

const LABELS: Record<string, string> = {
  projectId: "project",
  checkId: "check",
  issueId: "issue",
  releaseId: "release id",
  sourceMapId: "source map",
  tokenId: "token",
  chatId: "chat",
  webhookUrl: "webhook",
  intervalSeconds: "interval, s",
  failureThreshold: "failures to alert",
  recoveryThreshold: "successes to recover",
};

export function describeDetails(details: Record<string, unknown>): string[] {
  return Object.entries(details)
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([name, value]) =>
      `${LABELS[name] ?? name}: ${typeof value === "object" ? JSON.stringify(value) : value}`
    );
}
