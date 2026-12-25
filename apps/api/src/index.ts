import { processReceipt, recoverEvents, maintainEvents } from "./customerEvents/processing";
import { retryFiles } from "./services/correspondence";
import { retryRejections } from "./services/rejectedInquiries";
import { retryInquiryReplies } from "./services/inquiryReplyIngestion";
import { retryCustomerEmailDeliveries } from "./services/customerEmailRouting";
import { processH2Inquiries } from "./services/h2InquiryQueue";
import { retryInquiryMail } from "./services/inquiryMail";
import { applyCorsHeaders, corsPreflight, getCorsContext } from "./lib/cors";
import { route } from "./lib/router";
import type { Env, EventQueuePayload } from "./lib/types";
import { processEventMessage } from "./processors/eventProcessor";
import { recoverStaleCustomerEmailIngestions } from "./services/customerEmailIngestion";
import { processWebhookEnvelope } from "./processors/webhookProcessor";
import type { IngestQueueMessage, WebhookEnvelope } from "@ftops/webhooks";
import { processIngestQueueMessage } from "./processors/ingestQueue";
import { noStore, sanitizeExternalError } from "./lib/security";
import { sendDailySummaries } from "./services/dailySummary";
import { enqueueDueQuoSyncs } from "./services/quo";
import { syncAllQuoConversations } from "./services/quoConversationSync";
import { enqueueMissingCustomerNoteFollowUps } from "./services/customerFollowUp";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (
      url.hostname === "api.from-trees.com" &&
      !url.pathname.startsWith("/website-intake/") &&
      !url.pathname.startsWith("/customer-events/v1/")
    )
      return new Response(null, { status: 404 });
    if (request.method === "OPTIONS") {
      return noStore(corsPreflight(request));
    }

    const cors = getCorsContext(request);
    if (!cors.allowed) {
      return noStore(
        applyCorsHeaders(
          new Response(JSON.stringify({ error: "origin_not_allowed" }), {
            status: 403,
            headers: { "content-type": "application/json" },
          }),
          cors.headers
        )
      );
    }

    try {
      const response = await route(request, env, ctx);
      return noStore(applyCorsHeaders(response, cors.headers));
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "api_request_failed",
          error: sanitizeExternalError(error, "internal_error"),
        })
      );
      return noStore(
        applyCorsHeaders(
          new Response(JSON.stringify({ error: "internal_error" }), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
          cors.headers
        )
      );
    }
  },

  async queue(
    batch: MessageBatch<EventQueuePayload | WebhookEnvelope | IngestQueueMessage>,
    env: Env,
    _ctx: ExecutionContext
  ) {
    for (const msg of batch.messages) {
      if ("customerReceipt" in msg.body && typeof msg.body.customerReceipt === "string") {
        try {
          await processReceipt(env, msg.body.customerReceipt);
          msg.ack();
        } catch {
          msg.retry({ delaySeconds: 60 });
        }
        continue;
      }
      if (isIngestQueueMessage(msg.body)) {
        await processIngestQueueMessage(msg.body, env);
        msg.ack();
        continue;
      }

      if (isWebhookEnvelope(msg.body)) {
        await processWebhookEnvelope(msg.body, env);
        msg.ack();
        continue;
      }

      await processEventMessage(msg.body as EventQueuePayload, env);
      msg.ack();
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (controller.cron === "* * * * *") {
      await Promise.all([
        recoverEvents(env).catch(() => console.error("customer_event_recovery_failed")),
        retryRejections(env).catch(() => console.error("rejection_retry_failed")),
        retryInquiryReplies(env),
        retryFiles(env),
        retryInquiryMail(env),
        retryCustomerEmailDeliveries(env),
      ]);
      await processH2Inquiries(env, ctx);
      return;
    }
    await Promise.all([
      maintainEvents(env).catch(() => console.error("customer_event_cleanup_failed")),
      sendDailySummaries(env, new Date(controller.scheduledTime)),
      enqueueDueQuoSyncs(env),
      syncAllQuoConversations(env, new Date(controller.scheduledTime)),
      enqueueMissingCustomerNoteFollowUps(env),
      recoverStaleCustomerEmailIngestions(env, controller.scheduledTime),
    ]);
  },
};

function isWebhookEnvelope(
  body: EventQueuePayload | WebhookEnvelope | IngestQueueMessage
): body is WebhookEnvelope {
  return (
    typeof (body as WebhookEnvelope).id === "string" &&
    typeof (body as WebhookEnvelope).path === "string"
  );
}

function isIngestQueueMessage(
  body: EventQueuePayload | WebhookEnvelope | IngestQueueMessage
): body is IngestQueueMessage {
  return (
    typeof (body as IngestQueueMessage).id === "string" &&
    typeof (body as IngestQueueMessage).headers_json === "string" &&
    typeof (body as IngestQueueMessage).body_text === "string"
  );
}
