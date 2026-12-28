import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { z } from "zod";
import { redactSensitiveValue } from "./security";

const serverConfigSchema = z.array(z.object({
  id: z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/i),
  name: z.string().trim().min(1).max(100),
  transport: z.enum(["http", "docker-stdio"]).default("http"),
  url: z.string().url().max(2_000).optional(),
  token_env: z.string().regex(/^VORTEX_MCP_SERVER_TOKEN_[A-Z0-9_]+$/).optional(),
  image: z.string().max(240).optional(),
  command: z.string().max(200).optional(),
  args: z.array(z.string().max(500)).max(40).default([]),
  read_only_tools: z.array(z.string().min(1).max(100)).max(50).default([]),
}).strict().superRefine((server, context) => {
  if (server.transport === "http" && !server.url) context.addIssue({ code: "custom", message: "HTTP MCP server requires url." });
  if (server.transport === "docker-stdio" && (!server.image || !server.command)) context.addIssue({ code: "custom", message: "Docker stdio MCP server requires image and command." });
  if (server.transport === "docker-stdio" && server.token_env) context.addIssue({ code: "custom", message: "Docker stdio servers cannot receive host bearer tokens." });
})).max(10);

export type ConfiguredMcpServer = z.infer<typeof serverConfigSchema>[number];

export function getConfiguredMcpServers() {
  const raw = process.env.VORTEX_MCP_SERVERS?.trim();
  if (!raw) return [] as ConfiguredMcpServer[];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("VORTEX_MCP_SERVERS must be a JSON array of configured MCP servers.");
  }
  const result = serverConfigSchema.safeParse(parsed);
  if (!result.success) throw new Error(`VORTEX_MCP_SERVERS is invalid: ${result.error.issues.map((issue) => issue.message).join("; ")}`);
  for (const server of result.data) {
    if (server.transport === "http") {
      const url = new URL(server.url as string);
      const localHost = ["localhost", "127.0.0.1", "::1"].includes(url.hostname.toLowerCase());
      if ((url.protocol !== "http:" && url.protocol !== "https:") || (url.protocol === "http:" && !localHost) || url.username || url.password) {
        throw new Error(`MCP server ${server.id} must use HTTPS, or HTTP on a loopback address, without embedded credentials.`);
      }
    } else if (!/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,240}$/.test(server.image as string) || !/^[A-Za-z0-9._/-]{1,200}$/.test(server.command as string)) {
      throw new Error(`Docker stdio MCP server ${server.id} has an invalid image or executable.`);
    }
  }
  return result.data;
}

function serverById(serverId: string) {
  const server = getConfiguredMcpServers().find((item) => item.id === serverId);
  if (!server) throw new Error("MCP server is not present in the administrator-configured server list.");
  return server;
}

async function connect(server: ConfiguredMcpServer) {
  const client = new Client({ name: "vortex-engineering-core", version: "1.0.0" });
  if (server.transport === "docker-stdio") {
    const dockerArgs = [
      "run", "--rm", "--pull=never", "--interactive", "--network=none", "--read-only",
      "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=96",
      "--memory=1g", "--cpus=1", "--tmpfs", "/tmp:rw,noexec,nosuid,size=128m",
      "--entrypoint", server.command as string, server.image as string, ...server.args,
    ];
    const transport = new StdioClientTransport({ command: "docker", args: dockerArgs });
    let connectionTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        client.connect(transport),
        new Promise<never>((_, reject) => { connectionTimer = setTimeout(() => reject(new Error("MCP server connection timed out.")), 15_000); }),
      ]);
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    } finally {
      if (connectionTimer) clearTimeout(connectionTimer);
    }
    return { client, httpTransport: null as StreamableHTTPClientTransport | null };
  }

  const token = server.token_env ? process.env[server.token_env] : undefined;
  if (server.token_env && !token) throw new Error(`Authentication token for MCP server ${server.id} is not configured.`);
  const transport = new StreamableHTTPClientTransport(new URL(server.url as string), {
    requestInit: { redirect: "error" },
    authProvider: token ? { token: async () => token } : undefined,
    fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(15_000) }),
  });
  try {
    await client.connect(transport);
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
  return { client, httpTransport: transport };
}

async function withClient<T>(server: ConfiguredMcpServer, work: (client: Client) => Promise<T>) {
  const { client, httpTransport } = await connect(server);
  let operationTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(client),
      new Promise<never>((_, reject) => { operationTimer = setTimeout(() => reject(new Error("MCP server operation timed out.")), 15_000); }),
    ]);
  } finally {
    if (operationTimer) clearTimeout(operationTimer);
    if (httpTransport) await httpTransport.terminateSession().catch(() => undefined);
    await client.close().catch(() => undefined);
  }
}

function publicAddress(server: ConfiguredMcpServer) {
  return server.transport === "http" ? new URL(server.url as string).origin : `docker:${server.image}`;
}

export async function discoverConfiguredMcpServers() {
  const servers = getConfiguredMcpServers();
  return Promise.all(servers.map(async (server) => {
    try {
      return await withClient(server, async (client) => {
        const { tools } = await client.listTools();
        return {
          id: server.id,
          name: server.name,
          transport: server.transport,
          address: publicAddress(server),
          status: "connected" as const,
          serverInfo: client.getServerVersion() ?? null,
          instructions: client.getInstructions() ?? null,
          tools: tools.slice(0, 100).map((tool) => ({
            name: tool.name,
            description: tool.description ?? "",
            annotations: tool.annotations ?? {},
            inputSchema: tool.inputSchema,
            readOnlyAllowed: tool.annotations?.readOnlyHint === true || server.read_only_tools.includes(tool.name),
          })),
          error: null,
        };
      });
    } catch (error) {
      return {
        id: server.id,
        name: server.name,
        transport: server.transport,
        address: publicAddress(server),
        status: "unavailable" as const,
        serverInfo: null,
        instructions: null,
        tools: [],
        error: error instanceof Error ? error.message : "MCP server could not be discovered.",
      };
    }
  }));
}

export async function callConfiguredReadOnlyMcpTool(serverId: string, toolName: string, args: Record<string, unknown>) {
  const server = serverById(serverId);
  return withClient(server, async (client) => {
    const { tools } = await client.listTools();
    const tool = tools.find((item) => item.name === toolName);
    if (!tool) throw new Error("The configured MCP server does not expose that tool.");
    if (tool.annotations?.readOnlyHint !== true && !server.read_only_tools.includes(tool.name)) {
      throw new Error("The tool is not marked read-only and is not on this server's explicit read-only allowlist.");
    }
    const result = await client.callTool({ name: tool.name, arguments: args });
    return redactSensitiveValue({
      serverId: server.id,
      serverName: server.name,
      tool: tool.name,
      isError: result.isError ?? false,
      content: result.content,
      structuredContent: result.structuredContent,
    });
  });
}
