---
name: vortex-stack-docs-first
description: Check the exact installed stack documentation before using Next.js, Zod, Drizzle, MCP, or Tree-sitter APIs.
---

# VORTEX stack docs first

- Before editing `frontend/`, read the relevant guide shipped in `node_modules/next/dist/docs/` and follow its current conventions.
- For Zod 4, Drizzle, the MCP SDK, and web-tree-sitter, inspect the installed version's README and type declarations before using an API.
- Verify the installed version from the lockfile or package metadata. Cite the exact docs or declaration file and line for each API used.
- Prefer existing project patterns when they match the installed version. If the needed signature is absent from local evidence, stop and ask instead of relying on memory.
- Keep routes in `frontend/src/app/api` as thin adapters, transport handlers in `backend/http`, and business logic in `backend/vortex`.
