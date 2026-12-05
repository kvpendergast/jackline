import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";
import { ApiClient } from "./helpers/client.js";
import { startMockUpstreamMcp, type MockUpstream } from "./helpers/mockUpstream.js";
import { provisionInteractiveMcpAccess } from "./helpers/provision.js";
import {
  startQuotaTestStack,
  type QuotaTestStack,
} from "./helpers/quotaStack.js";
import { createAuthenticatedAdmin } from "./helpers/session.js";

type OtlpValue = {
  stringValue?: string;
  intValue?: string | number;
  boolValue?: boolean;
  doubleValue?: number;
};
type OtlpSpan = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  attributes?: Array<{ key: string; value: OtlpValue }>;
  status?: { code?: number };
};
type OtlpExport = {
  resourceSpans?: Array<{
    scopeSpans?: Array<{ spans?: OtlpSpan[] }>;
  }>;
};

// OTLP/JSON span kinds.
const SPAN_KIND_SERVER = 2;
const SPAN_KIND_CLIENT = 3;

function attr(span: OtlpSpan, key: string): unknown {
  const value = span.attributes?.find((a) => a.key === key)?.value;
  if (!value) return undefined;
  return value.stringValue ?? value.intValue ?? value.boolValue ?? value.doubleValue;
}

/** Minimal OTLP/HTTP JSON receiver standing in for a collector. */
async function startOtlpCapture(): Promise<{
  url: string;
  spans: OtlpSpan[];
  rawBodies: string[];
  stop: () => Promise<void>;
}> {
  const spans: OtlpSpan[] = [];
  const rawBodies: string[] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    if (req.url === "/v1/traces") {
      rawBodies.push(raw);
      try {
        const parsed = JSON.parse(raw) as OtlpExport;
        for (const rs of parsed.resourceSpans ?? []) {
          for (const ss of rs.scopeSpans ?? []) spans.push(...(ss.spans ?? []));
        }
      } catch {
        // non-JSON body; leave for rawBodies assertions
      }
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    // Bare origin on purpose: Jackline appends /v1/traces like the OTel spec.
    url: `http://127.0.0.1:${address.port}`,
    spans,
    rawBodies,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("gateway OpenTelemetry tracing", () => {
  let capture: Awaited<ReturnType<typeof startOtlpCapture>>;
  let upstream: MockUpstream;
  let stack: QuotaTestStack;

  before(async () => {
    capture = await startOtlpCapture();
    upstream = await startMockUpstreamMcp("echo");
    stack = await startQuotaTestStack({
      OTEL_EXPORTER_OTLP_ENDPOINT: capture.url,
      OTEL_BSP_SCHEDULE_DELAY: "100",
    });
  });

  after(async () => {
    await stack.stop();
    await upstream.stop();
    await capture.stop();
  });

  it("traces a tools/call end to end without leaking args or identities", async () => {
    const client = new ApiClient(stack.apiUrl, stack.gatewayUrl, stack.webOrigin);
    const { tenantId, email } = await createAuthenticatedAdmin(client, "gateway-otel");
    const access = await provisionInteractiveMcpAccess(client, tenantId, "gateway-otel", {
      baseUrl: upstream.baseUrl,
      toolName: "echo",
      inputSchema: {
        type: "object",
        properties: { message: { type: "string" } },
      },
    });

    const traceId = randomBytes(16).toString("hex");
    const callerSpanId = randomBytes(8).toString("hex");
    const secretArg = `secret-arg-${randomBytes(6).toString("hex")}`;

    const res = await fetch(`${stack.gatewayUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${access.gatewayToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        traceparent: `00-${traceId}-${callerSpanId}-01`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: access.mcpToolName, arguments: { message: secretArg } },
      }),
    });
    const text = await res.text();
    assert.equal(res.ok, true, text);
    assert.match(text, new RegExp(`echo:${secretArg}`));

    const deadline = Date.now() + 15_000;
    const inTrace = () => capture.spans.filter((s) => s.traceId === traceId);
    while (Date.now() < deadline) {
      const names = new Set(inTrace().map((s) => s.name));
      if (names.has("POST /mcp") && names.has("jackline.tool.call")) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }

    const spans = inTrace();
    const byName = (name: string) => spans.find((s) => s.name === name);

    // Incoming traceparent is honoured: the server span continues the caller's trace.
    const serverSpan = byName("POST /mcp");
    assert.ok(serverSpan, `no server span; got ${spans.map((s) => s.name).join(", ")}`);
    assert.equal(serverSpan.kind, SPAN_KIND_SERVER);
    assert.equal(serverSpan.parentSpanId, callerSpanId);
    assert.equal(attr(serverSpan, "jackline.tenant.id"), tenantId);
    assert.equal(attr(serverSpan, "jackline.connection.id"), access.connectionId);
    assert.equal(Number(attr(serverSpan, "http.response.status_code")), 200);

    assert.ok(byName("jackline.auth.resolve_connection"), "auth span missing");
    assert.ok(byName("jackline.policy.list_allowed_tools"), "policy span missing");

    const toolSpan = byName("jackline.tool.call");
    assert.ok(toolSpan, "tool span missing");
    assert.equal(attr(toolSpan, "jackline.tool.outcome"), "success");
    assert.equal(attr(toolSpan, "jackline.tool.name"), access.mcpToolName);
    assert.equal(attr(toolSpan, "jackline.tool.id"), access.toolId);
    assert.equal(attr(toolSpan, "jackline.tenant.id"), tenantId);

    const upstreamSpan = byName("jackline.upstream.mcp.call");
    assert.ok(upstreamSpan, "upstream call span missing");
    assert.equal(upstreamSpan.kind, SPAN_KIND_CLIENT);
    assert.equal(upstreamSpan.parentSpanId, toolSpan.spanId);
    assert.equal(attr(upstreamSpan, "jackline.upstream.tool_name"), "echo");
    assert.equal(attr(upstreamSpan, "server.address"), "127.0.0.1");

    // Postgres auto-instrumentation joins the same trace.
    assert.ok(
      spans.some((s) => s.name.startsWith("pg.query")),
      "expected pg.query spans in the trace",
    );

    // The upstream MCP server received the trace context.
    assert.ok(
      upstream.seenTraceparents.some((tp) => tp.split("-")[1] === traceId),
      "upstream did not receive traceparent for this trace",
    );

    // Health probes are not traced.
    assert.equal(capture.spans.some((s) => s.name === "GET /health"), false);

    // No tool arguments, tokens, or emails in exported span data.
    const exported = capture.rawBodies.join("\n");
    assert.equal(exported.includes(secretArg), false, "tool argument leaked into spans");
    assert.equal(exported.includes(access.gatewayToken), false, "gateway token leaked");
    assert.equal(exported.includes(email), false, "email leaked into spans");
  });
});
