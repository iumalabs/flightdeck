import type { StackFrame } from "./StackTrace.tsx";

// GitHub answers 414 to longer addresses and does not document from which length on.
const MAX_URL_LENGTH = 6_000;
const MAX_FRAMES = 5;

export interface ReportedIssue {
  title: string;
  level: string;
  environment: string | null;
  release: string | null;
  eventCount: number;
  firstSeen: string;
  lastSeen: string;
  frames: StackFrame[];
  /** The address of the issue in FlightDeck. */
  url: string;
}

/**
 * The address of GitHub's own form for a new issue, filled in (issue #254). The person who opens it
 * checks the text and submits it: an error can contain personal data, and many repositories are
 * public.
 */
export function newGithubIssueUrl(repositoryUrl: string, issue: ReportedIssue): string {
  const build = (messageLength: number, frameCount: number) => {
    const { title, body } = githubIssueText(issue, messageLength, frameCount);
    const query = new URLSearchParams({
      title,
      body: `<!-- Check that this contains no personal data before you submit it. -->\n\n${body}`,
    });
    return `${repositoryUrl}/issues/new?${query}`;
  };
  for (const messageLength of [1_000, 300, 100]) {
    for (let count = MAX_FRAMES; count >= 0; count--) {
      const url = build(messageLength, count);
      if (url.length <= MAX_URL_LENGTH) return url;
    }
  }
  return build(50, 0);
}

/** The title and the Markdown text of a GitHub issue that describes the error. */
export function githubIssueText(
  issue: ReportedIssue,
  messageLength = 1_000,
  frameCount = MAX_FRAMES,
): { title: string; body: string } {
  const own = issue.frames.filter((frame) => frame.in_app !== false);
  const frames = (own.length > 0 ? own : issue.frames).slice(-MAX_FRAMES).reverse();
  return {
    title: cut(issue.title.replace(/\s+/g, " "), Math.min(messageLength, 200)),
    body: describeIssue(
      issue,
      cut(issue.title, messageLength),
      frames.slice(0, frameCount).map(describeFrame),
    ),
  };
}

function describeIssue(issue: ReportedIssue, message: string, frames: string[]): string {
  // Everything that an SDK sent goes into the code block, where names, links and HTML mean nothing
  // to GitHub.
  const sent = [
    message,
    ...frames,
    "",
    `level: ${cut(issue.level, 50)}`,
    issue.environment && `environment: ${cut(issue.environment, 100)}`,
    issue.release && `release: ${cut(issue.release, 100)}`,
  ].filter((line) => line !== null).join("\n");
  return [
    codeBlock(sent),
    `${issue.eventCount} ${issue.eventCount === 1 ? "event" : "events"}, ` +
    `first seen ${issue.firstSeen} UTC, last seen ${issue.lastSeen} UTC`,
    `[Open in FlightDeck](${issue.url})`,
  ].join("\n\n");
}

/** A code block that the text cannot end: its fence is longer than any run of backticks in it. */
function codeBlock(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

function describeFrame(frame: StackFrame): string {
  const file = (frame.filename || frame.module || "unknown file").replace(/^(\.\.\/)+/, "");
  const place = frame.lineno === undefined ? file : `${file}:${frame.lineno}`;
  return cut(`    at ${frame.function ? `${frame.function} (${place})` : place}`, 200);
}

function cut(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, length - 1)}…`;
}
