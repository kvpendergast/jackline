import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSecretBox } from "@jackline/crypto";
import {
  sealRequestState,
  unsealRequestState,
} from "./requestStateSeal.js";

function box() {
  const created = createSecretBox({
    secretStorageLocation: "local",
    base64JacklineMasterKey: Buffer.alloc(32, 9).toString("base64"),
    keyVersion: 1,
  });
  if (created.isErr()) throw created.error;
  return created.value;
}

const principal = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  userId: "user_1",
  connectionId: "00000000-0000-4000-8000-000000000002",
};

describe("requestStateSeal", () => {
  it("round-trips a sealed payload", () => {
    const sealed = sealRequestState(box(), {
      ...principal,
      serverId: "00000000-0000-4000-8000-000000000003",
      toolId: "00000000-0000-4000-8000-000000000004",
      toolName: "create_event",
      argsDigest: "abc",
      accountId: null,
      upstreamRequestState: "google-state",
      exp: Date.now() + 60_000,
    });
    assert.equal(sealed.isOk(), true);
    if (sealed.isErr()) return;
    const opened = unsealRequestState(box(), sealed.value, principal);
    assert.equal(opened.isOk(), true);
    if (opened.isErr()) return;
    assert.equal(opened.value.upstreamRequestState, "google-state");
    assert.equal(opened.value.toolName, "create_event");
  });

  it("rejects a tampered blob", () => {
    const sealed = sealRequestState(box(), {
      ...principal,
      serverId: "00000000-0000-4000-8000-000000000003",
      toolId: "00000000-0000-4000-8000-000000000004",
      toolName: "create_event",
      argsDigest: "abc",
      accountId: null,
      upstreamRequestState: "google-state",
      exp: Date.now() + 60_000,
    });
    assert.equal(sealed.isOk(), true);
    if (sealed.isErr()) return;
    const tampered = `${sealed.value.slice(0, -2)}aa`;
    const opened = unsealRequestState(box(), tampered, principal);
    assert.equal(opened.isErr(), true);
  });

  it("rejects an expired blob", () => {
    const sealed = sealRequestState(box(), {
      ...principal,
      serverId: "00000000-0000-4000-8000-000000000003",
      toolId: "00000000-0000-4000-8000-000000000004",
      toolName: "create_event",
      argsDigest: "abc",
      accountId: null,
      upstreamRequestState: "google-state",
      exp: Date.now() - 1,
    });
    assert.equal(sealed.isOk(), true);
    if (sealed.isErr()) return;
    const opened = unsealRequestState(box(), sealed.value, principal);
    assert.equal(opened.isErr(), true);
    if (opened.isOk()) return;
    assert.match(opened.error.message, /expired/);
  });

  it("rejects a blob presented by a different user", () => {
    const sealed = sealRequestState(box(), {
      ...principal,
      serverId: "00000000-0000-4000-8000-000000000003",
      toolId: "00000000-0000-4000-8000-000000000004",
      toolName: "create_event",
      argsDigest: "abc",
      accountId: null,
      upstreamRequestState: "google-state",
      exp: Date.now() + 60_000,
    });
    assert.equal(sealed.isOk(), true);
    if (sealed.isErr()) return;
    const opened = unsealRequestState(box(), sealed.value, {
      ...principal,
      userId: "user_2",
    });
    assert.equal(opened.isErr(), true);
  });
});
