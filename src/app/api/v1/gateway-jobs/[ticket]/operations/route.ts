import { followGatewayJob } from "@/app/api/v1/_shared/nativeGateway";
import { withInjectionGuard } from "@/middleware/promptInjectionGuard";
async function handle(request: Request, { params }: { params: Promise<{ ticket: string }> }) {
  return followGatewayJob(request, (await params).ticket, "operations");
}
export const GET = handle;
export const POST = withInjectionGuard(handle);
