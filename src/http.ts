import { EnvHttpProxyAgent, fetch as undiciFetch } from "undici";

/** How litevision talks to Providers. Production uses `fetch`; tests inject recorded responses. */
export type HttpTransport = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * `fetch`, through the proxy that `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` name, as curl would go. Node's own `fetch`
 * ignores them unless it was started with `NODE_USE_ENV_PROXY=1`, and Claude Code on the web adds the User's key only
 * to requests that go through its proxy (ADR 0018).
 */
export function fetchTransportFor(env: NodeJS.ProcessEnv): HttpTransport {
  const proxied = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].some((name) => env[name]);
  if (!proxied || env.NODE_USE_ENV_PROXY === "1") return (input, init) => fetch(input, init);
  const dispatcher = new EnvHttpProxyAgent();
  return async (input, init) => (await undiciFetch(input, { ...init, dispatcher } as Parameters<typeof undiciFetch>[1])) as unknown as Response;
}

export const fetchTransport: HttpTransport = fetchTransportFor(process.env);
