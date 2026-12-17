import { expect, test } from "@playwright/test";
import { mintTestSession } from "./support/session.ts";

test("the SPA is served with a CSP that none of its own screens violate", async ({ page, context, baseURL }) => {
  const token = await mintTestSession({ sub: "csp", email: "csp@example.com", role: "member" });
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL! }]);

  const violations: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) violations.push(message.text());
  });

  const paths = ["/", "/docs", "/web-app", "/web-app/issues", "/web-app/logs", "/web-app/settings"];
  for (const path of paths) {
    const response = await page.goto(path);
    expect(response!.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
    await page.waitForLoadState("networkidle");
  }
  expect(violations).toEqual([]);
});

test("control-plane requests from another origin are rejected", async ({ request }) => {
  const token = await mintTestSession({ sub: "csrf", email: "csrf@example.com", role: "member" });
  const headers = { Cookie: `fd_session=${token}` };
  const own = await request.get("/api/internal/v1/me", { headers });
  expect(own.status()).toBe(200);
  const foreign = await request.get("/api/internal/v1/me", {
    headers: { ...headers, Origin: "https://other.example.com" },
  });
  expect(foreign.status()).toBe(403);
});
