// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    setupFiles: ["tests/setup.ts"],
    include: ["tests/**/*.test.{ts,tsx}"],
    coverage: {
      include: ["lib/**/*.ts"],
      exclude: ["lib/anchors/**", "lib/bills/**"],
    },
  },
});
