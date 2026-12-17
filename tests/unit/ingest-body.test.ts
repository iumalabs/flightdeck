import { assertEquals } from "@std/assert";
import { readBodyCapped } from "../../worker/modules/ingest/body.ts";

async function compress(text: string, format: CompressionFormat): Promise<ArrayBuffer> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream(format));
  return await new Response(stream).arrayBuffer();
}

function post(body: BodyInit, encoding?: string): Request {
  return new Request("https://x.test/", {
    method: "POST",
    body,
    headers: encoding ? { "Content-Encoding": encoding } : {},
  });
}

Deno.test("readBodyCapped decodes plain, gzip and deflate bodies identically", async () => {
  const requests = [
    post("hello"),
    post(await compress("hello", "gzip"), "gzip"),
    post(await compress("hello", "deflate"), "deflate"),
  ];
  for (const request of requests) {
    const result = await readBodyCapped(request, 100);
    assertEquals(result.ok && new TextDecoder().decode(result.bytes), "hello");
  }
});

Deno.test("readBodyCapped enforces the cap on the decoded size", async () => {
  const bomb = await compress("a".repeat(5_000_000), "gzip");
  assertEquals(bomb.byteLength < 100_000, true);
  assertEquals(await readBodyCapped(post(bomb, "gzip"), 100_000), { ok: false, status: 413 });
  assertEquals(await readBodyCapped(post("a".repeat(101)), 100), { ok: false, status: 413 });
});

Deno.test("readBodyCapped rejects corrupt and unsupported encodings", async () => {
  assertEquals(await readBodyCapped(post("not gzip", "gzip"), 100), { ok: false, status: 400 });
  assertEquals(await readBodyCapped(post("x", "br"), 100), { ok: false, status: 415 });
});
