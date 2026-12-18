import type { RegistryEntry } from "../../shared.ts";

// The live per-connection catalog is authoritative. Keep a minimal offline seed.
export const polzaProvider: RegistryEntry = {
  id: "polza",
  alias: "polza",
  format: "openai",
  executor: "default",
  baseUrl: "https://polza.ai/api/v1/chat/completions",
  authType: "apikey",
  authHeader: "bearer",
  passthroughModels: true,
  models: [{ id: "openai/gpt-4o-mini", name: "gpt-4o-mini" }],
};
