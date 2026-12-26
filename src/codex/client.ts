import { spawn, type ChildProcess } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { version as litevisionVersion } from "../../package.json";

/**
 * Runs the User's Codex as `codex app-server`, the interface Codex gives other programs: JSON messages, one per line,
 * over stdin and stdout. Codex signs its own requests in, so litevision never reads the User's ChatGPT login. Only
 * fields of its stable interface are used, so an update of Codex should not break it.
 */

/** Codex cannot be run, or stopped answering. */
export class CodexUnavailable extends Error {}

const installHint = "Ask the User to install it (`npm install -g @openai/codex`) and sign in with their ChatGPT account (`codex login`).";

const executableNames = process.platform === "win32" ? ["codex.exe", "codex.cmd"] : ["codex"];

/** Where the ChatGPT desktop app keeps the Codex it ships, for a User who has only the app. */
const inDesktopApp = process.platform === "darwin" ? ["/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"] : [];

/** The Codex to run: `LITEVISION_CODEX`, else the first on the PATH, else the desktop app's. */
async function findCodex(): Promise<string> {
  const chosen = process.env.LITEVISION_CODEX;
  const onPath = (process.env.PATH ?? "").split(delimiter).filter((folder) => folder !== "").flatMap((folder) => executableNames.map((name) => join(folder, name)));
  for (const candidate of chosen ? [chosen] : [...onPath, ...inDesktopApp]) {
    if (await access(candidate, constants.X_OK).then(() => true, () => false)) return candidate;
  }
  throw new CodexUnavailable(chosen ? `There is no Codex at ${chosen}, which LITEVISION_CODEX names. ${installHint}` : `Codex was not found on this computer. ${installHint}`);
}

export interface CodexNotification {
  method: string;
  params: unknown;
}

/** One running Codex. Close it when done: it serves this caller alone. */
export class CodexClient {
  /** Codex's own version, e.g. `0.180.0`; undefined when it does not say. */
  version: string | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  private readonly listeners = new Set<(notification: CodexNotification) => void>();
  private readonly failureListeners = new Set<(error: Error) => void>();
  /** The end of what Codex wrote to stderr, for when it stops unexpectedly. */
  private log = "";
  private failure: Error | undefined;

  private constructor(private readonly child: ChildProcess) {
    child.stderr!.setEncoding("utf8").on("data", (text: string) => (this.log = (this.log + text).slice(-2000)));
    child.stdin!.on("error", () => {}); // A Codex that stopped is reported by its exit.
    child.once("error", (error) => this.fail(new CodexUnavailable(`Codex could not be started: ${error.message}`)));
    child.once("exit", () => this.fail(new CodexUnavailable(`Codex stopped unexpectedly.${this.log.trim() === "" ? "" : ` Its log ends: ${this.log.trim()}`}`)));
    createInterface({ input: child.stdout! }).on("line", (line) => this.receive(line));
  }

  static async start(): Promise<CodexClient> {
    const binary = await findCodex();
    // Windows runs npm's codex.cmd only through a shell; the arguments are fixed, so nothing in them needs escaping.
    const shell = binary.endsWith(".cmd");
    // A neutral folder, so no project's instructions reach Codex.
    const child = spawn(shell ? `"${binary}"` : binary, ["app-server"], { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"], shell, windowsHide: true });
    const client = new CodexClient(child);
    try {
      const answer = (await client.request("initialize", { clientInfo: { name: "litevision", title: "litevision", version: litevisionVersion }, capabilities: null })) as { userAgent?: string };
      client.version = /^[^/]*\/(\d+\.\d+\.\d+\S*)/.exec(answer?.userAgent ?? "")?.[1];
      client.write({ method: "initialized", params: {} });
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }

  /** Sends a request and resolves with Codex's answer; rejects with the error it gives, or when Codex stops. */
  request(method: string, params: unknown): Promise<unknown> {
    if (this.failure !== undefined) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }

  /** Hears every notification, and `onFailure` once if Codex stops; call what it returns to stop listening. */
  listen(listener: (notification: CodexNotification) => void, onFailure: (error: Error) => void): () => void {
    this.listeners.add(listener);
    this.failureListeners.add(onFailure);
    if (this.failure !== undefined) onFailure(this.failure);
    return () => {
      this.listeners.delete(listener);
      this.failureListeners.delete(onFailure);
    };
  }

  /** Stops Codex, and with it any turn still running. It also stops by itself when litevision's process ends. */
  close(): void {
    this.fail(new CodexUnavailable("litevision stopped Codex."));
    this.child.stdin!.end();
    this.child.kill();
  }

  private write(message: unknown): void {
    this.child.stdin!.write(`${JSON.stringify(message)}\n`);
  }

  private receive(line: string): void {
    let message: { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message?: string } };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method === undefined) {
      const waiting = this.pending.get(message.id as number);
      this.pending.delete(message.id as number);
      if (message.error !== undefined) waiting?.reject(new Error(message.error.message ?? "Codex gave no reason."));
      else waiting?.resolve(message.result);
    } else if (message.id !== undefined) {
      // Codex asks its client to approve or do something. litevision lets it do nothing but make images.
      this.write({ id: message.id, error: { code: -32601, message: "litevision does not support this request." } });
    } else {
      for (const listener of [...this.listeners]) listener({ method: message.method, params: message.params });
    }
  }

  private fail(error: Error): void {
    if (this.failure !== undefined) return;
    this.failure = error;
    for (const { reject } of this.pending.values()) reject(error);
    this.pending.clear();
    for (const listener of [...this.failureListeners]) listener(error);
  }
}
