import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["scripts/staging/guard.test.mjs"],
    environment: "node",
  },
});
