/**
 * Stands in for the User's Codex: `installFakeCodex` puts a script that runs this file where litevision looks for
 * Codex. It speaks the part of `codex app-server` litevision uses, in the shapes Codex 0.180.0 answered with, and logs
 * every message it gets to `log.jsonl` in FAKE_CODEX_DIR. `fake.json` there says how it behaves.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { linkLauncher } from "./local-downloads.ts";

/** How one turn goes: it makes an image, Codex's model answers with text instead, the turn fails, or it never ends. */
export type FakeTurn = { revisedPrompt?: string; says?: string; usageLimit?: number; error?: { message: string; codexErrorInfo?: unknown }; hangs?: boolean };

export interface FakeCodexSettings {
  /** Null when Codex is not signed in. Defaults to a ChatGPT Plus account. */
  account?: Record<string, unknown> | null;
  version?: string;
  models?: Array<{ id: string; isDefault?: boolean; efforts?: string[] }>;
  mcpServers?: string[];
  /** Each turn in the order it starts; turns past the last go like the last. */
  turns?: FakeTurn[];
}

export interface FakeCodexMessage {
  pid: number;
  method: string;
  params: any;
}

export interface FakeCodex {
  /** Where Codex keeps the images it makes. */
  images: string;
  /** Every message Codex got with this method, in order. */
  sent(method: string): Promise<FakeCodexMessage[]>;
  set(settings: FakeCodexSettings): Promise<void>;
  /** Takes the fake Codex away, and litevision's pointer to it. */
  remove(): Promise<void>;
}

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export async function installFakeCodex(settings: FakeCodexSettings = {}): Promise<FakeCodex> {
  const dir = await mkdtemp(join(tmpdir(), "litevision-codex-"));
  const binary = join(dir, "codex");
  await linkLauncher(binary, `#!/bin/sh\nFAKE_CODEX_DIR="$(dirname "$0")" exec '${process.execPath}' '${import.meta.path}' "$@"\n`);
  const set = (next: FakeCodexSettings) => writeFile(join(dir, "fake.json"), JSON.stringify(next));
  await set(settings);
  const before = process.env.LITEVISION_CODEX;
  process.env.LITEVISION_CODEX = binary;
  return {
    images: join(dir, "generated_images"),
    async sent(method) {
      const text = await readFile(join(dir, "log.jsonl"), "utf8").catch(() => "");
      const messages = text.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as FakeCodexMessage);
      return messages.filter((message) => message.method === method);
    },
    set,
    async remove() {
      if (before === undefined) delete process.env.LITEVISION_CODEX;
      else process.env.LITEVISION_CODEX = before;
      await rm(dir, { recursive: true, force: true });
    },
  };
}

function serve(dir: string): void {
  const settings = JSON.parse(readFileSync(join(dir, "fake.json"), "utf8")) as FakeCodexSettings;
  const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const models = settings.models ?? [{ id: "gpt-6.3-astra", isDefault: true }, { id: "gpt-6-luna" }, { id: "gpt-5.6-luna" }];
  const turns = settings.turns ?? [{}];
  let threads = 0;
  let started = 0;

  const turn = (threadId: string, turnId: string, input: string, plan: FakeTurn) => {
    const done = (status: string, error: unknown = null) => send({ method: "turn/completed", params: { threadId, turn: { id: turnId, items: [], status, error } } });
    const item = (value: Record<string, unknown>) => send({ method: "item/completed", params: { threadId, turnId, item: value } });
    // A request Codex makes of its client; litevision has nothing to approve, and Codex waits for an answer.
    send({ id: 900 + started, method: "item/commandExecution/requestApproval", params: { threadId, turnId } });
    if (plan.hangs) return;
    if (plan.error !== undefined) {
      send({ method: "error", params: { threadId, turnId, willRetry: false, error: plan.error } });
      return done("failed", { codexErrorInfo: null, additionalDetails: null, ...plan.error });
    }
    const image = { type: "imageGeneration", id: `exec-${turnId}`, revisedPrompt: null, failure: null, generationId: null };
    if (plan.usageLimit !== undefined) {
      item({ ...image, status: "failed", result: "", failure: { type: "usageLimitExceeded", limitId: "codex", resetsAt: plan.usageLimit } });
      return done("completed");
    }
    if (plan.says !== undefined) {
      item({ type: "agentMessage", id: `msg-${turnId}`, text: plan.says, phase: "final_answer" });
      return done("completed");
    }
    const savedPath = join(dir, "generated_images", threadId, `${image.id}.png`);
    mkdirSync(dirname(savedPath), { recursive: true });
    writeFileSync(savedPath, Buffer.from(png, "base64"));
    item({ ...image, status: "completed", revisedPrompt: plan.revisedPrompt ?? JSON.parse(input).prompt, result: png, savedPath });
    // The turn goes on until Codex's model has said it is done, or the client interrupts it.
  };

  const answers: Record<string, (params: any) => unknown> = {
    initialize: () => ({ userAgent: `litevision/${settings.version ?? "0.180.0"} (Mac OS 27.3.0; arm64) unknown (litevision; 0.0.0)`, codexHome: dir }),
    "account/read": () => ({ account: settings.account === undefined ? { type: "chatgpt", email: "user@example.com", planType: "plus" } : settings.account, requiresOpenaiAuth: true }),
    "account/rateLimits/read": () => ({
      rateLimits: { limitId: "codex", primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1798310988 }, secondary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: 1798897788 } },
    }),
    "model/list": () => ({
      data: models.map(({ id, isDefault = false, efforts = ["low", "high"] }) => ({ id, isDefault, hidden: false, supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort })) })),
      nextCursor: null,
    }),
    "config/read": () => ({ config: { mcp_servers: Object.fromEntries((settings.mcpServers ?? []).map((name) => [name, { command: "x" }])) } }),
    "thread/start": () => ({ thread: { id: `thread-${process.pid}-${++threads}` } }),
    "turn/interrupt": () => ({}),
  };

  createInterface({ input: process.stdin })
    .on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      appendFileSync(join(dir, "log.jsonl"), `${JSON.stringify({ pid: process.pid, method: method ?? "answer", params })}\n`);
      if (id === undefined || method === undefined) return;
      if (method === "turn/start") {
        const turnId = `turn-${++started}`;
        send({ id, result: { turn: { id: turnId, status: "inProgress" } } });
        return turn(params.threadId, turnId, params.input[0].text, turns[Math.min(started, turns.length) - 1]!);
      }
      const answer = answers[method];
      send(answer === undefined ? { id, error: { code: -32601, message: `unknown method ${method}` } } : { id, result: answer(params) });
    })
    .on("close", () => process.exit(0));
}

const dir = process.env.FAKE_CODEX_DIR;
if (import.meta.main && dir !== undefined && existsSync(dir)) serve(dir);
