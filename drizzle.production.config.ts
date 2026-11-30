import { defineConfig } from "drizzle-kit";

/**
 * Production uses a separate migration checkpoint because its company/branding
 * foundation was provisioned with a compatible but intentionally different
 * shape from historical migrations 0038/0039. Never use the default
 * drizzle.config.ts against production.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./drizzle/schema.ts",
  out: "./drizzle/migrations",
  migrations: {
    schema: "drizzle",
    table: "__drizzle_migrations_production",
  },
  dbCredentials: {
    url: process.env.LOVABLE_DB_MIGRATION_URL ?? "",
  },
});
