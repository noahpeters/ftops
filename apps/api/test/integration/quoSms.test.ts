import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestEnv } from "../helpers/miniflare";
import { encryptSecrets } from "../../src/lib/crypto/secrets";
import { handleCustomerSms, handleSmsMappings } from "../../src/routes/quoSms";
import { ingestSms, processQuoSmsWebhook, validateSmsMapping } from "../../src/services/quoSms";

const time = "2026-12-04T12:00:00.000Z";
const actor = {
  email: "sender@example.test",
  isSystemAdmin: false,
  workspaceIds: ["default"],
  workspaceAdminIds: ["default"],
};
const mapping = {
  workspace_id: "default",
  user_id: "sms-user",
  integration_id: "sms-integration",
  quo_user_id: "US-sender",
  phone_number_id: "PN-sender",
};
const mapBody = {
  userId: mapping.user_id,
  integrationId: mapping.integration_id,
  quoUserId: mapping.quo_user_id,
  phoneNumberId: mapping.phone_number_id,
};
const providerMessage = {
  id: "AC-sms",
  direction: "outgoing",
  from: "+14155550000",
  to: ["+14155550123"],
  userId: mapping.quo_user_id,
  phoneNumberId: mapping.phone_number_id,
  conversationId: "CN-sms",
  text: "Hello customer",
  status: "queued",
  createdAt: time,
};
function request(method: string, body?: unknown) {
  return new Request("http://localhost:8787/customers/sms-customer/sms", {
    method,
    headers: { Origin: "http://localhost:5173", "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

describe("Quo customer SMS", () => {
  afterEach(() => vi.restoreAllMocks());
  it("requires authorized per-user mapping and consent, sends attributed SMS and merges concurrent echoes", async () => {
    const context = await createTestEnv({
      env: {
        INTEGRATIONS_MASTER_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        INTEGRATIONS_KEY_ID: "v1",
      },
    });
    if (!context) return;
    const { env, db, mf } = context;
    try {
      const secrets = await encryptSecrets(env, JSON.stringify({ apiKey: "synthetic-only" }));
      await db.batch([
        db.prepare(
          `INSERT INTO users(workspace_id,user_id,name,email) VALUES ('default','sms-user','Sender','sender@example.test')`
        ),
        db
          .prepare(
            `INSERT INTO customers(id,workspace_id,display_name,customer_type,status,created_at,updated_at) VALUES ('sms-customer','default','SMS Customer','person','active',?,?)`
          )
          .bind(time, time),
        db
          .prepare(
            `INSERT INTO contacts(id,workspace_id,customer_id,display_name,phone,status,created_at,updated_at) VALUES ('sms-contact','default','sms-customer','Customer','+14155550123','active',?,?)`
          )
          .bind(time, time),
        db
          .prepare(
            `INSERT INTO integrations(id,workspace_id,provider,environment,external_account_id,secrets_key_id,secrets_ciphertext,is_active,created_at,updated_at) VALUES ('sms-integration','default','quo','production','synthetic',?,?,1,?,?)`
          )
          .bind(secrets.keyId, secrets.ciphertext, time, time),
      ]);
      let member = true;
      let available = true;
      let restricted = false;
      let sends = 0;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/users")) {
          return Response.json(
            url.searchParams.has("pageToken")
              ? { data: [{ id: mapping.quo_user_id }], nextPageToken: null, totalItems: 0 }
              : { data: [], nextPageToken: "second", totalItems: 0 }
          );
        }
        if (url.pathname.endsWith("/phone-numbers"))
          return Response.json({
            data: [
              {
                id: mapping.phone_number_id,
                number: providerMessage.from,
                users: member ? [{ id: mapping.quo_user_id }] : [],
                restrictions: {
                  messaging: {
                    US: restricted ? "restricted" : "unrestricted",
                    CA: "unrestricted",
                    Intl: "unrestricted",
                  },
                },
              },
            ],
          });
        expect(url.pathname).toBe("/v1/messages");
        sends++;
        expect(JSON.parse(String(init?.body))).toEqual({
          content: providerMessage.text,
          from: mapping.phone_number_id,
          to: providerMessage.to,
          userId: mapping.quo_user_id,
        });
        return available
          ? Response.json({ data: providerMessage }, { status: 202 })
          : new Response("rejected", { status: 403 });
      });
      const mapUrl = new URL(
        "http://localhost:8787/integrations/quo-sms-mappings?workspaceId=default"
      );
      const sendBody = {
        contactId: "sms-contact",
        content: providerMessage.text,
        requestId: "synthetic_request_0001",
      };
      const send = (body = sendBody) =>
        handleCustomerSms(request("POST", body), env, actor, "default", "sms-customer");
      expect((await send()).status).toBe(400);
      expect(
        (
          await handleSmsMappings(
            request("PUT", mapBody),
            env,
            { ...actor, workspaceAdminIds: [] },
            mapUrl
          )
        ).status
      ).toBe(403);
      expect(
        (
          await handleCustomerSms(
            request("GET"),
            env,
            { ...actor, workspaceIds: [] },
            "default",
            "sms-customer"
          )
        ).status
      ).toBe(403);
      await expect(
        validateSmsMapping(env, { ...mapping, workspace_id: "different" })
      ).rejects.toThrow("quo_workspace_user_missing");
      await expect(validateSmsMapping(env, { ...mapping, phone_number_id: "" })).rejects.toThrow(
        "quo_mapping_invalid"
      );
      member = false;
      expect((await handleSmsMappings(request("PUT", mapBody), env, actor, mapUrl)).status).toBe(
        400
      );
      member = true;
      expect((await handleSmsMappings(request("PUT", mapBody), env, actor, mapUrl)).status).toBe(
        200
      );
      expect((await handleSmsMappings(request("PUT", mapBody), env, actor, mapUrl)).status).toBe(
        200
      );
      expect(await db.prepare("SELECT COUNT(*) count FROM quo_sms_mappings").first()).toMatchObject(
        { count: 1 }
      );
      expect((await send()).status).toBe(400);
      expect(sends).toBe(0);
      expect(
        (
          await handleCustomerSms(
            request("PUT", {
              contactId: "sms-contact",
              status: "consented",
              evidence: "Synthetic recorded request",
            }),
            env,
            actor,
            "default",
            "sms-customer"
          )
        ).status
      ).toBe(200);
      member = false;
      expect((await send()).status).toBe(400);
      member = true;
      restricted = true;
      expect((await send()).status).toBe(400);
      restricted = false;
      expect((await send({ ...sendBody, from: "PN-override" } as typeof sendBody)).status).toBe(
        400
      );
      expect(sends).toBe(0);
      expect((await send()).status).toBe(202);
      expect((await send()).status).toBe(200);
      expect(sends).toBe(1);
      expect(await db.prepare("SELECT message_id,state FROM quo_sms_sends").first()).toMatchObject({
        message_id: providerMessage.id,
        state: "accepted",
      });
      const delivered = {
        workspaceId: "default",
        integrationId: mapping.integration_id,
        body: {
          type: "message.delivered",
          data: {
            object: {
              ...providerMessage,
              status: "delivered",
              updatedAt: "2026-12-04T12:01:00.000Z",
            },
          },
        },
      };
      await Promise.all([
        processQuoSmsWebhook(env, delivered),
        processQuoSmsWebhook(env, delivered),
        ingestSms(env, "default", mapping.integration_id, providerMessage),
      ]);
      expect(
        await db.prepare("SELECT COUNT(*) count FROM customer_activities").first()
      ).toMatchObject({ count: 1 });
      expect(
        await db
          .prepare(
            "SELECT status,sender,recipients_json,quo_user_id,message_created_at FROM quo_sms_messages"
          )
          .first()
      ).toMatchObject({
        status: "delivered",
        sender: providerMessage.from,
        recipients_json: JSON.stringify(providerMessage.to),
        quo_user_id: mapping.quo_user_id,
        message_created_at: time,
      });
      expect(await db.prepare("SELECT body FROM customer_activities").first()).toMatchObject({
        body: expect.stringContaining("Status: delivered"),
      });
      available = false;
      expect((await send({ ...sendBody, requestId: "synthetic_failure_0001" })).status).toBe(502);
      expect((await send({ ...sendBody, requestId: "synthetic_failure_0001" })).status).toBe(409);
      expect(sends).toBe(2);
      await processQuoSmsWebhook(env, {
        workspaceId: "default",
        integrationId: mapping.integration_id,
        body: {
          type: "message.received",
          data: {
            object: {
              ...providerMessage,
              id: "AC-stop",
              direction: "incoming",
              from: providerMessage.to[0],
              to: [providerMessage.from],
              text: "STOP",
            },
          },
        },
      });
      expect((await send({ ...sendBody, requestId: "synthetic_stopped_0001" })).status).toBe(400);
      expect(
        (
          await handleCustomerSms(
            request("PUT", {
              contactId: "sms-contact",
              status: "consented",
              evidence: "Cannot reset STOP",
            }),
            env,
            actor,
            "default",
            "sms-customer"
          )
        ).status
      ).toBe(400);
      expect(sends).toBe(2);
    } finally {
      await mf.dispose();
    }
  }, 60_000);
});
