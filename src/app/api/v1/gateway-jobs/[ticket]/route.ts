import { followGatewayJob } from "@/app/api/v1/_shared/nativeGateway";
export async function GET(request: Request, { params }: { params: Promise<{ ticket: string }> }) {
  return followGatewayJob(request, (await params).ticket, false);
}
