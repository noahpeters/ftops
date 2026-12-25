import { handleProducerApi } from "../customerEvents/api";
import { handleInquiryReplies } from "../routes/inquiryReplies";
import { handleWebsiteIntake, handleWebsiteSubmissions } from "../routes/websiteIntake";
import { handleConfigurator } from "../routes/configurator";
import { notFound } from "./http";
import type { Env } from "./types";
import { handleEvents } from "../routes/events";
import { handleHealth } from "../routes/health";
import { handlePlan } from "../routes/plan";
import { handleProjects } from "../routes/projects";
import { handleTemplates } from "../routes/templates";
import { handleCommercialRecords } from "../routes/commercialRecords";
import { handleTasks } from "../routes/tasks";
import { handleTaskFiles } from "../routes/taskFiles";
import { handleIngest } from "../routes/ingest";
import { handleWorkspaces } from "../routes/workspaces";
import { handleIntegrations } from "../routes/integrations";
import { handleAdmin } from "../routes/admin";
import { handleMe } from "../routes/me";
import { handleCustomers } from "../routes/customers";
import { handleCustomerFiles } from "../routes/customerFiles";
import { handlePreferences } from "../routes/preferences";
import { handleCustomerEmails } from "../routes/customerEmails";

export type SegmentHandler = (
  segments: string[],
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL
) => Response | Promise<Response>;

export async function route(request: Request, env: Env, ctx: ExecutionContext) {
  const url = new URL(request.url);
  const segments = url.pathname.split("/").filter(Boolean);

  if (segments.length === 0) {
    return notFound("Route not found");
  }

  return await routesRoot(segments, request, env, ctx, url);
}

export async function handleSegment(
  segments: string[],
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
  handlers: Record<string, SegmentHandler>,
  fallback: SegmentHandler
) {
  if (segments.length === 0) {
    return await fallback(segments, request, env, ctx, url);
  }

  const [head, ...tail] = segments;
  const handler = handlers[head];

  if (!handler) {
    return await fallback(tail, request, env, ctx, url);
  }

  return await handler(tail, request, env, ctx, url);
}

async function routesRoot(
  segments: string[],
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL
) {
  return await handleSegment(
    segments,
    request,
    env,
    ctx,
    url,
    {
      "customer-events": handleProducerApi,
      health: handleHealth,
      configurator: handleConfigurator,
      projects: handleProjects,
      events: handleEvents,
      plan: handlePlan,
      templates: handleTemplates,
      "commercial-records": handleCommercialRecords,
      tasks: handleTasks,
      "task-files": handleTaskFiles,
      ingest: handleIngest,
      workspaces: handleWorkspaces,
      integrations: handleIntegrations,
      "inquiry-replies": handleInquiryReplies,
      "website-intake": handleWebsiteIntake,
      "website-submissions": handleWebsiteSubmissions,
      admin: handleAdmin,
      me: handleMe,
      customers: handleCustomers,
      "customer-files": handleCustomerFiles,
      preferences: handlePreferences,
      "customer-emails": handleCustomerEmails,
    },
    () => notFound("Route not found")
  );
}
