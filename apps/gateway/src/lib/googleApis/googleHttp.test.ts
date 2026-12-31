import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { joinGoogleApiUrl, joinGoogleDriveUploadUrl } from "./googleHttp.js";

describe("joinGoogleApiUrl", () => {
  it("keeps Gmail paths on gmail.googleapis.com", () => {
    const joined = joinGoogleApiUrl(
      "https://gmail.googleapis.com",
      "/gmail/v1/users/me/threads",
    );
    assert.equal(joined.isOk(), true);
    if (joined.isOk()) {
      assert.equal(
        joined.value.toString(),
        "https://gmail.googleapis.com/gmail/v1/users/me/threads",
      );
    }
  });

  it("keeps Calendar paths under /calendar/v3", () => {
    const joined = joinGoogleApiUrl(
      "https://www.googleapis.com/calendar/v3",
      "/users/me/calendarList",
    );
    assert.equal(joined.isOk(), true);
    if (joined.isOk()) {
      assert.equal(
        joined.value.pathname,
        "/calendar/v3/users/me/calendarList",
      );
    }
  });

  it("rejects path traversal and absolute overrides", () => {
    assert.equal(
      joinGoogleApiUrl("https://gmail.googleapis.com", "/../secret").isErr(),
      true,
    );
    assert.equal(
      joinGoogleApiUrl(
        "https://gmail.googleapis.com",
        "https://evil.example/steal",
      ).isErr(),
      true,
    );
  });

  it("keeps Drive metadata paths under /drive/v3", () => {
    const joined = joinGoogleApiUrl(
      "https://www.googleapis.com/drive/v3",
      "/files",
    );
    assert.equal(joined.isOk(), true);
    if (joined.isOk()) {
      assert.equal(joined.value.pathname, "/drive/v3/files");
    }
  });

  it("sends Drive uploads to /upload/drive/v3 on the same origin", () => {
    const joined = joinGoogleDriveUploadUrl(
      "https://www.googleapis.com/drive/v3",
      "/files",
    );
    assert.equal(joined.isOk(), true);
    if (joined.isOk()) {
      assert.equal(joined.value.origin, "https://www.googleapis.com");
      assert.equal(joined.value.pathname, "/upload/drive/v3/files");
    }
  });
});
