import { resolveProxyForConnection } from "@/lib/db/settings";
import { hasBlockingProxyAssignment } from "@/lib/db/proxies";
import {
  runWithProxyContext,
  runWithDirectFetchContext,
} from "@omniroute/open-sse/utils/proxyFetch.ts";
import { gateway } from "@omniroute/open-sse/config/nativeGateways.ts";

export async function resolveGatewayProxy(connection: string, provider: string, apiKeyId?: string) {
  if (!connection || !gateway(provider)) throw Error("Missing gateway route");
  const { proxy } = await resolveProxyForConnection(connection, apiKeyId || undefined, provider);
  if (!proxy && hasBlockingProxyAssignment(connection, provider))
    throw Error("Assigned gateway proxy is unavailable");
  return proxy;
}
// Keep credentials on a fixed HTTPS origin. Unavailable proxies and unexpected redirects
// are errors even during polling. Never retry a potentially paid write over a direct link.
export async function gatewayFetch(
  provider: string,
  connection: string,
  url: string,
  init: RequestInit,
  apiKeyId?: string
): Promise<Response> {
  const config = gateway(provider);
  const target = new URL(url);
  if (
    !config ||
    target.origin !== new URL(config.base).origin ||
    target.username ||
    target.password
  )
    throw Error("Invalid gateway origin");
  const proxy = await resolveGatewayProxy(connection, provider, apiKeyId);
  const call = () => fetch(target.href, { ...init, cache: "no-store", redirect: "error" });
  return proxy ? runWithProxyContext(proxy, call) : runWithDirectFetchContext(call);
}
