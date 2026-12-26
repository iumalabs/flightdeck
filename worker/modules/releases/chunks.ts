// sentry-cli sends a bundle as chunks named by their SHA-1, then asks for them to be put together.
// Chunks are kept for a day, so that a repeated or interrupted upload continues where it stopped.

export const CHUNK_SIZE = 2 * 1024 * 1024;
export const CHUNKS_PER_REQUEST = 8;
export const MAX_REQUEST_BYTES = CHUNK_SIZE * CHUNKS_PER_REQUEST;
// A bundle is put together in memory, and a Worker has 128 MB.
export const MAX_CHUNKS = 16;

const PREFIX = "chunks/";
const KEEP_MS = 24 * 60 * 60 * 1000;

export async function hexDigest(
  algorithm: "SHA-1" | "SHA-256",
  data: Uint8Array<ArrayBuffer> | ArrayBuffer,
): Promise<string> {
  const digest = await crypto.subtle.digest(algorithm, data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function chunkPrefix(projectId: string): string {
  return `${PREFIX}${projectId}/`;
}

export async function storeChunk(
  bucket: R2Bucket,
  projectId: string,
  checksum: string,
  data: ArrayBuffer,
): Promise<void> {
  await bucket.put(chunkPrefix(projectId) + checksum, data);
}

export async function findMissingChunks(
  bucket: R2Bucket,
  projectId: string,
  checksums: string[],
): Promise<string[]> {
  const found = await Promise.all(
    checksums.map((checksum) => bucket.head(chunkPrefix(projectId) + checksum)),
  );
  return checksums.filter((_, i) => !found[i]);
}

/** The chunks joined in order, or null when one is missing or the result has another checksum. */
export async function joinChunks(
  bucket: R2Bucket,
  projectId: string,
  checksums: string[],
  checksum: string,
): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  for (const chunk of checksums) {
    const object = await bucket.get(chunkPrefix(projectId) + chunk);
    if (!object) return null;
    parts.push(new Uint8Array(await object.arrayBuffer()));
  }
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return await hexDigest("SHA-1", joined) === checksum ? joined : null;
}

export async function pruneOldChunks(bucket: R2Bucket, now = Date.now()): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: PREFIX, cursor });
    const old = page.objects.filter((object) => object.uploaded.getTime() < now - KEEP_MS);
    if (old.length > 0) await bucket.delete(old.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
