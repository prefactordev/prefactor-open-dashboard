// Sync-engine failure paths: what the cache does when the upstream times out,
// changes account, deletes an agent, or holds history older than the horizon.
// sync.test.mjs covers the happy path over real HTTP; here fetch is replaced so
// each failure can be placed on an exact request.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSync } from "../server/sync.mjs";

const DAY = 86400e3;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const WINDOW = (days = 30) => ({ start: ago(days * DAY), end: new Date(Date.now() + 1000).toISOString(), agentId: "all" });

/** `count` rows, newest first like the live API, one minute apart. */
const rows = (prefix, agentId, count, { ageMs = 60_000, ...over } = {}) =>
  Array.from({ length: count }, (_, i) => ({
    id: `${prefix}_${String(count - i).padStart(6, "0")}`,
    agent_id: agentId,
    status: "complete",
    schema_name: "ai-sdk:llm",
    started_at: ago(ageMs + i * 60_000),
    finished_at: ago(ageMs + i * 60_000 - 1000),
    payload: {},
    ...over,
  }));

let dataDir;
let up; // the fake upstream's state; tests mutate it between rounds
let requests;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pfdash-fail-"));
  requests = [];
  up = { account: "acct_1", agents: [{ id: "a1", name: "One" }], spans: {}, instances: {}, details: {}, fail: () => null };
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (input) => {
    const url = new URL(input);
    const req = {
      path: url.pathname.replace("/api/v1/", ""),
      agent: url.searchParams.get("agent_id"),
      offset: Number(url.searchParams.get("pagination[offset]") ?? 0),
    };
    requests.push(req);
    const status = up.fail(req);
    if (status) return new Response("{}", { status });
    const page = (all = []) => ({
      summaries: all.slice(req.offset, req.offset + 100),
      pagination: req.offset + 100 < all.length ? { next_page_offset: req.offset + 100 } : {},
    });
    if (req.path === "account") return Response.json({ details: { id: up.account } });
    if (req.path === "agent") return Response.json(page(up.agents));
    if (req.path === "agent_spans") return Response.json(page(up.spans[req.agent]));
    if (req.path === "agent_instance") return Response.json(page(up.instances[req.agent]));
    if (req.path === "alerts/count") return Response.json({ count: 0 });
    if (req.path === "risk_profile") return Response.json({ summaries: [] });
    return Response.json({ details: up.details[req.path.split("/")[1]] ?? {} });
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(dataDir, { recursive: true, force: true });
});

const newSync = () => createSync({ getToken: () => "t", getHost: () => "https://upstream.test", dataDir });

/** Run one full round and wait for it to finish. */
async function round(sync) {
  const before = sync.snapshot(WINDOW()).meta.lastSyncAt;
  await new Promise((r) => setTimeout(r, 2)); // lastSyncAt has millisecond resolution
  sync.onConfigChanged();
  await vi.waitFor(() => expect(sync.snapshot(WINDOW()).meta.lastSyncAt).not.toBe(before), { interval: 2, timeout: 5000 });
  await new Promise((r) => setTimeout(r, 0)); // let the round release its lock
}

describe("backfill failures", () => {
  it("retries a failed page next round instead of leaving a hole in history", async () => {
    up.spans.a1 = rows("sp", "a1", 350);
    up.fail = (r) => (r.path === "agent_spans" && r.offset === 200 ? 429 : null);
    const sync = newSync();
    await round(sync);
    expect(sync.snapshot(WINDOW()).spans).toHaveLength(200);
    expect(sync.snapshot(WINDOW()).meta.historyComplete).toBe(false);

    up.fail = () => null;
    await round(sync);
    expect(sync.snapshot(WINDOW()).spans).toHaveLength(350);
    expect(sync.snapshot(WINDOW()).meta.historyComplete).toBe(true);
  });

  it("steps over a page that never succeeds, so one bad page can't block the rest", async () => {
    up.spans.a1 = rows("sp", "a1", 350);
    up.fail = (r) => (r.path === "agent_spans" && r.offset === 200 ? 500 : null);
    const sync = newSync();
    for (let i = 0; i < 7; i++) await round(sync);
    const snap = sync.snapshot(WINDOW());
    expect(snap.spans).toHaveLength(250); // everything but the 100 rows on the bad page
    expect(snap.meta.historyComplete).toBe(true);
  });

  it("clips the window to what has been fetched while history is incomplete", async () => {
    up.spans.a1 = rows("sp", "a1", 350);
    up.fail = (r) => (r.path === "agent_spans" && r.offset === 200 ? 500 : null);
    const sync = newSync();
    await round(sync);
    const { meta, spans } = sync.snapshot(WINDOW());
    expect(meta.clipped).toBe(true);
    expect(meta.effectiveStart).toBe(spans.map((s) => s.started_at).sort()[0]);
  });

  it("keeps syncing other agents when one fails", async () => {
    up.agents = [{ id: "a1" }, { id: "a2" }];
    up.spans = { a1: rows("x", "a1", 5), a2: rows("y", "a2", 5) };
    up.fail = (r) => (r.agent === "a1" ? 500 : null);
    const sync = newSync();
    await round(sync);
    expect(sync.snapshot(WINDOW()).spans.map((s) => s.agent_id)).toEqual(Array(5).fill("a2"));
  });
});

describe("upstream outage", () => {
  it("reports the error, keeps cached data, and clears the error on recovery", async () => {
    up.spans.a1 = rows("sp", "a1", 5);
    const sync = newSync();
    await round(sync);

    up.fail = (r) => (r.path === "account" ? 401 : null);
    sync.onConfigChanged();
    await vi.waitFor(() => expect(sync.snapshot(WINDOW()).meta.syncError).toContain("401"));
    expect(sync.snapshot(WINDOW()).spans).toHaveLength(5);

    up.fail = () => null;
    await new Promise((r) => setTimeout(r, 5));
    await round(sync);
    expect(sync.snapshot(WINDOW()).meta.syncError).toBeNull();
  });

  it("treats alerts and risk profiles as optional", async () => {
    up.spans.a1 = rows("sp", "a1", 5);
    up.fail = (r) => (r.path === "alerts/count" || r.path === "risk_profile" ? 403 : null);
    const sync = newSync();
    await round(sync);
    const snap = sync.snapshot(WINDOW());
    expect(snap.alerts).toBeNull();
    expect(snap.riskProfiles).toEqual([]);
    expect(snap.spans).toHaveLength(5);
  });
});

describe("account and agent changes", () => {
  it("drops every row from the old account when the token's account changes", async () => {
    up.spans.a1 = rows("old", "a1", 5);
    up.instances.a1 = rows("oldrun", "a1", 2);
    const sync = newSync();
    await round(sync);

    up.account = "acct_2";
    up.agents = [{ id: "b1", name: "Other" }];
    up.spans = { b1: rows("new", "b1", 3) };
    up.instances = {};
    await round(sync);
    const snap = sync.snapshot(WINDOW());
    expect(snap.accountId).toBe("acct_2");
    expect(snap.agents.map((a) => a.id)).toEqual(["b1"]);
    expect(snap.spans.every((s) => s.id.startsWith("new"))).toBe(true);
    expect(snap.instances).toEqual([]);
  });

  it("a deleted agent stops holding history open", async () => {
    up.agents = [{ id: "a1" }, { id: "gone" }];
    up.spans.a1 = rows("sp", "a1", 5);
    up.fail = (r) => (r.agent === "gone" ? 404 : null);
    const sync = newSync();
    await round(sync);
    expect(sync.snapshot(WINDOW()).meta.historyComplete).toBe(false);

    up.agents = [{ id: "a1" }];
    await round(sync);
    expect(sync.snapshot(WINDOW()).meta.historyComplete).toBe(true);
    expect(sync.snapshot(WINDOW()).agents.map((a) => a.id)).toEqual(["a1"]);
  });
});

describe("runs", () => {
  it("applies a status change, with the finish time normalised to UTC", async () => {
    const [run] = rows("run", "a1", 1, { status: "active", finished_at: null });
    up.instances.a1 = [run];
    const sync = newSync();
    await round(sync);
    expect(sync.snapshot(WINDOW()).instances[0]).toMatchObject({ status: "active", finished_at: null });

    up.instances.a1 = [{ ...run, status: "terminated", termination_reason: "loop", finished_at: "2026-08-02T01:00:00+10:00" }];
    await round(sync);
    expect(sync.snapshot(WINDOW()).instances[0]).toMatchObject({
      status: "terminated",
      termination_reason: "loop",
      finished_at: "2026-08-01T15:00:00.000Z",
    });
  });

  it("pages through a long run history", async () => {
    up.instances.a1 = rows("run", "a1", 250);
    const sync = newSync();
    await round(sync);
    expect(sync.snapshot(WINDOW()).instances).toHaveLength(250);
    expect(sync.snapshot(WINDOW()).meta.historyComplete).toBe(true);
  });

  it("retries quality detail after a failure, then gives up after three", async () => {
    up.instances.a1 = rows("run", "a1", 2);
    const [flaky, broken] = up.instances.a1.map((r) => r.id);
    up.details[flaky] = { quality_payload: { score: 1 } };
    up.fail = (r) => (r.path.startsWith("agent_instance/") ? 500 : null);
    const sync = newSync();
    await round(sync);
    expect(sync.snapshot(WINDOW()).meta.detailChecked).toBe(0);

    up.fail = (r) => (r.path === `agent_instance/${broken}` ? 500 : null);
    for (let i = 0; i < 4; i++) await round(sync);
    expect(sync.snapshot(WINDOW()).instances.find((i) => i.id === flaky).quality_payload).toEqual({ score: 1 });
    expect(requests.filter((r) => r.path === `agent_instance/${broken}`)).toHaveLength(3);
  });
});

describe("fetch horizon (90 days)", () => {
  it("never keeps rows older than the horizon, and says the window is limited", async () => {
    up.spans.a1 = [...rows("new", "a1", 150), ...rows("anc", "a1", 3000, { ageMs: 200 * DAY })];
    const sync = newSync();
    await round(sync);
    const snap = sync.snapshot(WINDOW(365));
    expect(snap.spans).toHaveLength(150);
    expect(snap.meta).toMatchObject({ historyComplete: true, horizonLimited: true, horizonDays: 90 });
  });

  it("goes quiet on an agent whose runs are all older than the horizon", async () => {
    up.instances.a1 = rows("run", "a1", 3, { ageMs: 200 * DAY });
    const sync = newSync();
    await round(sync);
    const updates = vi.fn();
    sync.events.on("update", updates);
    await round(sync);
    expect(updates).not.toHaveBeenCalled();
  });

  it("doesn't re-walk a dormant agent's whole history every round", async () => {
    up.spans.a1 = rows("sp", "a1", 1000, { ageMs: 200 * DAY });
    const sync = newSync();
    await round(sync);
    requests.length = 0;
    await round(sync);
    expect(requests.filter((r) => r.path === "agent_spans")).toHaveLength(1);
  });
});

describe("projection shapes", () => {
  it("reads the request/response shape, counting cached tokens in the prompt", async () => {
    const [span] = rows("sp", "a1", 1, {
      payload: { request: { model: "claude-opus-5-6" } },
      result_payload: {
        response: {
          stop_reason: "toolUse",
          usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 40, cache_creation_input_tokens: 10, total_tokens: 170 },
        },
      },
    });
    // A turn repeats the sum of its calls; reading it too would double the cost.
    const turn = { ...rows("turn", "a1", 1)[0], payload: {}, result_payload: { usage: { input_tokens: 100, output_tokens: 20 } } };
    up.spans.a1 = [span, turn];
    const sync = newSync();
    await round(sync);
    const byId = Object.fromEntries(sync.snapshot(WINDOW()).spans.map((s) => [s.id, s.payload]));
    expect(byId[span.id]).toEqual({
      token_usage: { prompt_tokens: 150, completion_tokens: 20, total_tokens: 170, cache_read_tokens: 40, cache_write_tokens: 10 },
      inputs: { ai: { model: { id: "claude-opus-5-6" } } },
      outputs: { ai: { finishReason: { unified: "toolUse" } } },
    });
    expect(byId[turn.id].token_usage).toBeUndefined();
  });

  it("reads the Anthropic-style model and stop reason, and object sensitive labels", async () => {
    const payload = {
      inputs: { model: "claude-sonnet-5-6", secret: { $sensitive: "string", labels: [{ odd: 1 }], value: "hunter2" } },
      outputs: { stop_reason: "end_turn" },
      token_usage: {},
    };
    up.spans.a1 = rows("sp", "a1", 1, { payload, started_at: "not a date" }).concat(rows("ok", "a1", 1, { payload }));
    const sync = newSync();
    await round(sync);
    const { spans } = sync.snapshot(WINDOW());
    expect(spans).toHaveLength(1); // the undated span can't be placed in any window
    expect(spans[0].sensitive_labels).toEqual(["unlabelled"]);
    expect(spans[0].payload).toEqual({
      token_usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      inputs: { ai: { model: { id: "claude-sonnet-5-6" } } },
      outputs: { ai: { finishReason: { unified: "end_turn" } } },
    });
    expect(JSON.stringify(spans)).not.toContain("hunter2");
  });
});

describe("restart", () => {
  const cachePath = () => join(dataDir, "cache-v1.json");
  let signalsBefore;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval"] }); // start() never clears its intervals
    signalsBefore = ["SIGINT", "SIGTERM"].map((s) => [s, process.listeners(s)]);
  });
  afterEach(() => {
    vi.useRealTimers();
    for (const [signal, before] of signalsBefore)
      for (const l of process.listeners(signal)) if (!before.includes(l)) process.removeListener(signal, l);
  });

  it("serves the saved cache at once, before the upstream answers", async () => {
    up.spans.a1 = rows("sp", "a1", 5);
    await round(newSync());
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const restarted = newSync();
    restarted.start();
    expect(restarted.snapshot(WINDOW()).spans).toHaveLength(5);
    expect(restarted.snapshot(WINDOW()).meta.historyComplete).toBe(true);
  });

  it.each([
    ["truncated", () => '{"projectionVersion":3,"spans":['],
    ["from an older projection", (raw) => JSON.stringify({ ...JSON.parse(raw), projectionVersion: 2 })],
  ])("discards a cache that is %s and refetches", async (_name, corrupt) => {
    up.spans.a1 = rows("sp", "a1", 5);
    await round(newSync());
    await writeFile(cachePath(), corrupt(await readFile(cachePath(), "utf8")));
    const restarted = newSync();
    restarted.start();
    expect(restarted.snapshot(WINDOW()).spans).toHaveLength(0);
    await vi.waitFor(() => expect(restarted.snapshot(WINDOW()).spans).toHaveLength(5));
  });

  it("saves unsaved work on SIGTERM before exiting", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {});
    up.instances.a1 = rows("run", "a1", 1);
    up.details[up.instances.a1[0].id] = { quality_payload: { score: 0.5 } };
    const sync = newSync();
    sync.start();
    await vi.waitFor(() => expect(sync.snapshot(WINDOW()).meta.detailChecked).toBe(1));
    process.listeners("SIGTERM").at(-1)();
    expect(exit).toHaveBeenCalledWith(0);
    expect(JSON.parse(await readFile(cachePath(), "utf8")).instances[0].quality_payload).toEqual({ score: 0.5 });
  });
});
