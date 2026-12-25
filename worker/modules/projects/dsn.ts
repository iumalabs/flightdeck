// Replacing a project's DSN key (issue #192). Two steps: `rotate` issues a new key and leaves the
// old one working, `revoke` ends the old one. A leaked key is stopped by doing both at once.
//
// In each batch the audit record is written first and only when the change will happen, because it
// is selected with the same condition as the UPDATE. Keys are not recorded (Principle IX).

function audit(
  db: D1Database,
  action: string,
  projectId: string,
  actorSub: string,
  condition: string,
) {
  return db
    .prepare(
      `INSERT INTO audit_log (id, actor_sub, action, after_json)
       SELECT ?2, ?3, ?4, json_object('projectId', CAST(id AS TEXT), 'name', name)
       FROM projects WHERE id = ?1 AND ${condition}`,
    )
    .bind(projectId, crypto.randomUUID(), actorSub, action);
}

const NOT_ROTATING = "dsn_previous_public_key IS NULL";
const ROTATING = "dsn_previous_public_key IS NOT NULL";

/** The new key, or null when there is no such project or an earlier key is still to be revoked. */
export async function rotateDsnKey(
  db: D1Database,
  projectId: string,
  actorSub: string,
): Promise<string | null> {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const key = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const [, updated] = await db.batch([
    audit(db, "dsn.rotate", projectId, actorSub, NOT_ROTATING),
    db
      .prepare(
        `UPDATE projects SET dsn_previous_public_key = dsn_public_key, dsn_public_key = ?2
         WHERE id = ?1 AND ${NOT_ROTATING}`,
      )
      .bind(projectId, key),
  ]);
  return (updated.meta.changes ?? 0) > 0 ? key : null;
}

/** False when there was no old key to revoke. */
export async function revokePreviousDsnKey(
  db: D1Database,
  projectId: string,
  actorSub: string,
): Promise<boolean> {
  const [, updated] = await db.batch([
    audit(db, "dsn.revoke_previous", projectId, actorSub, ROTATING),
    db
      .prepare(
        `UPDATE projects SET dsn_previous_public_key = NULL WHERE id = ?1 AND ${ROTATING}`,
      )
      .bind(projectId),
  ]);
  return (updated.meta.changes ?? 0) > 0;
}
