import { config as loadDotEnv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const appDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(appDirectory, "..");
const sandboxDependenciesRoot = process.env.VORTEX_SANDBOX_DEPENDENCIES_ROOT;
process.env.VORTEX_WORKSPACE_ROOT ??= workspaceRoot;

// Keep the single root .env usable whether Next is launched from the workspace or frontend/.
loadDotEnv({ path: path.join(workspaceRoot, ".env") });

const nextConfig: NextConfig = {
  distDir: process.env.VORTEX_NEXT_DIST_DIR || ".next",
  outputFileTracingRoot: workspaceRoot,
  outputFileTracingExcludes: { "/*": ["../.env", "../.env.*", "../.vortex/**/*"] },
  turbopack: { root: workspaceRoot },
  // The sandbox links the workspace to immutable dependencies outside its writable copy.
  ...(sandboxDependenciesRoot && {
    experimental: { turbopackAdditionalRoots: { sandboxDependencies: { path: sandboxDependenciesRoot } } },
  }),
  serverExternalPackages: ["web-tree-sitter", "@2h2d/tree-sitter-wasms", "@modelcontextprotocol/server", "@modelcontextprotocol/client"],
};

export default nextConfig;
