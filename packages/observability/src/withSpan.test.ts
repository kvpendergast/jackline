import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { resolveOtelConfig, type OtelConfig } from "./config.js";
import { withSpan } from "./init.js";
import { tracedFetch } from "./propagation.js";
import { markSpanError, setSpanAttributes } from "./span.js";

function disabledConfig(): OtelConfig {
  const otel = resolveOtelConfig({ serviceName: "jackline-test" });
  assert.equal(otel.isOk(), true);
  return otel._unsafeUnwrap();
}

describe("withSpan (export disabled)", () => {
  it("runs the callback", async () => {
    const value = await withSpan(disabledConfig(), {
      name: "jackline.tool.call",
      fn: async () => "ok",
    });
    assert.equal(value, "ok");
  });

  it("propagates errors from the callback", async () => {
    await assert.rejects(
      () =>
        withSpan(disabledConfig(), {
          name: "jackline.tool.call",
          fn: async () => {
            throw new Error("boom");
          },
        }),
      /boom/,
    );
  });

  it("tracedFetch is plain fetch", () => {
    assert.equal(tracedFetch(disabledConfig()), fetch);
  });
});

describe("withSpan (export enabled)", () => {
  const exporter = new InMemorySpanExporter();
  const otel: OtelConfig = {
    exportEnabled: true,
    serviceName: "jackline-test",
    otlpEndpoint: "http://127.0.0.1:4318/v1/traces",
    samplerRatio: 1,
  };
  let sdk: NodeSDK;
  let server: Server;
  let serverUrl: string;
  let seenTraceparent: string | undefined;

  before(async () => {
    sdk = new NodeSDK({
      // sdk-trace-base 2.x processor against sdk-node's 3.x types.
      spanProcessors: [new SimpleSpanProcessor(exporter) as never],
      metricReaders: [],
      logRecordProcessors: [],
      autoDetectResources: false,
    });
    sdk.start();
    server = createServer((req, res) => {
      seenTraceparent = req.headers["traceparent"] as string | undefined;
      res.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    serverUrl = `http://127.0.0.1:${address.port}/`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await sdk.shutdown();
  });

  beforeEach(() => {
    exporter.reset();
    seenTraceparent = undefined;
  });

  it("creates a child span with attributes and nests under the parent", async () => {
    await withSpan(otel, {
      name: "jackline.tool.call",
      attributes: { "jackline.tool.name": "search" },
      fn: async () =>
        withSpan(otel, {
          name: "jackline.upstream.mcp.call",
          fn: async () => {
            setSpanAttributes({ "jackline.upstream.server_id": "srv_1" });
          },
        }),
    });

    const spans = exporter.getFinishedSpans();
    const parent = spans.find((s) => s.name === "jackline.tool.call");
    const child = spans.find((s) => s.name === "jackline.upstream.mcp.call");
    assert.ok(parent && child);
    assert.equal(parent.attributes["jackline.tool.name"], "search");
    assert.equal(child.attributes["jackline.upstream.server_id"], "srv_1");
    assert.equal(child.spanContext().traceId, parent.spanContext().traceId);
    assert.equal(child.parentSpanContext?.spanId, parent.spanContext().spanId);
  });

  it("records thrown errors and sets ERROR status", async () => {
    await assert.rejects(
      withSpan(otel, {
        name: "jackline.tool.call",
        fn: async () => {
          throw new Error("boom");
        },
      }),
      /boom/,
    );
    const [span] = exporter.getFinishedSpans();
    assert.ok(span);
    assert.equal(span.status.code, SpanStatusCode.ERROR);
    assert.equal(span.events[0]?.name, "exception");
  });

  it("markSpanError records only the error code", async () => {
    await withSpan(otel, {
      name: "jackline.tool.call",
      fn: async () => {
        markSpanError({ name: "JacklineError", code: "INTERNAL" });
      },
    });
    const [span] = exporter.getFinishedSpans();
    assert.ok(span);
    assert.equal(span.status.code, SpanStatusCode.ERROR);
    assert.equal(span.status.message, "INTERNAL");
    assert.equal(span.attributes["jackline.error_code"], "INTERNAL");
  });

  it("tracedFetch injects traceparent from the span active at call time", async () => {
    const doFetch = tracedFetch(otel);
    let callSpanId = "";
    await withSpan(otel, {
      name: "jackline.upstream.mcp.call",
      fn: async () => {
        callSpanId = trace.getActiveSpan()?.spanContext().spanId ?? "";
        await (await doFetch(serverUrl, { headers: { "x-test": "1" } })).text();
      },
    });
    assert.ok(seenTraceparent, "expected traceparent header");
    assert.equal(seenTraceparent.split("-")[2], callSpanId);
  });
});
