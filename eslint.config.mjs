import { defineConfig, globalIgnores } from "eslint/config";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

export default defineConfig([
  // Keep the starter on the flat config export that actually runs under the pinned ESLint/Next toolchain.
  ...nextCoreWebVitals,
  {
    files: ["**/*.{js,jsx,ts,tsx,mjs,cjs}"],
    settings: { next: { rootDir: "frontend/" } },
  },
  globalIgnores([".next/**", "frontend/.next/**", "frontend/.next-*/**", "out/**", "frontend/out/**", "build/**", "next-env.d.ts", "frontend/next-env.d.ts", "**/*.tsbuildinfo"]),
]);
