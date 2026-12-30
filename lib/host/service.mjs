// src/core/service.ts
import { Worker } from "node:worker_threads";
import { randomUUID } from "node:crypto";
async function createKnowledge(env) {
  const worker = new Worker(new URL("./worker.mjs", import.meta.url), {
    workerData: { dir: env.dir, profile: env.profile },
    execArgv: []
  });
  const pending = /* @__PURE__ */ new Map();
  const modelCalls = /* @__PURE__ */ new Map();
  const lifetime = new AbortController();
  let stopped = false;
  const stop = (err) => {
    stopped = true;
    lifetime.abort();
    for (const p of pending.values()) p.fail(err);
    pending.clear();
  };
  worker.on("error", stop);
  worker.on("exit", () => stop(new Error("\u77E5\u8BC6\u5E93\u5DE5\u4F5C\u7EBF\u7A0B\u5DF2\u505C\u6B62")));
  worker.on("message", async (message) => {
    const { id, kind, value, error, code } = message;
    if (kind === "abortModel") {
      modelCalls.get(id)?.abort();
      return;
    }
    if (kind === "vision" || kind === "rerank") {
      const ctrl = new AbortController();
      modelCalls.set(id, ctrl);
      try {
        const signal = AbortSignal.any([ctrl.signal, lifetime.signal]);
        const text = kind === "vision" ? await env.askVision?.(value, signal) : await env.askModel?.(value, signal);
        if (!text) throw Error();
        if (!stopped) worker.postMessage({ kind: "answer", id, value: text });
      } catch {
        if (!stopped)
          worker.postMessage({
            kind: "answer",
            id,
            error: kind === "vision" ? "\u56FE\u7247\u89E3\u6790\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u6240\u9009\u6A21\u578B\u7684\u56FE\u7247\u8F93\u5165\u80FD\u529B\u3001\u51ED\u636E\u548C\u7F51\u7EDC" : "\u6A21\u578B\u91CD\u6392\u5931\u8D25"
          });
      } finally {
        modelCalls.delete(id);
      }
      return;
    }
    if (kind === "credential" || kind === "model") {
      try {
        const signal = pending.get(message.parent)?.signal;
        const response = kind === "credential" ? await env.resolveCredential(value) : await env.askModel?.(
          value,
          signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
        );
        if (!stopped) worker.postMessage({ kind: "answer", id, value: response });
      } catch {
        if (!stopped)
          worker.postMessage({
            kind: "answer",
            id,
            error: kind === "model" ? "\u6A21\u578B\u8C03\u7528\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5 DSH \u5F53\u524D\u6A21\u578B\u4E0E\u51ED\u636E" : "\u51ED\u636E\u4E0D\u53EF\u7528"
          });
      }
      return;
    }
    const p = pending.get(id);
    pending.delete(id);
    if (error) p?.fail(Object.assign(new Error(error), { code }));
    else p?.ok(value);
  });
  function call(op, input = {}, actor, signal) {
    if (stopped) return Promise.reject(new Error("\u77E5\u8BC6\u5E93\u5DF2\u5173\u95ED"));
    const id = randomUUID();
    return new Promise((ok, fail) => {
      const abort = () => {
        pending.delete(id);
        worker.postMessage({ kind: "cancel", id });
        fail(new Error("\u64CD\u4F5C\u53D6\u6D88"));
      };
      if (signal?.aborted) return abort();
      const done = () => signal?.removeEventListener("abort", abort);
      pending.set(id, {
        ok: (v) => {
          done();
          ok(v);
        },
        fail: (e) => {
          done();
          fail(e);
        },
        signal
      });
      signal?.addEventListener("abort", abort, { once: true });
      worker.postMessage({ kind: "call", op, input, actor, id });
    });
  }
  try {
    await call("system.ready");
  } catch (e) {
    await worker.terminate();
    throw e;
  }
  return {
    call,
    async close() {
      if (stopped) return;
      try {
        await call("system.close", {}, void 0, AbortSignal.timeout(1e4));
      } finally {
        stop(new Error("\u77E5\u8BC6\u5E93\u5DF2\u5173\u95ED"));
        await worker.terminate();
      }
    }
  };
}
export {
  createKnowledge
};
