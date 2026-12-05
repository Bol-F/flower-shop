import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    // Component tests render whole screens in jsdom (the staff workspace shows
    // 25 order rows). Each takes well under a second alone, but with every
    // worker busy a slow machine can stretch one past the 5 s default, and a
    // test that overran then also broke the tests after it in the same file.
    testTimeout: 20_000,
  },
});
