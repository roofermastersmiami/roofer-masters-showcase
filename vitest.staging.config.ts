import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["scripts/staging/*.test.mjs"],
    environment: "node",
  },
});
