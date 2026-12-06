import { processH2Inquiries } from "./services/h2InquiryQueue";
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./lib/types";
import { handleH2WebsiteIntake } from "./routes/websiteIntake";

import worker from "./index";
import { staffIdentity } from "./lib/staffIdentity";

export default worker;

export class StaffApi extends WorkerEntrypoint<Env> {
  async fetch(request: Request) {
    const email = request.headers.get("x-ftops-staff-email");
    const workspaceId = request.headers.get("x-ftops-staff-workspace") ?? undefined;
    if (!email || !/^[^@\s,]+@[^@\s,]+$/.test(email)) return new Response(null, { status: 401 });
    staffIdentity.set(request, { email, workspaceId });
    return await worker.fetch(request, this.env, this.ctx);
  }
}
export { H2AcquisitionIngest } from "./h2AcquisitionIngest";

export class H2InquiryIntake extends WorkerEntrypoint<Env> {
  async fetch(request: Request) {
    if (request.method === "POST" && new URL(request.url).pathname === "/inquiries-ready") {
      this.ctx.waitUntil(processH2Inquiries(this.env, this.ctx));
      return new Response(null, { status: 202 });
    }
    return await handleH2WebsiteIntake(request, this.env, this.ctx);
  }
}
