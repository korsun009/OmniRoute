import type { RegistryEntry } from "../../shared.ts";

// The live per-connection catalog is authoritative. Keep a minimal offline seed.
export const routeraiProvider: RegistryEntry = {
  id: "routerai",
  alias: "routerai",
  format: "openai",
  executor: "default",
  baseUrl: "https://routerai.ru/api/v1/chat/completions",
  authType: "apikey",
  authHeader: "bearer",
  passthroughModels: true,
  models: [{ id: "openai/gpt-4o-mini", name: "gpt-4o-mini" }],
};
