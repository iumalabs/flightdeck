// Reads an SDK request body with a hard cap on both the received and the DECODED size. Server-side
// Sentry SDKs compress envelopes by default (`Content-Encoding: gzip`), and Workers hands the
// Worker the raw compressed bytes, so decoding is this code's job. Both caps are enforced while
// streaming: a small compressed body can expand far beyond the isolate's memory, so checking the
// size afterwards is too late.

export type BodyResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; status: 400 | 413 | 415 };

const DECOMPRESSION_FORMATS: Record<string, CompressionFormat> = {
  gzip: "gzip",
  "x-gzip": "gzip",
  deflate: "deflate",
};

// Returns null once the stream exceeds maxBytes. With `drain`, the excess is still read (and
// thrown away) — abandoning a half-read request body takes down `vite preview`'s proxy for every
// later request. Never drain a decompression stream: its output is effectively unbounded.
async function collect(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  { drain }: { drain: boolean },
): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total <= maxBytes) {
      chunks.push(value);
      continue;
    }
    chunks.length = 0;
    if (!drain) {
      await reader.cancel().catch(() => {});
      return null;
    }
  }
  if (total > maxBytes) return null;

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function readBodyCapped(request: Request, maxBytes: number): Promise<BodyResult> {
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) };

  const received = await collect(request.body, maxBytes, { drain: true });
  if (!received) return { ok: false, status: 413 };

  const encoding = (request.headers.get("Content-Encoding") ?? "").trim().toLowerCase();
  if (encoding === "" || encoding === "identity") return { ok: true, bytes: received };

  const format = DECOMPRESSION_FORMATS[encoding];
  if (!format) return { ok: false, status: 415 };
  try {
    const decoded = await collect(
      new Blob([received as Uint8Array<ArrayBuffer>]).stream().pipeThrough(
        new DecompressionStream(format) as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
      ),
      maxBytes,
      { drain: false },
    );
    return decoded ? { ok: true, bytes: decoded } : { ok: false, status: 413 };
  } catch {
    return { ok: false, status: 400 }; // truncated or corrupt compressed stream
  }
}
