import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import ts from "typescript";

test("shows first text immediately and flushes the whole burst when Codex finishes", async t => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "s", message: "run", agent: "codex", delivery_intent: "queue" });
  const { emit, resolve } = h.calls[0];
  assert.equal(h.records()[id].health, "connecting");
  emit({ type: "content", content: "首" });
  assert.equal(h.records()[id].events[0].content, "首");
  for (let i = 0; i < 512; i++) emit({ type: "content", content: String(i) });
  emit({ type: "done", content: "最终正文" });
  assert.equal(h.records()[id].events.length, 514);
  assert.equal(h.records()[id].status, "streaming");
  emit({ type: "completed" });
  resolve();
  await h.settle();
  assert.equal(h.records()[id].terminalReason, "completed");
});

test("a committed receipt is immediately visible and transport recovery reuses the command", async t => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "s", message: "run", delivery_intent: "queue" });
  h.calls[0].emit({ type: "delivery_accepted", metadata: { command_id: id, position: 1 } });
  assert.equal(h.records()[id].lastEventType, "delivery_accepted");
  assert.equal(h.records()[id].status, "streaming");
  h.calls[0].reject(new Error("connection lost"));
  await h.settle();
  await h.advance(61);
  h.context.retryStream(id);
  assert.equal(h.calls[1].request.command_id, id);
  assert.equal(h.calls[1].request.recover_only, true);
  assert.equal(h.calls[1].request.message, "");
  h.calls[1].emit({ type: "completed" }); h.calls[1].resolve(); await h.settle();
});

test("transport heartbeats do not clear a quiet model or enter the event history", async t => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "session", message: "work", delivery_intent: "queue" });
  h.calls[0].emit({ type: "delivery_started" });
  await h.advance(44_000);
  h.calls[0].emit({ type: "heartbeat" });
  await h.advance(6_100);
  assert.equal(h.records()[id].connectionHeartbeat, true);
  assert.equal(h.records()[id].health, "quiet");
  assert.equal(h.records()[id].lastEventType, "delivery_started");
  assert.deepEqual(h.records()[id].events.map(event => event.type), ["delivery_started"]);
});

test("Debug records browser milestones once and keeps completed last", async t => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "s", message: "run", debug_trace: true, trace_id: "fixture" });
  const { emit, resolve } = h.calls[0];
  emit({ type: "delivery_accepted" });
  emit({ type: "content", content: "" });
  emit({ type: "done", content: "最终正文" });
  emit({ type: "completed" });
  resolve(); await h.settle();
  const record = h.records()[id];
  assert.deepEqual(record.events.filter(item => item.debug_trace).map(item => item.debug_trace.stage),
    ["browser_submit", "browser_delivery_accepted", "browser_first_content", "browser_done", "browser_completed"]);
  assert.equal(record.lastEventType, "completed");
});

test("queued and steered input do not complete the active task or schedule retries", async (t) => {
  const h = mount(t);
  h.context.startStream({ session_id: "session", message: "A", delivery_intent: "queue" });
  const queued = h.context.startStream({ session_id: "session", message: "B", delivery_intent: "queue" });
  assert.equal(h.records()[queued].deliveryState, "queued");
  h.calls[1].emit({ type: "delivery_queued" });
  h.calls[1].emit({ type: "delivery_held" }); h.calls[1].resolve(); await h.settle();
  assert.equal(h.records()[queued].deliveryState, "held"); assert.equal(h.records()[queued].retryAt, undefined);
  const steered = h.context.startStream({ session_id: "session", message: "C", delivery_intent: "steer" });
  h.calls[2].emit({ type: "delivery_steered" }); h.calls[2].resolve(); await h.settle();
  assert.equal(h.records()[steered].deliveryState, "steered");
  assert.equal(h.events.filter(type => type === "aiagent:chat-stream-complete").length, 0);
  h.calls[0].emit({ type: "completed" }); h.calls[0].resolve(); await h.settle();
  assert.equal(h.events.filter(type => type === "aiagent:chat-stream-complete").length, 1);
});

test("queued input becomes an ordinary running stream only after server admission", async (t) => {
  const h = mount(t);
  h.context.startStream({ session_id: "session", message: "A", delivery_intent: "queue" });
  const id = h.context.startStream({ session_id: "session", message: "B", delivery_intent: "queue" });
  h.calls[1].emit({ type: "delivery_queued" }); await h.advance(61);
  assert.equal(h.records()[id].deliveryState, "queued");
  h.calls[1].emit({ type: "delivery_started" }); await h.advance(61);
  assert.equal(h.records()[id].deliveryState, undefined);
  h.calls[0].resolve(); h.calls[1].resolve(); await h.settle();
});

test("goal execution rejects concurrent delivery instead of silently queuing it", async (t) => {
  const h = mount(t);
  h.context.startStream({ session_id: "session", message: "goal", goal: { action: "start", objective: "work" } });
  assert.throws(() => h.context.startStream({ session_id: "session", message: "B", delivery_intent: "queue" }), /目标模式/);
  assert.equal(h.calls.length, 1); h.calls[0].resolve(); await h.settle();
});

const source = ts.transpileModule(fs.readFileSync(new URL("../components/chat/ChatStreamProvider.tsx", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function mount(t, pointers = []) {
  let now = 1000;
  let records = {};
  const timers = new Map();
  const effects = [];
  const calls = [];
  const events = [];
  const removedPointers = [];
  let timerId = 0;
  t.mock.method(Date, "now", () => now);
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = {
    confirm: () => true,
    setTimeout(fn, delay) { timers.set(++timerId, { fn, at: now + delay }); return timerId; },
    setInterval(fn, delay) { timers.set(++timerId, { fn, at: now + delay, interval: delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    clearInterval(id) { timers.delete(id); },
    dispatchEvent(event) { events.push(event.type); },
  };
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  const react = {
    createContext: () => ({ Provider: "provider" }),
    useRef: (current) => ({ current }),
    useState: (initial) => [initial, (next) => { records = next; }],
    useEffect: (fn) => { effects.push(fn); },
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  };
  const api = {
    CHAT_STREAM_QUIET_AFTER_MS: 30000,
    getChatRuntimeId: () => "test-runtime",
    heartbeatCodexRuntime: async () => {},
    cancelChatCommand: async () => ({ accepted: true }),
    streamCompleteChat(request, emit, signal) {
      return new Promise((resolve, reject) => {
        calls.push({ request, emit, resolve, reject });
        signal.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")));
      });
    },
  };
  const module = { exports: {} };
  new Function("require", "module", "exports", source)((name) => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return { jsx: (_, props) => props.value };
    if (name === "@/lib/chat-command-recovery") return { readRecoveryPointers: () => pointers, saveRecoveryPointer() {}, removeRecoveryPointer(id) { removedPointers.push(id); } };
    return api;
  }, module, module.exports);
  const context = module.exports.ChatStreamProvider({ children: null });
  const cleanups = effects.map((effect) => effect());
  t.after(async () => {
    cleanups.forEach((cleanup) => cleanup?.());
    await new Promise((resolve) => setImmediate(resolve));
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const advance = async (ms) => {
    const target = now + ms;
    while (true) {
      const next = [...timers.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, timer] = next;
      now = timer.at;
      if (timer.interval) timer.at += timer.interval;
      else timers.delete(id);
      timer.fn();
      await settle();
    }
    now = target;
  };
  const fail = async () => { calls.at(-1).reject(new Error("Selected model is at capacity.")); await settle(); await advance(60); };
  return { context, calls, events, removedPointers, advance, settle, fail, records: () => records };
}

test("goal failures never replay automatically or through generic retry", async (t) => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "goal-session", message: "work", goal: { action: "start", objective: "outcome" } });
  await h.fail();
  assert.equal(h.records()[id].retryAt, undefined);
  await h.advance(21000);
  h.context.retryStream(id);
  await h.settle();
  assert.equal(h.calls.length, 1);
});

test("goal error event followed by transport close does not schedule replay", async (t) => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "goal-session", message: "continue", goal: { action: "resume", expected_version: 3 } });
  h.calls[0].emit({ type: "error", content: "interrupted" });
  h.calls[0].resolve();
  await h.settle();
  await h.advance(21000);
  assert.equal(h.records()[id].retryAt, undefined);
  assert.equal(h.calls.length, 1);
});

test("failure retries after 20 seconds with the same turn, attachments, model and selected skill version", async (t) => {
  const h = mount(t);
  const request = { session_id: "session", message: "hello", attachment_ids: ["image"], code_project_id: 3, codex_model_id: "model", skill_invocation: { id: "grill-me", version: "original-version" } };
  const id = h.context.startStream(request);
  await h.fail();
  assert.equal(h.records()[id].retryAt, 21000);
  await h.advance(19939);
  assert.equal(h.calls.length, 1);
  await h.advance(1);
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.calls[1].request, h.calls[0].request);
  assert.equal(h.calls[0].request.command_id, id);
  assert.deepEqual(Object.keys(h.records()), [id]);
  assert.equal(h.records()[id].status, "streaming");
});

test("immediate retry consumes the pending timer and double clicks send once", async (t) => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "session", message: "hello" });
  await h.fail();
  h.context.retryStream(id);
  h.context.retryStream(id);
  await h.advance(21000);
  assert.equal(h.calls.length, 2);
});

test("dismissing a failed turn removes the attempt and its refresh recovery pointer", async (t) => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "session", message: "hello" });
  await h.fail();
  h.context.dismissFailedStream(id);
  assert.equal(h.records()[id], undefined);
  assert.deepEqual(h.removedPointers, [id]);
  await h.advance(21000);
  assert.equal(h.calls.length, 1);
  h.context.retryStream(id);
  assert.equal(h.calls.length, 1);
});

test("user stop does not schedule automatic retry", async (t) => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "session", message: "hello" });
  h.context.cancelStream(id);
  await h.settle();
  await h.advance(21000);
  assert.equal(h.records()[id].status, "stopped");
  assert.equal(h.calls.length, 1);
});

test("a new turn cancels the preceding failed turn's timer", async (t) => {
  const h = mount(t);
  h.context.startStream({ session_id: "session", message: "hello" });
  await h.fail();
  h.context.startStream({ session_id: "session", message: "new question" });
  h.calls.at(-1).resolve();
  await h.settle();
  await h.advance(21000);
  assert.equal(h.calls.length, 2);
});

test("an error event followed by normal transport close is failed, not completed", async (t) => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "session", message: "hello" });
  h.calls[0].emit({ type: "error", content: "capacity" });
  h.calls[0].resolve();
  await h.settle();
  assert.equal(h.records()[id].status, "error");
  assert.equal(h.records()[id].retryAt, undefined);
  assert.ok(h.events.includes("aiagent:chat-stream-failed"));
  assert.ok(!h.events.includes("aiagent:chat-stream-complete"));
});

test("a server error plus transport failure stops replaying an uncertain command", async (t) => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "session", message: "hello" });
  h.calls[0].emit({ type: "error", content: "Result unknown" });
  await h.fail();
  await h.advance(21000);
  assert.equal(h.calls.length, 1);
  assert.equal(h.records()[id].retryAt, undefined);
  assert.equal(h.records()[id].errorMessage, "Result unknown");
  assert.equal(h.records()[id].terminalReason, "server_error");
  assert.deepEqual(h.removedPointers, [id]);
});

test("refresh restores only the original command identity without resending the message", async (t) => {
  const h = mount(t, [{ command_id: "accepted", session_id: "session", saved_at: 1000 }]);
  await h.advance(1);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].request.command_id, "accepted");
  assert.equal(h.calls[0].request.recover_only, true);
  assert.equal(h.calls[0].request.message, "");
});

test("explicit retry after server failure creates a new command and preserves the request", async (t) => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "session", message: "work", attachment_ids: ["file"], codex_model_id: "model" });
  h.calls[0].emit({ type: "error", content: "runtime failed" });
  h.calls[0].resolve();
  await h.settle();
  await h.advance(60);
  assert.equal(h.records()[id].serverRejected, true);
  assert.equal(h.calls.length, 1);
  h.context.retryStream(id);
  h.context.retryStream(id);
  assert.equal(h.calls.length, 2);
  assert.notEqual(h.calls[1].request.command_id, h.calls[0].request.command_id);
  assert.deepEqual(h.calls[1].request.attachment_ids, ["file"]);
  assert.equal(h.calls[1].request.message, "work");
  assert.equal(h.calls[1].request.codex_model_id, "model");
  h.calls[1].emit({ type: "completed", content: "done" });
  h.calls[1].resolve();
  await h.settle();
  assert.ok(h.removedPointers.includes(id));
  assert.ok(h.removedPointers.includes(h.calls[1].request.command_id));
});

test("declining reexecution never submits a new operation", async (t) => {
  const h = mount(t);
  const id = h.context.startStream({ session_id: "session", message: "work" });
  h.calls[0].emit({ type: "error", content: "failed" });
  h.calls[0].resolve();
  await h.settle();
  window.confirm = () => false;
  h.context.retryStream(id);
  assert.equal(h.calls.length, 1);
});

test("restored commands cannot reexecute without the original message", async (t) => {
  const h = mount(t, [{ command_id: "accepted", session_id: "session", saved_at: 1000 }]);
  await h.advance(1);
  h.calls[0].emit({ type: "error", content: "failed" });
  h.calls[0].resolve();
  await h.settle();
  h.context.retryStream("accepted");
  assert.equal(h.calls.length, 1);
  assert.equal(h.records().accepted.terminalReason, "server_error");
  assert.deepEqual(h.removedPointers, ["accepted"]);
});

test("an inconclusive recovery stops querying and leaves the same session open for a new message", async (t) => {
  const h = mount(t, [{ command_id: "interrupted", session_id: "session", saved_at: 1000 }]);
  await h.advance(1);
  h.calls[0].emit({ type: "error", content: "结果待确认", metadata: { outcome_unknown: true } });
  h.calls[0].reject(new Error("socket closed"));
  await h.settle();
  h.context.retryStream("interrupted");
  await h.advance(21000);
  assert.equal(h.records().interrupted.terminalReason, "result_unknown");
  assert.equal(h.calls.length, 1);
  h.context.startStream({ session_id: "session", message: "next question", delivery_intent: "queue" });
  h.calls[1].emit({ type: "completed" });
  h.calls[1].resolve();
  await h.settle();
  assert.equal(h.calls[1].request.session_id, "session");
});

test("success and other sessions cannot trigger or cancel the failed session's retry", async (t) => {
  const h = mount(t);
  h.context.startStream({ session_id: "failed-session", message: "hello" });
  await h.fail();
  const successId = h.context.startStream({ session_id: "other-session", message: "other question" });
  h.calls.at(-1).resolve();
  await h.settle();
  await h.advance(21000);
  assert.equal(h.records()[successId].status, "done");
  assert.equal(h.records()[successId].retryAt, undefined);
  assert.equal(h.calls.length, 3);
  assert.equal(h.calls[2].request.session_id, "failed-session");
});
