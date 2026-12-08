import assert from "node:assert/strict";
import test from "node:test";

globalThis.window = {
  location: { protocol: "http:", host: "localhost" },
  setTimeout(callback, delay) {
    return setTimeout(callback, delay >= 10_000 ? 15 : delay);
  },
  clearTimeout,
};

const { streamCompleteChat } = await import("../lib/chat-api.ts");

test("a durable command waits for persistence completion instead of treating model done as success", async () => {
  installSocket((socket) => queueMicrotask(() => {
    socket.onmessage?.({ data: JSON.stringify({ type: "done", content: "answer" }) });
    socket.onclose?.();
  }));
  await assert.rejects(streamCompleteChat({ command_id: "durable", session_id: "s", message: "test" }, () => {}),
    (error) => error.name === "ChatStreamError");
});

function installSocket(onSend) {
  globalThis.WebSocket = class FakeWebSocket {
    constructor() {
      queueMicrotask(() => this.onopen?.());
    }

    send() {
      onSend(this);
    }

    close() {}
  };
}

test("an opened stream that stops producing events reaches an error terminal state", async () => {
  installSocket(() => {});

  const result = await Promise.race([
    streamCompleteChat({ session_id: "idle-stream", message: "test", agent: "codex" }, () => {})
      .then(() => ({ kind: "resolved" }))
      .catch((error) => ({ kind: "rejected", error })),
    new Promise((resolve) => setTimeout(() => resolve({ kind: "hung" }), 120)),
  ]);

  assert.equal(result.kind, "rejected", "the UI must not remain streaming forever");
  assert.equal(result.error?.name, "ChatStreamError");
  assert.match(result.error?.message ?? "", /没有收到|未收到|事件/);
});

test("WebSocket switches to the short connection timeout after a server heartbeat", async (t) => {
  const delays = [];
  const originalTimer = window.setTimeout;
  t.mock.method(window, "setTimeout", (callback, delay) => {
    delays.push(delay);
    return originalTimer(callback, delay);
  });
  const events = [];
  installSocket(socket => queueMicrotask(() => {
    socket.onmessage?.({ data: '{"type":"delivery_accepted"}' });
    socket.onmessage?.({ data: '{"type":"heartbeat"}' });
  }));
  await assert.rejects(
    streamCompleteChat({ command_id: "heartbeat", session_id: "session", message: "work", delivery_intent: "queue" }, event => events.push(event.type)),
    { name: "ChatStreamError", code: "chat_stream_idle_timeout" },
  );
  assert.deepEqual(events, ["delivery_accepted", "heartbeat"]);
  assert.ok(delays.includes(360_000));
  assert.equal(delays.at(-1), 55_000);
});

test("a WebSocket failure after request submission does not replay the turn over SSE", async () => {
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("unexpected SSE replay");
  };
  installSocket((socket) => queueMicrotask(() => socket.onclose?.()));

  await assert.rejects(
    streamCompleteChat({ session_id: "closed-stream", message: "test", agent: "codex" }, () => {}),
    (error) => error?.name === "ChatStreamError",
  );
  assert.equal(fetchCalls, 0);
});

test("a client event handling failure does not replay an already submitted turn", async () => {
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("unexpected SSE replay");
  };
  installSocket((socket) => queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify({ type: "content", content: "partial" }) })));

  await assert.rejects(
    streamCompleteChat(
      { session_id: "event-failure", message: "test", agent: "codex" },
      () => { throw new Error("render callback failed"); },
    ),
    (error) => error?.name === "ChatStreamError",
  );
  assert.equal(fetchCalls, 0);
});

test("an explicit completed event remains a successful terminal state", async () => {
  installSocket((socket) => queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify({ type: "completed" }) })));

  await streamCompleteChat({ session_id: "completed-stream", message: "test", agent: "codex" }, () => {});
});

test("connection setup cannot remain pending forever across WebSocket and SSE", async () => {
  globalThis.WebSocket = class NeverOpenedWebSocket {
    close() {}
  };
  globalThis.fetch = async () => new Promise(() => {});

  const result = await Promise.race([
    streamCompleteChat({ session_id: "connecting-stream", message: "test", agent: "codex" }, () => {})
      .then(() => ({ kind: "resolved" }))
      .catch((error) => ({ kind: "rejected", error })),
    new Promise((resolve) => setTimeout(() => resolve({ kind: "hung" }), 120)),
  ]);

  assert.equal(result.kind, "rejected", "connection setup must reach a terminal state");
  assert.equal(result.error?.name, "ChatStreamError");
});

test("an SSE response that stops producing bytes reaches an error terminal state", async () => {
  globalThis.WebSocket = class FailedWebSocket {
    constructor() {
      queueMicrotask(() => this.onerror?.());
    }

    close() {}
  };
  globalThis.fetch = async () => ({
    ok: true,
    body: {
      getReader: () => ({
        read: async () => new Promise(() => {}),
        cancel: async () => undefined,
        releaseLock() {},
      }),
    },
  });

  await assert.rejects(
    streamCompleteChat({ session_id: "idle-sse-stream", message: "test", agent: "codex" }, () => {}),
    (error) => error?.name === "ChatStreamError" && /没有收到/.test(error.message),
  );
});

test("an explicit SSE failure preserves the server diagnostic when the stream ends", async () => {
  globalThis.WebSocket = class FailedWebSocket {
    constructor() { queueMicrotask(() => this.onerror?.()); }
    close() {}
  };
  const failure = { type: "error", content: "codex_turn_preparation: diagnostic-id" };
  globalThis.fetch = async () => new Response(`data: ${JSON.stringify(failure)}\n\n`);
  const events = [];
  await assert.rejects(
    streamCompleteChat({ command_id: "failed", session_id: "session", message: "test" }, (event) => events.push(event)),
    { name: "ChatStreamError", message: failure.content },
  );
  assert.deepEqual(events, [failure]);
});

test("SSE fallback requests and honors the negotiated heartbeat", async (t) => {
  const delays = [];
  const originalTimer = window.setTimeout;
  t.mock.method(window, "setTimeout", (callback, delay) => {
    delays.push(delay);
    return originalTimer(callback, delay);
  });
  globalThis.WebSocket = class FailedWebSocket {
    constructor() { queueMicrotask(() => this.onerror?.()); }
    close() {}
  };
  globalThis.fetch = async url => {
    assert.equal(url, "/api/v1/chat/complete/stream?heartbeat=1");
    return new Response(new ReadableStream({
      start(stream) { stream.enqueue(new TextEncoder().encode('data: {"type":"heartbeat"}\n\n')); },
    }));
  };
  await assert.rejects(
    streamCompleteChat({ command_id: "heartbeat", session_id: "session", message: "work", delivery_intent: "queue" }, () => {}),
    { name: "ChatStreamError", code: "chat_stream_idle_timeout" },
  );
  assert.equal(delays.at(-1), 55_000);
});

test("stopping after SSE headers aborts the open response body", async () => {
  globalThis.WebSocket = class FailedWebSocket {
    constructor() { queueMicrotask(() => this.onerror?.()); }
    close() {}
  };
  let fetchSignal;
  globalThis.fetch = async (_, { signal }) => {
    fetchSignal = signal;
    return new Response(new ReadableStream({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('data: {"type":"session_ready"}\n\n'));
        signal.addEventListener("abort", () => stream.error(signal.reason), { once: true });
      },
    }));
  };
  const controller = new AbortController();
  await assert.rejects(
    streamCompleteChat({ command_id: "stop-sse", session_id: "session", message: "test" }, (event) => {
      assert.equal(event.type, "session_ready");
      controller.abort();
    }, controller.signal),
    { name: "AbortError" },
  );
  assert.equal(fetchSignal.aborted, true);
});
