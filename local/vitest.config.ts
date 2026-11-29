import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // One React for the shared site components that use hooks (site/ has its own node_modules).
  resolve: { alias: { "@local": at("."), "@": at("../site") }, dedupe: ["react", "react-dom"] },
  oxc: { jsx: { runtime: "automatic" } },
  test: { include: ["lib/**/*.test.ts", "components/**/*.test.tsx"], environment: "node" },
});
