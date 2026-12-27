import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  clearLegacyCapabilityCache,
  createMemoryLegacyCapabilityStore,
  loadLegacyCapabilities,
  lookupLegacyCapabilities,
  persistLegacyCapabilities,
  resetDurableLegacyCapabilityStore,
  setDurableLegacyCapabilityStore,
} from "./legacyCapabilityCache.js";

const tenantId = "tenant-1";
const connectionId = "conn-1";

afterEach(() => {
  clearLegacyCapabilityCache();
  resetDurableLegacyCapabilityStore();
});

describe("legacy capability persistence", () => {
  it("survives a simulated restart after the in-memory cache is cleared", async () => {
    const durable = createMemoryLegacyCapabilityStore();
    setDurableLegacyCapabilityStore(durable);

    await persistLegacyCapabilities({
      tenantId,
      connectionId,
      capabilities: { elicitation: { form: {} } },
    });

    clearLegacyCapabilityCache();
    assert.equal(
      lookupLegacyCapabilities({ tenantId, connectionId }).found,
      false,
    );

    const loaded = await loadLegacyCapabilities({ tenantId, connectionId });
    assert.equal(loaded.found, true);
    assert.deepEqual(loaded.capabilities, { elicitation: { form: {} } });
  });

  it("keys capabilities by connection id and Mcp-Session-Id", async () => {
    const durable = createMemoryLegacyCapabilityStore();
    setDurableLegacyCapabilityStore(durable);

    await persistLegacyCapabilities({
      tenantId,
      connectionId,
      sessionId: "session-a",
      capabilities: { elicitation: { form: {} } },
    });
    await persistLegacyCapabilities({
      tenantId,
      connectionId,
      sessionId: "session-b",
      capabilities: { elicitation: { url: {} } },
    });

    clearLegacyCapabilityCache();

    const sessionA = await loadLegacyCapabilities({
      tenantId,
      connectionId,
      sessionId: "session-a",
    });
    const sessionB = await loadLegacyCapabilities({
      tenantId,
      connectionId,
      sessionId: "session-b",
    });
    assert.deepEqual(sessionA.capabilities, { elicitation: { form: {} } });
    assert.deepEqual(sessionB.capabilities, { elicitation: { url: {} } });
  });

  it("falls back to the connection key when a later request carries a session id", async () => {
    const durable = createMemoryLegacyCapabilityStore();
    setDurableLegacyCapabilityStore(durable);

    await persistLegacyCapabilities({
      tenantId,
      connectionId,
      capabilities: { elicitation: { form: {} } },
    });
    clearLegacyCapabilityCache();

    const loaded = await loadLegacyCapabilities({
      tenantId,
      connectionId,
      sessionId: "session-after-init",
    });
    assert.equal(loaded.found, true);
    assert.deepEqual(loaded.capabilities, { elicitation: { form: {} } });
  });
});
