import { followGatewayJob } from "@/app/api/v1/_shared/nativeGateway";
import { withInjectionGuard } from "@/middleware/promptInjectionGuard";
async function handle(request: Request, { params }: { params: Promise<{ ticket: string }> }) {
  return followGatewayJob(request, (await params).ticket, "analysis");
}
export const POST = withInjectionGuard(handle);
