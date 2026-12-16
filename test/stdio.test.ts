import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { version } from "../package.json";
import { catalog } from "../src/local/catalog.ts";
import { runtimePlatform } from "../src/local/hardware.ts";
import { installFakeRuntime } from "./harness.ts";

let root: string;
let bundle: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "litevision-stdio-"));
  bundle = join(root, "cli.js");
  // Same bundle `npm run build` ships, run on Node the way `npx -y litevision` would.
  execFileSync(process.execPath, ["build", join(import.meta.dir, "../src/cli.ts"), "--target", "node", "--outfile", bundle]);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

test("the built CLI serves MCP over stdio on Node", async () => {
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({ command: "node", args: [bundle], env: { PATH: process.env.PATH ?? "", HOME: root } }),
  );
  try {
    expect(client.getServerVersion()).toMatchObject({ name: "litevision", version });

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("generate_image");

    const result = await client.callTool({ name: "generate_image", arguments: { prompt: "a red fox" } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("open_settings");
  } finally {
    await client.close();
  }
});

test("the Runtime the server started stops when its client goes away", async () => {
  const home = join(root, "runtime-user");
  const dirs = { home: join(home, ".litevision"), output: join(home, "litevision", "outputs") };
  await mkdir(dirs.home, { recursive: true });
  const config = {
    providers: [{ id: "local" }],
    models: [{ alias: "flux3", provider: "local", modelId: "flux3-klein", protocol: "sdcpp" }],
    defaultImageModel: "flux3",
  };
  await writeFile(join(dirs.home, "config.json"), JSON.stringify(config));
  await installFakeRuntime(dirs, catalog);

  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: "node", args: [bundle], env: { PATH: process.env.PATH ?? "", HOME: home } }));
  // Without waiting: the built CLI polls a Job every 3 s, and the Runtime is up before the Job is sent.
  const result = await client.callTool({ name: "generate_image", arguments: { prompt: "a red fox", wait: false } });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  const log = join(dirs.home, "runtime", catalog.runtime[runtimePlatform()!].tag, "log.jsonl");
  for (const deadline = Date.now() + 5_000; Date.now() < deadline && !(await readFile(log, "utf8").catch(() => "")).includes('"generate"'); ) await Bun.sleep(10);
  const { runtimePid: pid } = JSON.parse(await readFile(join(dirs.home, "runtime.json"), "utf8")) as { runtimePid: number };
  expect(() => process.kill(pid, 0)).not.toThrow();

  await client.close();
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && (() => { try { process.kill(pid, 0); return true; } catch { return false; } })()) await Bun.sleep(20);
  expect(() => process.kill(pid, 0)).toThrow();
});

test("the built CLI sends Provider requests through the proxy its environment names, as Claude Code on the web needs to add the key", async () => {
  // Node's own fetch ignores HTTPS_PROXY, so the platform's proxy would never see the request it adds the key to.
  const tunnels: string[] = [];
  const seen: IncomingMessage[] = [];
  const proxy = createServer(async (request, response) => {
    seen.push(request);
    response.setHeader("content-type", "application/json");
    response.end(await readFile(join(import.meta.dir, "fixtures/openai/generations.json")));
  });
  // Opens the tunnel and answers what comes through it itself, standing in for the Provider.
  proxy.on("connect", (request: IncomingMessage, socket) => {
    tunnels.push(request.url ?? "");
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    proxy.emit("connection", socket);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;

  const home = join(root, "proxied-user");
  await mkdir(home, { recursive: true });
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: "node",
      args: [bundle],
      env: { PATH: process.env.PATH ?? "", HOME: home, CLAUDE_CODE_REMOTE: "true", HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl },
    }),
  );
  try {
    await client.callTool({ name: "set_provider", arguments: { id: "openai", base_url: "http://images.provider.test/v1" } });
    await client.callTool({ name: "set_model", arguments: { alias: "gpt-image", provider: "openai", model_id: "gpt-image-1", protocol: "openai-images", default: true } });
    const result = await client.callTool({ name: "generate_image", arguments: { prompt: "a red fox" } });

    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    expect(tunnels).toEqual(["images.provider.test:80"]);
    expect(seen.map((request) => `${request.headers.host}${request.url}`)).toEqual(["images.provider.test/v1/images/generations"]);
    expect(seen[0]!.headers.authorization).toBe("Bearer litevision-placeholder");
  } finally {
    await client.close();
    proxy.close();
  }
}, 30_000);
