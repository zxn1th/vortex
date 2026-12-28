import path from "node:path";

/** Stable workspace root, independent of whether Next is launched from the repo or frontend folder. */
export const WORKSPACE_ROOT = path.resolve(/*turbopackIgnore: true*/ process.env.VORTEX_WORKSPACE_ROOT ?? process.cwd());
