import { applicationApi } from "./applications/issuer";
import { applicationClients } from "./applications/registry";
import { recordRejection } from "./services/rejectedInquiries";
import { processH2Inquiries } from "./services/h2InquiryQueue";
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./lib/types";
import { handleH2WebsiteIntake } from "./routes/websiteIntake";

import worker from "./index";
import { handleCustosStaffLink } from "./lib/custosStaffLinks";
import { staffProviderForWorkspace } from "./lib/workspaceStaffSignIn";
import { staffIdentity } from "./lib/staffIdentity";

export default worker;

export class StaffApi extends WorkerEntrypoint<Env> {
  async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    if (path === "/auth/custos-link") return await handleCustosStaffLink(request, this.env);
    if (request.method === "GET" && path === "/auth/workspace-provider") {
      const workspace = new URL(request.url).searchParams.get("workspace");
      if (!workspace) return new Response(null, { status: 400 });
      return Response.json(await staffProviderForWorkspace(this.env, workspace), {
        headers: { "Cache-Control": "no-store" },
      });
    }
    const email = request.headers.get("x-ftops-staff-email");
    const workspaceId = request.headers.get("x-ftops-staff-workspace") ?? undefined;
    if (!email || !/^[^@\s,]+@[^@\s,]+$/.test(email)) return new Response(null, { status: 401 });
    if (request.method === "GET" && path === "/auth/memberships") {
      const memberships = await this.env.DB.prepare(
        `SELECT workspaces.id, workspaces.name
         FROM workspaces WHERE EXISTS (
           SELECT 1 FROM users WHERE users.workspace_id = workspaces.id AND users.email = ? AND users.ops_enabled = 1
         ) ORDER BY workspaces.name, workspaces.id`
      )
        .bind(email)
        .all();
      return Response.json(memberships.results ?? [], { headers: { "Cache-Control": "no-store" } });
    }
    staffIdentity.set(request, {
      email,
      workspaceId,
      native: request.headers.get("x-ftops-staff-native") === "true",
    });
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
    if (request.method === "POST" && new URL(request.url).pathname === "/rejected-inquiry")
      return await recordRejection(request, this.env, this.ctx);
    return await handleH2WebsiteIntake(request, this.env, this.ctx);
  }
}

// Private service binding dedicated to this registered client. Never route public traffic here.
export class ApplicationApi extends WorkerEntrypoint<Env> {
  async fetch(request: Request) {
    return await applicationApi(request, this.env, applicationClients.cabinitron);
  }
}
