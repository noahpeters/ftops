import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [
  route("auth/screen", "routes/auth-screen.tsx"),
  route("legal", "routes/legal-layout.tsx", [
    route("privacy", "routes/legal-privacy.tsx"),
    route("eula", "routes/legal-eula.tsx"),
  ]),
  route("", "routes/root.tsx", [
    index("routes/index.tsx"),
    route("plan-preview", "routes/plan-preview.tsx"),
    route("plan-preview/:recordUri", "routes/plan-preview-record.tsx"),
    route("analytics", "routes/analytics.tsx"),
    route("configurator", "routes/configurator.tsx"),
    route("events", "routes/events.tsx"),
    route("demo", "routes/demo.tsx"),
    route("templates", "routes/templates.tsx"),
    route("templates/:templateKey", "routes/templates-template.tsx"),
    route("projects", "routes/projects.tsx"),
    route("projects/:projectId", "routes/projects-project.tsx"),
    route("customers", "routes/customers.tsx"),
    route("customers/:customerId", "routes/customers-customer.tsx"),
    route("tasks", "routes/tasks.tsx"),
    route("tasks/kanban", "routes/tasks-kanban.tsx"),
    route("integrations", "routes/integrations.tsx"),
    route("integrations/:integrationId/analytics", "routes/integration-analytics.tsx"),
    route("ingest", "routes/ingest.tsx"),
    route("workspaces", "routes/workspaces.tsx"),
    route("users", "routes/users.tsx"),
    route("*", "routes/not-found.tsx"),
  ]),
] satisfies RouteConfig;
