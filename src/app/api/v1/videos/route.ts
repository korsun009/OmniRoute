import { tryGateway } from "@/app/api/v1/_shared/nativeGateway";
import { withInjectionGuard } from "@/middleware/promptInjectionGuard";
export const POST = withInjectionGuard(
  async (request: Request) =>
    (await tryGateway(request, "videos/generations")) ??
    Response.json({ error: { message: "Use a native video gateway model" } }, { status: 400 })
);
