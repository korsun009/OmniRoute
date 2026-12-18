import { requireManagementAuth } from "@/lib/api/requireManagementAuth";
import { getProviderConnectionById } from "@/lib/db/providers";
import { gateway, record, supplierChoices } from "@omniroute/open-sse/config/nativeGateways.ts";

const json = (payload: unknown, status = 200) =>
  Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const rejection = await requireManagementAuth(request);
  if (rejection) return rejection;
  const { id } = await params;
  const connection = await getProviderConnectionById(id);
  const provider = String(connection?.provider ?? "");
  const config = gateway(provider);
  if (!config || !connection?.apiKey) return json({ error: "Connection unavailable" }, 404);
  const query = new URL(request.url).searchParams;
  const model = query.get("model");
  const key = String(connection.apiKey);
  const balance = query.get("balance") === "1";
  let url = config.balance as string;
  // No credentials go to the public endpoint indexes.
  if (!balance) {
    if (
      !model ||
      !/^[a-zA-Z0-9._:+-]+(?:\/[a-zA-Z0-9._:+-]+)*$/.test(model) ||
      model.length > 250 ||
      model.split("/").some((part) => part === "." || part === "..")
    )
      return json({ error: "Invalid model" }, 400);
    const path = model.split("/").map(encodeURIComponent).join("/");
    if (provider === "routerai") url = config.base + "/models/" + path + "/endpoints";
    else if (provider === "polza") url = config.base + "/models/" + path;
    else if (provider === "aitunnel")
      url = "https://api.aitunnel.ru/public/aitunnel/models/chat/" + path + "/providers";
    else return json({ suppliers: [] });
  }
  try {
    const upstream = await fetch(url, {
      headers: balance ? { Authorization: "Bearer " + key } : {},
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!upstream.ok) return json({ error: "Provider HTTP " + upstream.status }, 502);
    const payload = record(await upstream.json());
    if (!balance) return json({ suppliers: supplierChoices(provider, payload) });
    const data = { ...payload, ...record(payload.data) };
    const value =
      data.available ??
      data.balance ??
      data.amount ??
      (data.total_credits != null && data.total_usage != null
        ? Number(data.total_credits) - Number(data.total_usage)
        : undefined);
    if (value == null || !Number.isFinite(Number(value)))
      return json({ error: "Balance unavailable" }, 502);
    return json({ balance: Number(value) });
  } catch {
    return json({ error: "Gateway unavailable" }, 502);
  }
}
