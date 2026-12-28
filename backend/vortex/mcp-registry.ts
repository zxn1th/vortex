import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const REGISTRY_BASE = "https://registry.modelcontextprotocol.io/v0.1";
const INSTALL_BASE_IMAGE = "node:22-alpine";
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const NPM_PACKAGE_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const BIN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,100}$/i;
const installLock = new Set<string>();

type RegistryPackage = {
  registryType?: string;
  identifier?: string;
  version?: string;
  transport?: { type?: string };
};

type RegistryServer = {
  name?: string;
  title?: string;
  description?: string;
  version?: string;
  packages?: RegistryPackage[];
};

function unwrapServer(value: unknown): RegistryServer | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const server = (record.server && typeof record.server === "object" ? record.server : record) as RegistryServer;
  return typeof server.name === "string" ? server : null;
}

async function registryJson(url: URL) {
  const response = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "VORTEX-MCP-Registry-Client/1.0" },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`MCP registry returned HTTP ${response.status}.`);
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > 1_000_000) throw new Error("MCP registry response exceeded the 1 MB limit.");
  if (!response.body) throw new Error("MCP registry returned an empty response.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1_000_000) {
      await reader.cancel();
      throw new Error("MCP registry response exceeded the 1 MB limit.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as unknown;
}

export async function searchOfficialMcpRegistry(query: string, limit = 10) {
  const search = query.trim();
  if (search.length < 3 || search.length > 120) throw new Error("Registry searches must contain 3 to 120 characters.");
  const url = new URL(`${REGISTRY_BASE}/servers`);
  url.searchParams.set("search", search);
  url.searchParams.set("version", "latest");
  url.searchParams.set("limit", String(Math.max(1, Math.min(limit, 25))));
  const payload = await registryJson(url) as { servers?: unknown[]; metadata?: { count?: number; nextCursor?: string | null } };
  const servers = (payload.servers ?? []).flatMap((entry) => {
    const server = unwrapServer(entry);
    if (!server) return [];
    return [{
      name: server.name,
      title: server.title ?? server.name,
      description: String(server.description ?? "").slice(0, 2_000),
      version: server.version ?? null,
      packages: (server.packages ?? []).slice(0, 20).map((pkg) => ({
        registryType: pkg.registryType ?? "unknown",
        identifier: pkg.identifier ?? "",
        version: pkg.version ?? null,
        transport: pkg.transport?.type ?? null,
        installSupported: pkg.registryType === "npm" && pkg.transport?.type === "stdio" && typeof pkg.version === "string",
      })),
    }];
  });
  return { query: search, servers, count: payload.metadata?.count ?? servers.length, nextCursor: payload.metadata?.nextCursor ?? null };
}

async function registryServerVersion(serverName: string, version: string) {
  if (!/^[a-z0-9][a-z0-9._/-]{1,200}$/i.test(serverName) || serverName.includes("..")) {
    throw new Error("The MCP registry server name is invalid.");
  }
  if (version !== "latest" && !VERSION_PATTERN.test(version)) throw new Error("Use an exact server version from the registry.");
  const url = new URL(`${REGISTRY_BASE}/servers/${encodeURIComponent(serverName)}/versions/${encodeURIComponent(version)}`);
  const payload = await registryJson(url);
  const server = unwrapServer(payload);
  if (!server) throw new Error("The selected MCP registry entry has no server metadata.");
  if (server.name !== serverName) throw new Error("The registry response does not match the selected server name.");
  return server;
}

async function docker(args: string[], timeout = 60_000) {
  const result = await execFileAsync("docker", args, {
    timeout,
    maxBuffer: 1_000_000,
    windowsHide: true,
    env: {
      NODE_ENV: process.env.NODE_ENV ?? "development",
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? process.env.USERPROFILE ?? "",
      TMPDIR: process.env.TMPDIR,
      SystemRoot: process.env.SystemRoot,
      DOCKER_CONFIG: process.env.DOCKER_CONFIG,
    },
  });
  return { stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

function dockerImageName(serverName: string, packageName: string, packageVersion: string) {
  const nameDigest = createHash("sha256").update(`${serverName}\0${packageName}`).digest("hex").slice(0, 10);
  const slug = serverName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "server";
  const version = packageVersion.toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").slice(0, 40);
  return `vortex-mcp/${slug}-${nameDigest}:${version}`;
}

async function installNpmPackage(serverName: string, packageName: string, packageVersion: string, binary: string) {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "vortex-mcp-install-"));
  const containerName = `vortex-mcp-install-${randomUUID()}`;
  const installTimeout = 90_000;
  try {
    await docker([
      "create", "--pull=missing", "--network=bridge", "--read-only",
      "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=128",
      "--memory=1g", "--cpus=1", "--tmpfs", "/tmp:rw,noexec,nosuid,size=128m,mode=1777",
      "--tmpfs", "/install:rw,nosuid,nodev,size=512m,mode=1777", "--user", "1000:1000",
      "--name", containerName, "--entrypoint", "sleep", INSTALL_BASE_IMAGE, "300",
    ], 90_000);
    await docker(["start", containerName], 15_000);
    await docker([
      "exec", "-e", "HOME=/tmp", "-e", "npm_config_cache=/tmp/npm-cache", containerName,
      "npm", "install", "--prefix", "/install", "--no-save", "--ignore-scripts",
      "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org", `${packageName}@${packageVersion}`,
    ], installTimeout);

    const installedModules = path.join(tempRoot, "node_modules");
    await docker(["cp", `${containerName}:/install/node_modules`, installedModules], 15_000);
    const binaryLink = path.join(installedModules, ".bin", binary);
    const resolvedBinary = await fs.realpath(binaryLink).catch(() => null);
    if (!resolvedBinary) throw new Error(`The selected npm package does not provide the binary "${binary}".`);
    const relativeBinary = path.relative(installedModules, resolvedBinary).split(path.sep).join("/");
    if (!relativeBinary || relativeBinary === ".." || relativeBinary.startsWith("../") || path.isAbsolute(relativeBinary)) {
      throw new Error("The npm binary resolves outside the installed package tree.");
    }

    const buildDirectory = path.join(tempRoot, "image-context");
    await fs.mkdir(buildDirectory, { mode: 0o700 });
    await fs.rename(installedModules, path.join(buildDirectory, "node_modules"));
    const entrypoint = `/opt/vortex-mcp/node_modules/${relativeBinary}`;
    const dockerfile = [
      `FROM ${INSTALL_BASE_IMAGE}`,
      "WORKDIR /opt/vortex-mcp",
      "COPY --chown=node:node node_modules ./node_modules",
      "USER node",
      `ENTRYPOINT ${JSON.stringify(["node", entrypoint])}`,
      "",
    ].join("\n");
    await fs.writeFile(path.join(buildDirectory, "Dockerfile"), dockerfile, { mode: 0o600 });
    const image = dockerImageName(serverName, packageName, packageVersion);
    await docker(["build", "--pull=false", "--network=none", "--tag", image, "--file", path.join(buildDirectory, "Dockerfile"), buildDirectory], 45_000);
    return { image, entrypoint };
  } finally {
    await docker(["rm", "--force", containerName], 15_000).catch(() => undefined);
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function installOfficialMcpPackage(input: {
  serverName: string;
  serverVersion: string;
  packageIdentifier: string;
  packageVersion: string;
  binary: string;
  args: string[];
}) {
  if (!NPM_PACKAGE_PATTERN.test(input.packageIdentifier)) throw new Error("Only npm package identifiers are supported.");
  if (!VERSION_PATTERN.test(input.packageVersion)) throw new Error("The npm package version must be an exact semantic version.");
  if (!BIN_NAME_PATTERN.test(input.binary)) throw new Error("Provide the binary name exposed by this npm package.");
  if (input.args.length > 20 || input.args.some((arg) => arg.length > 300 || arg.includes("\0"))) throw new Error("Package arguments are limited to 20 values of at most 300 characters each.");
  const server = await registryServerVersion(input.serverName, input.serverVersion);
  const selection = (server.packages ?? []).find((pkg) =>
    pkg.registryType === "npm" && pkg.identifier === input.packageIdentifier && pkg.version === input.packageVersion && pkg.transport?.type === "stdio",
  );
  if (!selection) throw new Error("The exact npm package and version are not listed as a stdio package for this MCP server.");
  const key = `${input.serverName}@${input.serverVersion}:${input.packageIdentifier}@${input.packageVersion}`;
  if (installLock.has(key)) throw new Error("An installation for this MCP package is already in progress.");
  installLock.add(key);
  try {
    const imageName = dockerImageName(input.serverName, input.packageIdentifier, input.packageVersion);
    const installed = await installNpmPackage(input.serverName, input.packageIdentifier, input.packageVersion, input.binary);
    const id = `registry-${createHash("sha256").update(input.serverName).digest("hex").slice(0, 12)}`;
    const config = {
      id,
      name: String(server.title ?? server.name ?? input.serverName).slice(0, 100),
      transport: "docker-stdio",
      image: imageName,
      command: "node",
      args: [installed.entrypoint, ...input.args],
      read_only_tools: [],
    };
    return {
      installed: true,
      registryServer: { name: input.serverName, version: server.version ?? input.serverVersion },
      package: { identifier: input.packageIdentifier, version: input.packageVersion, binary: input.binary },
      image: imageName,
      config,
      configSnippet: JSON.stringify([config], null, 2),
      note: "Image built locally. Review the generated config, add it to VORTEX_MCP_SERVERS, and restart VORTEX to activate it.",
    };
  } finally {
    installLock.delete(key);
  }
}
