import { defineConfig } from "ts-unused";

export default defineConfig({
  testFilePatterns: ["**/__tests__/**"],
  ignoreFilePatterns: ["**/dist/**", "**/*.d.ts", "**/.tmp/**", "**/.cache/**"],

  // bun-affected is a published library: its package entry points are public API
  packageMode: true,
});
