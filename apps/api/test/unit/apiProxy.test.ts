import { describe, expect, it, vi } from "vitest";
import type { ApiProxyEnv } from "../../../ui/src/worker/apiProxy";
import { handleApiProxyRequest } from "../../../ui/src/worker/apiProxy";

describe("ops api proxy allowlist", () => {
  it("forwards allowed /api/integrations requests via the service binding", async () => {
    const fetch = vi.fn(async (req: Request) => new Response("ok"));
    const env = { API: { fetch } } as unknown as ApiProxyEnv;

    const request = new Request("https://ops.from-trees.com/api/integrations?workspaceId=ws_123", {
      method: "GET",
      headers: {
        "cf-access-authenticated-user-email": "noah@from-trees.com",
      },
    });

    const response = await handleApiProxyRequest(request, env);

    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);

    const upstreamRequest = fetch.mock.calls[0][0] as Request;
    const upstreamUrl = new URL(upstreamRequest.url);
    expect(upstreamRequest.method).toBe("GET");
    expect(upstreamUrl.pathname).toBe("/integrations");
    expect(upstreamUrl.search).toBe("?workspaceId=ws_123");
  });

  it("preserves the browser origin for integration mutations", async () => {
    const fetch = vi.fn(async (req: Request) => new Response("ok"));
    const env = { API: { fetch } } as unknown as ApiProxyEnv;
    const body = JSON.stringify({ provider: "quo", secrets: { apiKey: "secret" } });

    const response = await handleApiProxyRequest(
      new Request("https://ops.from-trees.com/api/integrations", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-access-authenticated-user-email": "noah@from-trees.com",
          origin: "https://ops.from-trees.com",
        },
        body,
      }),
      env
    );

    expect(response.status).toBe(200);
    const upstreamRequest = fetch.mock.calls[0][0] as Request;
    expect(upstreamRequest.headers.get("origin")).toBe("https://ops.from-trees.com");
    expect(await upstreamRequest.text()).toBe(body);
  });

  it("rejects disallowed paths without proxying", async () => {
    const fetch = vi.fn();
    const env = { API: { fetch } } as unknown as ApiProxyEnv;

    const request = new Request("https://ops.from-trees.com/api/health", {
      method: "GET",
      headers: {
        "cf-access-authenticated-user-email": "noah@from-trees.com",
      },
    });

    const response = await handleApiProxyRequest(request, env);

    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["GET", "/customer-emails/deliveries", 200],
    ["POST", "/customer-emails/operations/inquiry/sample/authorize", 200],
    ["POST", "/customer-emails/operations/inquiry/sample/resend", 403],
    ["POST", "/customer-emails/inbound", 403],
    ["GET", "/workspaces/ws_123/provisioning/mail", 200],
    ["PUT", "/workspaces/ws_123/provisioning/cabinitron", 200],
    ["DELETE", "/workspaces/ws_123/provisioning/mail", 200],
    ["POST", "/workspaces/ws_123/users/user_1/custos", 200],
    ["DELETE", "/workspaces/ws_123/users/user_1/custos", 200],
    ["PUT", "/workspaces/ws_123/users/user_1/mail", 200],
    ["GET", "/workspaces/ws_123/users/user_1/cabinitron", 200],
    ["PUT", "/workspaces/ws_123/users/user_1/custos", 403],
    ["POST", "/workspaces/ws_123/provisioning/mail", 403],
    ["GET", "/workspaces/ws_123/provisioning/other", 403],
  ])("scopes native staff provisioning %s %s", async (method, path, status) => {
    const fetch = vi.fn(async (_request: Request) => new Response("ok"));
    const env = { STAFF_API: { fetch } } as unknown as ApiProxyEnv;
    const response = await handleApiProxyRequest(
      new Request("https://ops.from-trees.com/api" + path, {
        method,
        headers: { origin: "https://ops.from-trees.com", "x-ftops-staff-workspace": "spoofed" },
      }),
      env,
      { email: "admin@example.test", workspaceId: "ws_123", native: true }
    );
    expect(response.status).toBe(status);
    if (status === 200) {
      const forwarded = fetch.mock.calls[0][0];
      expect(new URL(forwarded.url).pathname).toBe(path);
      expect(forwarded.headers.get("x-ftops-staff-workspace")).toBe("ws_123");
      expect(forwarded.headers.get("x-ftops-staff-email")).toBe("admin@example.test");
    } else {
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["GET", "/api/configurator/cost-report?slug=aaaaaaaa&revision=1"],
    ["GET", "/api/customers?workspaceId=ws_123"],
    ["POST", "/api/customers"],
    ["GET", "/api/customers/customer_1"],
    ["PATCH", "/api/customers/customer_1"],
    ["GET", "/api/customers/customer_1/qualification"],
    ["POST", "/api/customers/customer_1/qualification"],
    ["POST", "/api/customers/customer_1/contacts"],
    ["GET", "/api/customers/customer_1/contacts/contact_1"],
    ["DELETE", "/api/customers/customer_1/contacts/contact_1"],
    ["PATCH", "/api/customers/customer_1/addresses/address_1"],
    ["POST", "/api/customers/customer_1/opportunities"],
    ["GET", "/api/customers/customer_1/opportunities/opportunity_1"],
    ["PATCH", "/api/customers/customer_1/opportunities/opportunity_1"],
    ["POST", "/api/customers/customer_1/activities"],
    ["GET", "/api/customers/customer_1/follow-up-stream?noteId=note_1"],
    ["POST", "/api/customers/customer_1/files/init"],
    ["PUT", "/api/customers/customer_1/files/upload?storageKey=customers%2Ffile"],
    ["POST", "/api/customers/customer_1/files/complete"],
    ["GET", "/api/customer-files/file_1/download"],
    ["GET", "/api/customer-files/file_1/preview"],
    ["GET", "/api/customer-files/file_1/blob"],
    ["PATCH", "/api/customer-files/file_1"],
    ["GET", "/api/customers/customer_1/estimates"],
    ["GET", "/api/customers/customer_1/quickbooks/search?integrationId=qbo_1"],
    ["POST", "/api/customers/customer_1/quickbooks/link"],
    ["GET", "/api/integrations/qbo/connect?workspaceId=ws_123&environment=production"],
    ["GET", "/api/integrations/qbo/callback?code=code&realmId=realm&state=state"],
    ["GET", "/api/integrations/qbo/status?workspaceId=ws_123"],
    ["POST", "/api/integrations/qbo/disconnect"],
    ["POST", "/api/integrations/qbo/bootstrap"],
    ["POST", "/api/integrations/quo_1/sync"],
    ["POST", "/api/workspaces/ws_123/users/user_1/daily-summary"],
    ["GET", "/api/preferences"],
    ["PUT", "/api/preferences/customer_status_filters"],
  ])("forwards customer API %s %s", async (method, path) => {
    const fetch = vi.fn(async () => new Response("ok"));
    const env = { API: { fetch } } as unknown as ApiProxyEnv;
    const response = await handleApiProxyRequest(
      new Request(`https://ops.from-trees.com${path}`, {
        method,
        headers: { "cf-access-authenticated-user-email": "noah@from-trees.com" },
      }),
      env
    );

    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledOnce();
  });
});
