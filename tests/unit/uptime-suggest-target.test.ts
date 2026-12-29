import { assertEquals } from "@std/assert";
import { mostCommonOrigin, publicOrigin } from "../../worker/modules/uptime/suggest-target.ts";

Deno.test("publicOrigin keeps only the origin of a public address", () => {
  assertEquals(publicOrigin("https://shop.example.com/cart?token=1#x"), "https://shop.example.com");
  assertEquals(publicOrigin("https://user:secret@shop.dev/"), "https://shop.dev");
  assertEquals(publicOrigin("http://SHOP.dev./a"), "http://shop.dev");
});

Deno.test("publicOrigin rejects anything that is not a public web address", () => {
  for (
    const value of [
      undefined,
      null,
      42,
      "",
      "/cart",
      "ftp://shop.dev/",
      "javascript:alert(1)",
      "http://localhost/",
      "http://app.localhost/",
      "http://printer.local/",
      "http://db.internal/",
      "http://intranet/",
      "http://127.0.0.1/",
      "http://2130706433/",
      "http://0x7f.1/",
      "http://169.254.169.254/latest",
      "http://[::1]/",
      "https://shop.dev:8443/",
    ]
  ) assertEquals(publicOrigin(value), null, String(value));
});

Deno.test("mostCommonOrigin counts production requests only", () => {
  const from = (url: string, environment: string | null = "production") => ({ url, environment });
  assertEquals(mostCommonOrigin([]), null);
  assertEquals(
    mostCommonOrigin([
      from("https://preview.shop.dev/", "preview"),
      from("https://preview.shop.dev/", "preview"),
      from("https://api.shop.dev/a"),
      from("https://shop.dev/a"),
      from("https://shop.dev/b", null),
    ]),
    "https://shop.dev",
  );
  // The most recent one comes first.
  assertEquals(mostCommonOrigin([from("https://b.dev/"), from("https://a.dev/")]), "https://b.dev");
});
