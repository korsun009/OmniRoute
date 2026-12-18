import { tryGateway } from "@/app/api/v1/_shared/nativeGateway";
import { withInjectionGuard } from "@/middleware/promptInjectionGuard";
export const POST = withInjectionGuard(async (request: Request) => {
  return (
    (await tryGateway(request, "3d/generations")) ??
    Response.json(
      { error: { message: "Use routerai/ or polza/ followed by a 3D model ID" } },
      { status: 400 }
    )
  );
});
