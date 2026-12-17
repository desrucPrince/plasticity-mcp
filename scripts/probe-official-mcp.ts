// Read-only probe of Plasticity's built-in MCP server (Preferences > Network > MCP Server).
// It sends initialize, tools/list and, with --help-topic, one help() call. It never calls
// beginTask, execute, undo or redo, so it cannot change the open document.
//
//   node scripts/probe-official-mcp.ts                 # tools and the server's own description
//   node scripts/probe-official-mcp.ts --help-topic guide
//   PLASTICITY_OFFICIAL_MCP_URL=http://127.0.0.1:8982/mcp node scripts/probe-official-mcp.ts
//
// Exit codes: 0 ok, 2 nothing listening, 3 listening but not an MCP server we can talk to.

const base = process.env.PLASTICITY_OFFICIAL_MCP_URL ?? "http://127.0.0.1:8982";
const helpIndex = process.argv.indexOf("--help-topic");
const helpTopic = helpIndex > 0 ? process.argv[helpIndex + 1] : undefined;

if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/.test(base)) {
  console.error(`Refusing ${base}: the probe only talks to a loopback address.`);
  process.exit(3);
}

type Json = Record<string, unknown>;
let sessionId: string | undefined;
let nextId = 1;

async function rpc(url: string, method: string, params?: Json, notify = false): Promise<Json | undefined> {
  const body: Json = { jsonrpc: "2.0", method, ...(params ? { params } : {}) };
  if (!notify) body.id = nextId++;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (sessionId) headers["mcp-session-id"] = sessionId;
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  sessionId = res.headers.get("mcp-session-id") ?? sessionId;
  if (notify) return undefined;
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const text = await res.text();
  const type = res.headers.get("content-type") ?? "";
  // Streamable HTTP may answer with SSE; take the data line that carries our response.
  const payloads = type.includes("text/event-stream")
    ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim())
    : [text];
  for (const p of payloads) {
    const msg = JSON.parse(p) as Json;
    if (msg.id === body.id) {
      if (msg.error) throw new Error(`${method}: ${JSON.stringify(msg.error)}`);
      return msg.result as Json;
    }
  }
  throw new Error(`${method}: no response with id ${body.id}`);
}

async function findEndpoint(): Promise<{ url: string; init: Json }> {
  const candidates = base.replace(/\/$/, "").endsWith("/mcp") ? [base] : [base, base.replace(/\/$/, "") + "/mcp"];
  let lastError: unknown;
  for (const url of candidates) {
    try {
      sessionId = undefined;
      const init = await rpc(url, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "plasticity-mcp-probe", version: "0.0.1" },
      });
      return { url, init: init ?? {} };
    } catch (error) {
      if ((error as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED") {
        console.error(`Nothing is listening at ${base}. In Plasticity, enable Preferences > Network > MCP Server.`);
        process.exit(2);
      }
      lastError = error;
    }
  }
  console.error(`Something answered at ${base}, but not as an MCP server: ${String(lastError)}`);
  process.exit(3);
}

const { url, init } = await findEndpoint();
await rpc(url, "notifications/initialized", undefined, true);
const tools = ((await rpc(url, "tools/list")) as { tools?: Array<{ name: string; description?: string; inputSchema?: Json }> }).tools ?? [];

const serverInfo = init.serverInfo as Json | undefined;
console.log(JSON.stringify({
  endpoint: url,
  server: serverInfo,
  protocolVersion: init.protocolVersion,
  instructions: typeof init.instructions === "string" ? init.instructions.slice(0, 2000) : undefined,
  tools: tools.map((t) => ({
    name: t.name,
    description: t.description?.split("\n")[0],
    arguments: Object.keys((t.inputSchema?.properties as Json | undefined) ?? {}),
  })),
}, null, 2));

if (helpTopic) {
  if (!tools.some((t) => t.name === "help")) {
    console.error("The server lists no help tool; skipped --help-topic.");
  } else {
    const result = (await rpc(url, "tools/call", { name: "help", arguments: { topic: helpTopic } })) as { content?: Array<{ type: string; text?: string }> };
    for (const part of result.content ?? []) if (part.type === "text") console.log(part.text);
  }
}
