import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clampMaxBodyChars,
  decodeGmailBase64Url,
  decodeGmailTextBody,
  headerMap,
} from "./decodeGmailBody.js";

describe("decodeGmailBody", () => {
  it("decodes base64url text/plain from nested parts", () => {
    const data = Buffer.from("Hello digest", "utf8").toString("base64url");
    const decoded = decodeGmailTextBody(
      {
        mimeType: "multipart/alternative",
        parts: [
          { mimeType: "text/plain", body: { data } },
          {
            mimeType: "text/html",
            body: {
              data: Buffer.from("<p>Hello digest</p>", "utf8").toString(
                "base64url",
              ),
            },
          },
        ],
      },
      100,
    );
    assert.equal(decoded.bodyText, "Hello digest");
    assert.equal(decoded.bodyTruncated, false);
  });

  it("caps decoded bodies", () => {
    const data = Buffer.from("abcdefghij", "utf8").toString("base64url");
    const decoded = decodeGmailTextBody(
      { mimeType: "text/plain", body: { data } },
      4,
    );
    assert.equal(decoded.bodyText, "abcd");
    assert.equal(decoded.bodyTruncated, true);
  });

  it("reads selected headers only", () => {
    const headers = headerMap({
      headers: [
        { name: "From", value: "Digest <digest@example.com>" },
        { name: "Subject", value: "Morning" },
        { name: "X-Secret", value: "nope" },
      ],
    });
    assert.equal(headers["from"], "Digest <digest@example.com>");
    assert.equal(headers["subject"], "Morning");
    assert.equal(headers["x-secret"], undefined);
  });

  it("strips script tags with trailing space and decodes entities once", () => {
    const html =
      "<p>Hello&nbsp;&amp;lt;team&amp;gt;</p><script>alert(1)</script ><style>p{}</style>";
    const decoded = decodeGmailTextBody(
      {
        mimeType: "text/html",
        body: { data: Buffer.from(html, "utf8").toString("base64url") },
      },
      200,
    );
    assert.equal(decoded.bodyText, "Hello &lt;team&gt;");
    assert.equal(decoded.bodyText.includes("alert"), false);
  });

  it("round-trips base64url and clamps max chars", () => {
    assert.equal(decodeGmailBase64Url(Buffer.from("ok").toString("base64url")), "ok");
    assert.equal(clampMaxBodyChars(undefined), 32_768);
    assert.equal(clampMaxBodyChars(200_000), 100_000);
  });
});
