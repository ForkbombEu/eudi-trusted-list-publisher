import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    globals: false,
    /* Fails a test that reaches a non-loopback network service. */
    setupFiles: ["test/setup/network-guard.ts"],
  },
});
