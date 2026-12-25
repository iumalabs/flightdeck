import { useAction } from "../lib/use-action.ts";
import { useApi } from "../lib/use-api.ts";
import { ActionNotice, Badge, Button, LoadError, Loading, Section, TimeAgo } from "../ui/ui.tsx";

interface Member {
  sub: string;
  email: string;
  role: string;
  lastSeenAt: string;
}

// Shown to admins only. People get in through Cloudflare Access, so there is nothing to invite here.
export function Members({ ownSub }: { ownSub: string }) {
  const request = useApi<{ members: Member[] }>("/members");
  const { busy, notice, run } = useAction();
  const members = request.data?.members ?? [];
  const adminCount = members.filter((member) => member.role === "admin").length;

  const setRole = async (member: Member, role: "admin" | "member") => {
    const changed = await run({
      method: "PATCH",
      path: `/members/${encodeURIComponent(member.sub)}`,
      body: { role },
    }, {
      success: `${member.email} is now ${role === "admin" ? "an admin" : "a member"}.`,
      failure: (status) =>
        status === 409 ? "At least one admin is required." : "Couldn't change the role. Try again.",
    });
    if (changed) request.reload();
  };

  return (
    <Section title="People">
      <p className="fd-muted" style={{ margin: "0 0 12px" }}>
        Admins manage projects, credentials and roles. Members see all data, triage issues and
        manage uptime checks. Who can sign in is decided in Cloudflare Access.
      </p>
      {request.loading && <Loading rows={2} />}
      {request.error && <LoadError what="people" error={request.error} onRetry={request.reload} />}
      {members.length > 0 && (
        <ul className="fd-card fd-list" aria-label="People" style={{ maxWidth: 720 }}>
          {members.map((member) => (
            <li key={member.sub} className="fd-row fd-list-item fd-member">
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>
                  {member.email}
                  {member.sub === ownSub && <span className="fd-muted">&nbsp;(you)</span>}
                </div>
                <div className="fd-issue-meta">
                  <Badge tone={member.role === "admin" ? "success" : "neutral"}>
                    {member.role}
                  </Badge>
                  <span>
                    Signed in <TimeAgo value={member.lastSeenAt} />
                  </span>
                </div>
              </div>
              {/* Changing your own role is left to another admin, so nobody locks themselves out. */}
              {member.sub !== ownSub && (
                <Button
                  disabled={busy || (member.role === "admin" && adminCount === 1)}
                  onClick={() => setRole(member, member.role === "admin" ? "member" : "admin")}
                >
                  {member.role === "admin" ? "Make member" : "Make admin"}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <ActionNotice notice={notice} />
    </Section>
  );
}
