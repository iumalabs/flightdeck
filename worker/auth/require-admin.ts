import type { MiddlewareHandler } from "hono";
import { findRole } from "../modules/identity/users.ts";
import type { SessionIdentity } from "./session.ts";

export const ADMIN_REQUIRED = "Admin role required";

type AdminMiddleware = MiddlewareHandler<
  { Bindings: { DB: D1Database }; Variables: { identity: SessionIdentity } }
>;

// Mount after sessionAuth. The role is read from the database, not from the session: a session lasts
// 24 hours, and a demoted admin must lose access right away.
export const requireAdmin: AdminMiddleware = async (c, next) => {
  if (await findRole(c.env.DB, c.get("identity").sub) !== "admin") {
    return c.text(ADMIN_REQUIRED, 403);
  }
  await next();
};

// For routes any signed-in user may read but only an admin may change. Works by method, so a new
// route is covered without having to remember it.
export const requireAdminToChange: AdminMiddleware = async (c, next) => {
  if (c.req.method === "GET" || c.req.method === "HEAD") return await next();
  return await requireAdmin(c, next);
};
