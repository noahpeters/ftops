# FTOPS UI source inventory

Generated with `node tools/audit-ui-patterns.mjs`.

Textual candidates only: native elements are not automatically defects (for example file inputs). Shared imports do not establish compliance. This inventory does not verify rendering, permissions, accessibility or behavior. See [the audit](ftops-ui-design-system-audit.md) for route coverage and follow-up work.

## Registered routes

| Declared path segment (relative to parent) | Route module |
| --- | --- |
| Index | routes/index.tsx |
| legal | routes/legal-layout.tsx |
| privacy | routes/legal-privacy.tsx |
| eula | routes/legal-eula.tsx |
| (root) | routes/root.tsx |
| plan-preview | routes/plan-preview.tsx |
| plan-preview/:recordUri | routes/plan-preview-record.tsx |
| analytics | routes/analytics.tsx |
| configurator | routes/configurator.tsx |
| events | routes/events.tsx |
| demo | routes/demo.tsx |
| templates | routes/templates.tsx |
| templates/:templateKey | routes/templates-template.tsx |
| projects | routes/projects.tsx |
| projects/:projectId | routes/projects-project.tsx |
| customers | routes/customers.tsx |
| customers/:customerId | routes/customers-customer.tsx |
| tasks | routes/tasks.tsx |
| tasks/kanban | routes/tasks-kanban.tsx |
| integrations | routes/integrations.tsx |
| integrations/:integrationId/analytics | routes/integration-analytics.tsx |
| ingest | routes/ingest.tsx |
| workspaces | routes/workspaces.tsx |
| users | routes/users.tsx |
| * | routes/not-found.tsx |

## All TSX modules

| Module | Shared UI import | Native buttons | Native fields | Native tables | Native dialogs / dialog roles | Local token import |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| App.tsx | Yes | 0 | 0 | 0 | 0 | — |
| components/DevMigrationBanner.tsx | Yes | 0 | 0 | 0 | 0 | — |
| components/JsonView.tsx | Yes | 0 | 0 | 0 | 0 | — |
| components/LegalDocument.tsx | Yes | 0 | 0 | 0 | 0 | — |
| components/RightSideEditor.tsx | Yes | 0 | 0 | 0 | 0 | — |
| components/ServerStatus.tsx | Yes | 0 | 0 | 0 | 0 | — |
| entry.client.tsx | — | 0 | 0 | 0 | 0 | — |
| entry.server.tsx | — | 0 | 0 | 0 | 0 | — |
| features/RecordSidebar.tsx | — | 0 | 0 | 0 | 0 | — |
| features/analytics/AcquisitionDashboard.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/analytics/SessionExplorer.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/analytics/TrafficChart.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/configurator/ConfiguratorPanel.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/configurator/CostReport.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/configurator/SketchupExport.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/customers/CustomerDirectory.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/customers/CustomerNoteForm.tsx | Yes | 0 | 1 | 0 | 0 | — |
| features/customers/CustomerQualification.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/customers/CustomersPanel.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/customers/InquiryReplies.tsx | Yes | 0 | 2 | 0 | 0 | — |
| features/demo/DemoPanel.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/demo/PayloadEditor.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/demo/ScenarioDetails.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/demo/ScenarioPicker.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/ingest/IngestPanel.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/integrations/IntegrationsPanel.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/kanban/TasksKanbanPanel.tsx | Yes | 0 | 1 | 0 | 0 | — |
| features/planPreview/ContextViewer.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/planPreview/RecordSidebar.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/projects/ProjectsPanel.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/tasks/TaskDetailDrawer.tsx | Yes | 0 | 1 | 0 | 0 | — |
| features/tasks/TasksBoard.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/templates/TemplatesPanel.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/users/UsersPanel.tsx | Yes | 0 | 0 | 0 | 0 | — |
| features/workspaces/WorkspacesPanel.tsx | Yes | 0 | 0 | 0 | 0 | — |
| root.tsx | Yes | 0 | 0 | 0 | 0 | — |
| routes/analytics.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/configurator.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/customers-customer.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/customers.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/demo.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/events.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/index.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/ingest.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/integration-analytics.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/integrations.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/legal-eula.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/legal-layout.tsx | Yes | 0 | 0 | 0 | 0 | — |
| routes/legal-privacy.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/not-found.tsx | Yes | 0 | 0 | 0 | 0 | — |
| routes/plan-preview-record.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/plan-preview.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/projects-project.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/projects.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/root.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/tasks-kanban.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/tasks.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/templates-template.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/templates.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/users.tsx | — | 0 | 0 | 0 | 0 | — |
| routes/workspaces.tsx | — | 0 | 0 | 0 | 0 | — |

Scanned 61 TSX modules in `apps/ui/src`.
