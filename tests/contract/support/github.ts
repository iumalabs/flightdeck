import { FAKE_TELEGRAM_PORT } from "./telegram.ts";

export interface CreatedIssue {
  repository: string;
  title: string;
  body: string;
}

/**
 * Stand-in for GitHub's API, on the port of the fake Telegram, so never at the same time. The App
 * may create issues in every repository except "example/read-only".
 */
export function startFakeGithub() {
  const created: CreatedIssue[] = [];
  const server = Deno.serve(
    { port: FAKE_TELEGRAM_PORT, hostname: "127.0.0.1", onListen: () => {} },
    async (req) => {
      const path = new URL(req.url).pathname.replace(/^\/github/, "");
      if (/^\/app\/installations\/\d+\/access_tokens$/.test(path)) {
        const text = await req.text();
        const scope = text ? JSON.parse(text) : null;
        return scope?.repositories?.includes("read-only")
          ? Response.json({ message: "Not granted" }, { status: 422 })
          : Response.json({ token: scope ? "ghs_issues" : "ghs_all" }, { status: 201 });
      }
      const repository = path.match(/^\/repos\/([^/]+\/[^/]+)\/issues$/)?.[1];
      if (
        repository && req.method === "POST" &&
        req.headers.get("Authorization") === "Bearer ghs_issues"
      ) {
        const { title, body } = await req.json() as CreatedIssue;
        created.push({ repository, title, body });
        return Response.json({ number: 40 + created.length }, { status: 201 });
      }
      return Response.json([], { status: 200 });
    },
  );
  return { created, stop: () => server.shutdown() };
}
