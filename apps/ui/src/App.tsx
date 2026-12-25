"use client";

import { WorkspacePage } from "~/components/WorkspacePage";
import {
  Button,
  DataTable,
  Panel,
  Status,
  Switch,
  TextArea,
  type TableQuery,
  Icon,
  Select,
  TextInput,
  ThemeProvider,
  WorkspaceLayout,
  type NavigationGroup,
} from "@from-trees/ui";
import { color, space } from "@from-trees/ui/tokens.stylex";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Navigate, Outlet, useLocation, useNavigate, useParams } from "react-router";
import stylex from "~/lib/stylex";

import { buildUrl, fetchJson, fetchMe, setDebugEmailHeader } from "./lib/api";
import { DevMigrationBanner } from "./components/DevMigrationBanner";
import { ServerStatus } from "./components/ServerStatus";
import { JsonView } from "./components/JsonView";
import { DemoPanel } from "./features/demo/DemoPanel";
import { ContextViewer } from "./features/planPreview/ContextViewer";
import { RecordSidebar } from "./features/planPreview/RecordSidebar";
import { ProjectsPanel } from "./features/projects/ProjectsPanel";
import { TemplatesPanel } from "./features/templates/TemplatesPanel";
import { createProjectFromRecord, materializeProject } from "./features/projects/api";
import { ApplicationConsent } from "./features/integrations/Applications";
import { IntegrationsPanel } from "./features/integrations/IntegrationsPanel";
import { IngestPanel } from "./features/ingest/IngestPanel";
import { listWorkspaces, type WorkspaceRow } from "./features/workspaces/api";
import { WorkspacesPanel } from "./features/workspaces/WorkspacesPanel";
import { TasksBoard } from "./features/tasks/TasksBoard";
import { StaffSignInSettings } from "./features/workspaces/StaffSignInSettings";
import { UsersPanel } from "./features/users/UsersPanel";
import { CustomersPanel } from "./features/customers/CustomersPanel";
import { getPreferences, setPreference, type UserPreferences } from "./features/preferences/api";

import { websiteAnalyticsPath } from "./features/analytics/model";
import { AcquisitionDashboard } from "./features/analytics/AcquisitionDashboard";
import { ConfiguratorPanel } from "./features/configurator/ConfiguratorPanel";

const EXAMPLE_URIS = ["manual://proposal/demo", "shopify://order/example", "qbo://invoice/example"];

const styles = stylex.create({
  app: {
    height: { default: "calc(100dvh - 16px)", "@media (max-width: 640px)": "100dvh" },
    display: "flex",
    flexDirection: "column",
    backgroundColor: color.canvas,
    color: color.ink,
  },
  workspaceBody: { flexGrow: 1, minHeight: 0, minWidth: 0 },
  mainContent: { minWidth: 0, overflowWrap: "anywhere" },
  appHeader: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: { default: space.md, "@media (max-width: 640px)": space.sm },
    padding: { default: "10px 16px", "@media (max-width: 640px)": "8px 12px" },
    backgroundColor: color.surface,
    borderBottom: `1px solid ${color.border}`,
  },
  brand: {
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    fontWeight: 650,
    fontSize: "19px",
  },
  workspaceSelect: {
    minWidth: 0,
    maxWidth: "min(260px, 100%)",
    flex: { default: null, "@media (max-width: 640px)": "1 1 0" },
  },
  logout: {
    marginInlineStart: "auto",
    padding: "8px 4px",
    textDecoration: { default: "none", ":hover": "underline" },
    color: color.ink,
  },
  loadingPanel: {
    padding: { default: "24px 32px", "@media (max-width: 640px)": "12px 4px" },
  },
  previewLayout: {
    display: "grid",
    gridTemplateColumns: {
      default: "280px minmax(0, 1fr)",
      "@media (max-width: 960px)": "minmax(0, 1fr)",
    },
    gap: "24px",
    alignItems: "flex-start",
  },
  previewMain: {
    display: "flex",
    flexDirection: "column",
    gap: "16px",
  },
  formRow: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  exampleRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    alignItems: "center",
  },
  secondaryButton: {
    border: `1px solid ${color.border}`,
    backgroundColor: color.surface,
    color: color.ink,
    padding: "8px 12px",
    borderRadius: 4,
    cursor: "pointer",
  },
  checkbox: {
    display: "inline-flex",
    gap: "6px",
    alignItems: "center",
  },
  urlHint: {
    fontSize: "12px",
    color: color.muted,
  },
  highlight: {
    padding: "12px 14px",
    borderRadius: 8,
    backgroundColor: color.subtle,
    border: `1px solid ${color.border}`,
  },
  highlightWarning: {
    backgroundColor: color.warningSurface,
    borderColor: color.warning,
  },
  results: {
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  },
  error: {
    color: color.danger,
  },
  meta: {
    display: "flex",
    flexWrap: "wrap",
    gap: "12px",
    fontSize: "12px",
    color: color.muted,
  },
  metaText: {
    fontSize: "14px",
    lineHeight: "1.5",
    color: color.muted,
  },
  jsonBlock: {
    border: `1px solid ${color.border}`,
    borderRadius: 8,
    backgroundColor: color.surface,
    overflow: "hidden",
  },
  jsonHeader: {
    padding: "10px 14px",
    borderBottom: `1px solid ${color.border}`,
    backgroundColor: color.subtle,
    fontSize: "12px",
    textTransform: "uppercase",
    letterSpacing: "0.08em",
  },
  tableWrap: {
    border: `1px solid ${color.border}`,
    borderRadius: 8,
    overflowX: "auto",
  },
  empty: {
    color: color.muted,
  },
  divider: {
    height: "1px",
    backgroundColor: color.border,
    margin: "12px 0",
  },
  panelSub: {
    marginTop: "16px",
  },
  formGrid: {
    display: "grid",
    gap: "12px",
  },
  fullWidth: {
    gridColumn: "1 / -1",
  },
});

type PlanPreviewState = {
  status?: number;
  url?: string;
  durationMs?: number;
  data?: unknown;
  text?: string;
  error?: string;
};

type EventsState = {
  status?: number;
  url?: string;
  durationMs?: number;
  data?: unknown;
  text?: string;
  error?: string;
};

type EventsTestState = {
  status?: number;
  url?: string;
  durationMs?: number;
  data?: unknown;
  text?: string;
  error?: string;
};

type ActorInfo = {
  email: string;
  isSystemAdmin: boolean;
  workspaceIds: string[];
  workspaceAdminIds: string[];
  cabinetAnalyticsWorkspaceId: string | null;
  websiteAnalyticsIntegration: { id: string; workspaceId: string } | null;
};

type AppContextValue = {
  recordUri: string;
  setRecordUri: (value: string) => void;
  autoRunOnSelect: boolean;
  setAutoRunOnSelect: (value: boolean) => void;
  previewState: PlanPreviewState;
  previewLoading: boolean;
  materializeMessage: string | null;
  materializeLoading: boolean;
  runPreview: (nextUri?: string) => Promise<void>;
  materializeTasks: () => Promise<void>;
  previewUrl: string;
  planId?: string;
  warnings?: string[];
  contextLookup: Record<string, { title?: string | null }>;
  eventsState: EventsState;
  eventsLoading: boolean;
  refreshEvents: () => Promise<void>;
  expandedRowIndex: number | null;
  setExpandedRowIndex: (value: number | null) => void;
  events: unknown[];
  testSource: string;
  setTestSource: (value: string) => void;
  testType: string;
  setTestType: (value: string) => void;
  testExternalId: string;
  setTestExternalId: (value: string) => void;
  testPayload: string;
  setTestPayload: (value: string) => void;
  testState: EventsTestState;
  testLoading: boolean;
  runEventsTest: () => Promise<void>;
  idempotencyKey?: string;
  copyToClipboard: (label: string, value: string) => Promise<void>;
  selectedProjectId: string | null;
  setSelectedProjectId: (value: string | null) => void;
  debugEmail: string;
  setDebugEmail: (value: string) => void;
  workspaces: WorkspaceRow[];
  workspaceLoading: boolean;
  selectedWorkspaceId: string | null;
  setSelectedWorkspaceId: (value: string | null) => void;
  actor: ActorInfo | null;
  chosenReportingWorkspace: string | null;
  websiteIntegrationId: string | null;
  actorLoading: boolean;
  userPreferences: UserPreferences;
  updateUserPreference: (
    key: keyof UserPreferences,
    value: UserPreferences[keyof UserPreferences]
  ) => void;
};

const AppContext = createContext<AppContextValue | null>(null);

export function useAppState(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error("useAppState must be used within AppContext provider.");
  }
  return context;
}

export default function App(): JSX.Element {
  const navigate = useNavigate();
  const location = useLocation();
  const selectingGrant =
    /^\/integrations\/?$/i.test(location.pathname) &&
    new URLSearchParams(location.search).has("authorize");

  const [recordUri, setRecordUri] = useState<string>("");
  const [autoRunOnSelect, setAutoRunOnSelect] = useState<boolean>(true);

  const [previewState, setPreviewState] = useState<PlanPreviewState>({});
  const [previewLoading, setPreviewLoading] = useState(false);
  const [materializeMessage, setMaterializeMessage] = useState<string | null>(null);
  const [materializeLoading, setMaterializeLoading] = useState(false);

  const [eventsState, setEventsState] = useState<EventsState>({});
  const [eventsLoading, setEventsLoading] = useState(false);
  const [expandedRowIndex, setExpandedRowIndex] = useState<number | null>(null);

  const [testSource, setTestSource] = useState("manual");
  const [testType, setTestType] = useState("preview");
  const [testExternalId, setTestExternalId] = useState("example-1");
  const [testPayload, setTestPayload] = useState('{\n  "hello": "world"\n}');
  const [testState, setTestState] = useState<EventsTestState>({});
  const [testLoading, setTestLoading] = useState(false);
  const [clipboardNotice, setClipboardNotice] = useState<{
    message: string;
    failed: boolean;
  } | null>(null);

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [debugEmail, setDebugEmail] = useState<string>("");
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([]);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [actor, setActor] = useState<ActorInfo | null>(null);
  const [actorLoading, setActorLoading] = useState(false);
  const [userPreferences, setUserPreferences] = useState<UserPreferences>({});
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    setDebugEmailHeader(debugEmail);
  }, [debugEmail]);

  const refreshWorkspaces = useCallback(async () => {
    setWorkspaceLoading(true);
    const result = await listWorkspaces();
    if (result.ok && result.data) {
      setWorkspaces(result.data);
      const exists = selectedWorkspaceId
        ? result.data.some((workspace) => workspace.id === selectedWorkspaceId)
        : false;
      if (!exists) {
        const fallback =
          result.data.find(
            (workspace) =>
              workspace.id === new URLSearchParams(window.location.search).get("workspace")
          ) ??
          result.data.find((workspace) => workspace.slug === "default") ??
          result.data[0];
        setSelectedWorkspaceId(fallback?.id ?? null);
      }
    }
    setWorkspaceLoading(false);
  }, [selectedWorkspaceId]);

  const refreshActor = useCallback(async () => {
    setActorLoading(true);
    const [actorResult, preferenceResult] = await Promise.all([fetchMe(), getPreferences()]);
    if (actorResult.ok && actorResult.data) {
      setActor(actorResult.data);
      const preferences = preferenceResult.ok ? (preferenceResult.data ?? {}) : {};
      setUserPreferences(preferences);
    } else {
      setActor(null);
      setUserPreferences({});
    }
    setActorLoading(false);
  }, []);

  const updateUserPreference = useCallback(
    (key: keyof UserPreferences, value: UserPreferences[keyof UserPreferences]) => {
      setUserPreferences((current) => ({ ...current, [key]: value }));
      void setPreference(key, value);
    },
    []
  );

  useEffect(() => {
    void refreshWorkspaces();
  }, [refreshWorkspaces, debugEmail]);

  useEffect(() => {
    void refreshActor();
  }, [refreshActor, debugEmail]);

  const previewUrl = useMemo(() => {
    if (!recordUri.trim()) return "";
    return buildUrl("/plan/preview", { record_uri: recordUri.trim() });
  }, [recordUri]);

  const contextLookup = useMemo(() => {
    if (!previewState.data || typeof previewState.data !== "object") {
      return {};
    }
    const contexts = (
      previewState.data as {
        contexts?: { deliverables?: Array<{ key: string; title?: string | null }> };
      }
    ).contexts;
    const deliverables = contexts?.deliverables ?? [];
    return deliverables.reduce<Record<string, { title?: string | null }>>((acc, deliverable) => {
      if (deliverable?.key) {
        acc[deliverable.key] = { title: deliverable.title ?? null };
      }
      return acc;
    }, {});
  }, [previewState.data]);

  async function runPreview(nextUri?: string): Promise<void> {
    const targetUri = (nextUri ?? recordUri).trim();
    if (!targetUri) {
      setPreviewState({ error: "Record URI is required." });
      return;
    }

    if (nextUri !== undefined) {
      setRecordUri(nextUri);
    }

    const url = buildUrl("/plan/preview", { record_uri: targetUri });
    setPreviewLoading(true);
    setPreviewState({ url });

    try {
      const result = await fetchJson(url, { method: "GET" });
      setPreviewState({
        url,
        status: result.status,
        durationMs: result.durationMs,
        data: result.data ?? undefined,
        text: result.text,
        error: !result.ok
          ? `Request failed with status ${result.status}.`
          : result.data === null && result.text
            ? "Response was not valid JSON."
            : undefined,
      });
    } catch (error) {
      setPreviewState({
        url,
        error: error instanceof Error ? error.message : "Failed to fetch preview.",
      });
    } finally {
      setPreviewLoading(false);
    }
  }

  async function materializeTasks(): Promise<void> {
    const uri = recordUri.trim();
    if (!uri) {
      setMaterializeMessage("Record URI is required.");
      return;
    }
    setMaterializeLoading(true);
    setMaterializeMessage(null);

    try {
      const projectResult = await createProjectFromRecord(uri, selectedWorkspaceId);
      if (!projectResult.ok || !projectResult.data) {
        setMaterializeMessage(projectResult.text || "Failed to create project.");
        return;
      }

      const projectId = projectResult.data.project.id;
      const materializeResult = await materializeProject(projectId);
      if (!materializeResult.ok || !materializeResult.data) {
        setMaterializeMessage(materializeResult.text || "Failed to materialize tasks.");
        return;
      }

      const { alreadyMaterialized, tasksCreated } = materializeResult.data;
      setMaterializeMessage(
        alreadyMaterialized
          ? "Already materialized (no changes)."
          : `Created ${tasksCreated} tasks.`
      );
      setSelectedProjectId(projectId);
      navigate("/projects");
    } catch (error) {
      setMaterializeMessage(error instanceof Error ? error.message : "Materialize failed.");
    } finally {
      setMaterializeLoading(false);
    }
  }

  async function refreshEvents(): Promise<void> {
    const url = buildUrl("/events");
    setEventsLoading(true);
    setEventsState({ url });
    setExpandedRowIndex(null);

    try {
      const result = await fetchJson(url, { method: "GET", credentials: "include" });
      setEventsState({
        url,
        status: result.status,
        durationMs: result.durationMs,
        data: result.data ?? undefined,
        text: result.text,
        error: !result.ok
          ? `Request failed with status ${result.status}.`
          : result.data === null && result.text
            ? "Response was not valid JSON."
            : undefined,
      });
    } catch (error) {
      setEventsState({
        url,
        error: error instanceof Error ? error.message : "Failed to load events.",
      });
    } finally {
      setEventsLoading(false);
    }
  }

  async function runEventsTest(): Promise<void> {
    const url = buildUrl("/events/test");
    setTestLoading(true);
    setTestState({ url });

    let payload: unknown;
    try {
      payload = testPayload.trim() ? JSON.parse(testPayload) : {};
    } catch (error) {
      setTestState({
        url,
        error: "Payload must be valid JSON.",
      });
      setTestLoading(false);
      return;
    }

    try {
      const result = await fetchJson(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          source: testSource,
          type: testType,
          externalId: testExternalId,
          payload,
        }),
      });

      setTestState({
        url,
        status: result.status,
        durationMs: result.durationMs,
        data: result.data ?? undefined,
        text: result.text,
        error: !result.ok
          ? `Request failed with status ${result.status}.`
          : result.data === null && result.text
            ? "Response was not valid JSON."
            : undefined,
      });
    } catch (error) {
      setTestState({
        url,
        error: error instanceof Error ? error.message : "Failed to post test event.",
      });
    } finally {
      setTestLoading(false);
    }
  }

  const planId =
    typeof previewState.data === "object" && previewState.data
      ? (previewState.data as { plan_id?: string }).plan_id
      : undefined;

  const warnings =
    typeof previewState.data === "object" && previewState.data
      ? (previewState.data as { warnings?: string[] }).warnings
      : undefined;

  const isSystemAdmin = actor?.isSystemAdmin ?? false;
  const isWorkspaceAdmin = Boolean(
    isSystemAdmin || (selectedWorkspaceId && actor?.workspaceAdminIds.includes(selectedWorkspaceId))
  );
  const isWorkspaceMember = Boolean(
    isSystemAdmin || (selectedWorkspaceId && actor?.workspaceIds.includes(selectedWorkspaceId))
  );

  const idempotencyKey =
    typeof testState.data === "object" && testState.data
      ? (testState.data as { idempotencyKey?: string; idempotency_key?: string }).idempotencyKey ||
        (testState.data as { idempotencyKey?: string; idempotency_key?: string }).idempotency_key
      : undefined;

  const events: unknown[] = Array.isArray(eventsState.data)
    ? eventsState.data
    : Array.isArray((eventsState.data as { events?: unknown[] } | undefined)?.events)
      ? ((eventsState.data as { events?: unknown[] }).events ?? [])
      : [];

  async function copyToClipboard(label: string, value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setClipboardNotice({ message: `${label} copied to clipboard.`, failed: false });
    } catch {
      setClipboardNotice({ message: "Copy failed. Please copy manually.", failed: true });
    }
  }

  const chosenReportingWorkspace =
    selectedWorkspaceId && actor?.cabinetAnalyticsWorkspaceId === selectedWorkspaceId
      ? selectedWorkspaceId
      : null;
  const websiteIntegration = actor?.websiteAnalyticsIntegration;
  const websiteIntegrationId =
    websiteIntegration?.workspaceId === selectedWorkspaceId
      ? (websiteIntegration?.id ?? null)
      : null;
  const websiteHref = websiteIntegrationId ? websiteAnalyticsPath(websiteIntegrationId) : null;
  const appContextValue: AppContextValue = {
    chosenReportingWorkspace,
    websiteIntegrationId,
    recordUri,
    setRecordUri,
    autoRunOnSelect,
    setAutoRunOnSelect,
    previewState,
    previewLoading,
    materializeMessage,
    materializeLoading,
    runPreview,
    materializeTasks,
    previewUrl,
    planId,
    warnings,
    contextLookup,
    eventsState,
    eventsLoading,
    refreshEvents,
    expandedRowIndex,
    setExpandedRowIndex,
    events,
    testSource,
    setTestSource,
    testType,
    setTestType,
    testExternalId,
    setTestExternalId,
    testPayload,
    setTestPayload,
    testState,
    testLoading,
    runEventsTest,
    idempotencyKey,
    copyToClipboard,
    selectedProjectId,
    setSelectedProjectId,
    debugEmail,
    setDebugEmail,
    workspaces,
    workspaceLoading,
    selectedWorkspaceId,
    setSelectedWorkspaceId,
    actor,
    actorLoading,
    userPreferences,
    updateUserPreference,
  };

  const navigation: NavigationGroup[] = [];
  if (isWorkspaceMember) {
    navigation.push({
      id: "operations",
      href: "/customers",
      label: "Operations",
      items: [
        { id: "customers", href: "/customers", label: "Customers", icon: "users" },
        { id: "projects", href: "/projects", label: "Projects", icon: "folder" },
        { id: "tasks", href: "/tasks", label: "Tasks", icon: "check" },
        ...(websiteHref
          ? ([
              {
                id: "website-analytics",
                href: websiteHref,
                label: "Website analytics",
                icon: "view",
              },
            ] satisfies NavigationGroup["items"])
          : []),
        ...(chosenReportingWorkspace
          ? ([
              {
                id: "configurator",
                href: "/configurator",
                label: "Configurator",
                icon: "settings",
              },
            ] satisfies NavigationGroup["items"])
          : []),
      ],
    });
  }
  if (isWorkspaceAdmin) {
    navigation.push({
      id: "administration",
      href: "/templates",
      label: "Administration",
      items: [
        { id: "templates", href: "/templates", label: "Templates", icon: "document" },
        { id: "integrations", href: "/integrations", label: "Integrations", icon: "link" },
        { id: "ingest", href: "/ingest", label: "Ingest", icon: "inbox" },
        { id: "users", href: "/users", label: "Users", icon: "users" },
      ],
    });
  }
  if (isSystemAdmin) {
    navigation.push({
      id: "system",
      href: "/workspaces",
      label: "System",
      items: [
        { id: "plan-preview", href: "/plan-preview", label: "Plan Preview", icon: "document" },
        { id: "events", href: "/events", label: "Events Viewer", icon: "history" },
        { id: "demo", href: "/demo", label: "Demo", icon: "view" },
        { id: "workspaces", href: "/workspaces", label: "Workspaces", icon: "folder" },
      ],
    });
  }

  return (
    <AppContext.Provider value={appContextValue}>
      <ThemeProvider>
        <div className={stylex(styles.app)}>
          <header>
            <div className={stylex(styles.appHeader)}>
              <span className={stylex(styles.brand)}>
                <Icon name="table" />
                ftops
              </span>
              {!selectingGrant && (
                <div className={stylex(styles.workspaceSelect)}>
                  <Select
                    id="workspace-select"
                    aria-label="Workspace"
                    value={selectedWorkspaceId ?? ""}
                    onChange={(event) => setSelectedWorkspaceId(event.target.value)}
                    disabled={workspaceLoading || workspaces.length === 0}
                  >
                    {workspaces.length === 0 && <option value="">Workspace</option>}
                    {workspaces.map((workspace) => (
                      <option key={workspace.id} value={workspace.id}>
                        {workspace.name}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
              {import.meta.env.DEV && (
                <TextInput
                  id="debug-email"
                  aria-label="Dev identity"
                  type="email"
                  placeholder="Dev identity"
                  value={debugEmail}
                  onChange={(event) => setDebugEmail(event.target.value)}
                />
              )}
              <a className={stylex(styles.logout)} href="/auth/sign-out">
                Log out
              </a>
            </div>
            <ServerStatus />
          </header>
          <main data-ftops-workspace className={stylex(styles.workspaceBody)}>
            <WorkspaceLayout
              title="Navigation"
              groups={navigation}
              activeId={
                location.pathname === websiteHref
                  ? "website-analytics"
                  : (location.pathname.split("/")[1] ?? "")
              }
              onNavigate={({ href }) => navigate(href)}
            >
              <div className={stylex(styles.mainContent)}>
                <DevMigrationBanner />
                {clipboardNotice && (
                  <Status tone={clipboardNotice.failed ? "danger" : "success"}>
                    {clipboardNotice.message}
                  </Status>
                )}
                <Outlet />
              </div>
            </WorkspaceLayout>
          </main>
        </div>
      </ThemeProvider>
    </AppContext.Provider>
  );
}

export function PlanPreviewRoute(): JSX.Element {
  const {
    actor,
    actorLoading,
    recordUri,
    setRecordUri,
    autoRunOnSelect,
    setAutoRunOnSelect,
    previewState,
    previewLoading,
    materializeMessage,
    materializeLoading,
    runPreview,
    materializeTasks,
    previewUrl,
    planId,
    warnings,
    copyToClipboard,
  } = useAppState();
  const navigate = useNavigate();
  const { recordUri: recordUriParam } = useParams();
  const lastParamRef = useRef<string | null>(null);

  useEffect(() => {
    if (!recordUriParam) return;
    const decoded = decodeURIComponent(recordUriParam);
    if (decoded && decoded !== recordUri) {
      setRecordUri(decoded);
    }
    if (decoded && autoRunOnSelect && lastParamRef.current !== decoded) {
      lastParamRef.current = decoded;
      void runPreview(decoded);
    }
  }, [autoRunOnSelect, recordUri, recordUriParam, runPreview, setRecordUri]);

  const navigateToRecord = useCallback(
    (nextUri: string, shouldRun: boolean) => {
      const trimmed = nextUri.trim();
      if (!trimmed) return;
      const decodedCurrent = recordUriParam ? decodeURIComponent(recordUriParam) : "";
      setRecordUri(trimmed);
      if (trimmed !== decodedCurrent) {
        navigate(`/plan-preview/${encodeURIComponent(trimmed)}`);
      }
      if (shouldRun) {
        void runPreview(trimmed);
      }
    },
    [navigate, recordUriParam, runPreview, setRecordUri]
  );

  if (actorLoading) {
    return (
      <section className={stylex(styles.loadingPanel)}>
        <Status>Loading…</Status>
      </section>
    );
  }
  if (!actor?.isSystemAdmin) {
    return <NotAuthorized />;
  }

  return (
    <WorkspacePage label="Operations" title="Plan Preview">
      <div className={stylex(styles.previewLayout)}>
        <RecordSidebar
          selectedUri={recordUri}
          onSelect={(uri) => {
            navigateToRecord(uri, autoRunOnSelect);
          }}
        />
        <div className={stylex(styles.previewMain)}>
          <TextInput
            label="Record URI"
            value={recordUri}
            onChange={(event) => setRecordUri(event.target.value)}
            placeholder="manual://proposal/demo"
          />

          <div className={stylex(styles.exampleRow)}>
            <span>Example URIs:</span>
            {EXAMPLE_URIS.map((uri) => (
              <Button key={uri} type="button" onPress={() => navigateToRecord(uri, false)}>
                {uri}
              </Button>
            ))}
          </div>

          <div className={stylex(styles.actions)}>
            <Button
              type="button"
              onPress={() => {
                void runPreview();
                const trimmed = recordUri.trim();
                if (trimmed) {
                  const decodedCurrent = recordUriParam ? decodeURIComponent(recordUriParam) : "";
                  if (trimmed !== decodedCurrent) {
                    navigate(`/plan-preview/${encodeURIComponent(trimmed)}`);
                  }
                }
              }}
              isDisabled={previewLoading}
            >
              {previewLoading ? "Running..." : "Run Preview"}
            </Button>
            <Button
              type="button"
              onPress={materializeTasks}
              isDisabled={materializeLoading || !recordUri.trim()}
            >
              {materializeLoading ? "Materializing..." : "Create Project + Materialize Tasks"}
            </Button>
            <Switch
              label="Auto-run on select"
              selected={autoRunOnSelect}
              onChange={setAutoRunOnSelect}
            />
            {previewUrl && <span className={stylex(styles.urlHint)}>{previewUrl}</span>}
          </div>

          {materializeMessage && (
            <Status>
              <strong>Materialize:</strong> {materializeMessage}
            </Status>
          )}

          <div className={stylex(styles.results)}>
            {previewState.error && <Status tone="danger">{previewState.error}</Status>}

            {previewState.status !== undefined && (
              <div className={stylex(styles.meta)}>
                <div>
                  <strong>Status:</strong> {previewState.status}
                </div>
                <div>
                  <strong>Duration:</strong> {previewState.durationMs} ms
                </div>
                <div>
                  <strong>Request URL:</strong> {previewState.url}
                </div>
              </div>
            )}

            {planId && (
              <div className={stylex(styles.highlight)}>
                <div>
                  <strong>plan_id:</strong> {planId}
                </div>
                <Button type="button" onPress={() => copyToClipboard("plan_id", planId)}>
                  Copy plan_id
                </Button>
              </div>
            )}

            {warnings && warnings.length > 0 && (
              <Status tone="warning">
                <strong>Warnings:</strong>
                <ul>
                  {warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </Status>
            )}

            <ContextViewer data={previewState.data} />

            {previewState.data !== undefined && (
              <Panel
                title="Response JSON"
                actions={
                  <>
                    {" "}
                    <Button
                      type="button"
                      onPress={() =>
                        copyToClipboard(
                          "response JSON",
                          previewState.text || JSON.stringify(previewState.data, null, 2)
                        )
                      }
                    >
                      Copy JSON
                    </Button>{" "}
                  </>
                }
              >
                <JsonView data={previewState.data} />
              </Panel>
            )}

            {previewState.data === undefined && previewState.text && (
              <Panel
                title="Response Text"
                actions={
                  <>
                    {" "}
                    <Button
                      type="button"
                      onPress={() => copyToClipboard("response text", previewState.text || "")}
                    >
                      Copy text
                    </Button>{" "}
                  </>
                }
              >
                <pre>{previewState.text}</pre>
              </Panel>
            )}
          </div>
        </div>
      </div>
    </WorkspacePage>
  );
}

export function EventsRoute(): JSX.Element {
  const {
    actor,
    actorLoading,
    eventsState,
    eventsLoading,
    refreshEvents,
    events,
    expandedRowIndex,
    setExpandedRowIndex,
    testSource,
    setTestSource,
    testType,
    setTestType,
    testExternalId,
    setTestExternalId,
    testPayload,
    setTestPayload,
    testState,
    testLoading,
    runEventsTest,
    idempotencyKey,
    copyToClipboard,
  } = useAppState();

  const [eventQuery, setEventQuery] = useState<TableQuery>({
    search: "",
    filters: {},
    sort: null,
    page: 1,
    pageSize: 25,
  });
  const eventRows = events
    .map((event, index) => ({ row: event as Record<string, unknown>, index }))
    .filter((item) =>
      JSON.stringify(item.row).toLowerCase().includes(eventQuery.search.toLowerCase())
    );

  if (actorLoading) {
    return (
      <section className={stylex(styles.loadingPanel)}>
        <Status>Loading…</Status>
      </section>
    );
  }
  if (!actor?.isSystemAdmin) {
    return <NotAuthorized />;
  }

  return (
    <WorkspacePage label="Operations" title="Events Viewer">
      <div className={stylex(styles.actions)}>
        <Button type="button" onPress={refreshEvents} isDisabled={eventsLoading}>
          {eventsLoading ? "Refreshing..." : "Refresh"}
        </Button>
        {eventsState.url && <span className={stylex(styles.urlHint)}>{eventsState.url}</span>}
      </div>

      <div className={stylex(styles.results)}>
        {eventsState.error && <Status tone="danger">{eventsState.error}</Status>}

        {eventsState.status !== undefined && (
          <div className={stylex(styles.meta)}>
            <div>
              <strong>Status:</strong> {eventsState.status}
            </div>
            <div>
              <strong>Duration:</strong> {eventsState.durationMs} ms
            </div>
          </div>
        )}

        <Panel title="Event history">
          <DataTable
            label="Events"
            columns={[
              {
                id: "source",
                label: "Source",
                kind: "text",
                value: (item) => String(item.row.source ?? ""),
              },
              {
                id: "type",
                label: "Type",
                kind: "text",
                value: (item) => String(item.row.type ?? ""),
              },
              {
                id: "external_id",
                label: "External ID",
                kind: "text",
                value: (item) => String(item.row.external_id ?? item.row.externalId ?? ""),
              },
              {
                id: "received_at",
                label: "Received",
                kind: "text",
                value: (item) => String(item.row.received_at ?? item.row.receivedAt ?? ""),
              },
              {
                id: "processed_at",
                label: "Processed",
                kind: "text",
                value: (item) => String(item.row.processed_at ?? item.row.processedAt ?? ""),
              },
              {
                id: "process_error",
                label: "Error",
                kind: "text",
                value: (item) => String(item.row.process_error ?? item.row.processError ?? ""),
              },
            ]}
            query={eventQuery}
            onQueryChange={setEventQuery}
            page={{
              items: eventRows.slice(
                (eventQuery.page - 1) * eventQuery.pageSize,
                eventQuery.page * eventQuery.pageSize
              ),
              total: eventRows.length,
              query: eventQuery,
            }}
            getRowId={(item) => String(item.index)}
            getRowLabel={(item) => String(item.row.type ?? `Event ${item.index + 1}`)}
            onOpenRow={(item) =>
              setExpandedRowIndex(expandedRowIndex === item.index ? null : item.index)
            }
            loading={eventsLoading}
            error={eventsState.error}
            onRetry={refreshEvents}
          />
        </Panel>

        {expandedRowIndex !== null && events[expandedRowIndex] !== undefined && (
          <Panel title="Event Details">
            <JsonView data={events[expandedRowIndex]} />
          </Panel>
        )}
      </div>

      <div className={stylex(styles.divider)} />

      <Panel title="POST /events/test">
        <div className={stylex(styles.formGrid)}>
          <TextInput
            label="Source"
            value={testSource}
            onChange={(event) => setTestSource(event.target.value)}
          />
          <TextInput
            label="Type"
            value={testType}
            onChange={(event) => setTestType(event.target.value)}
          />
          <TextInput
            label="External ID"
            value={testExternalId}
            onChange={(event) => setTestExternalId(event.target.value)}
          />
          <TextArea
            label="Payload JSON"
            rows={6}
            value={testPayload}
            onChange={(event) => setTestPayload(event.target.value)}
          />
        </div>

        <div className={stylex(styles.actions)}>
          <Button type="button" onPress={runEventsTest} isDisabled={testLoading}>
            {testLoading ? "Sending..." : "Send Test Event"}
          </Button>
          {testState.url && <span className={stylex(styles.urlHint)}>{testState.url}</span>}
        </div>

        {testState.error && <Status tone="danger">{testState.error}</Status>}

        {testState.status !== undefined && (
          <div className={stylex(styles.meta)}>
            <div>
              <strong>Status:</strong> {testState.status}
            </div>
            <div>
              <strong>Duration:</strong> {testState.durationMs} ms
            </div>
          </div>
        )}

        {idempotencyKey && (
          <div className={stylex(styles.highlight)}>
            <div>
              <strong>idempotencyKey:</strong> {idempotencyKey}
            </div>
            <Button type="button" onPress={() => copyToClipboard("idempotencyKey", idempotencyKey)}>
              Copy idempotencyKey
            </Button>
          </div>
        )}

        {testState.data !== undefined && (
          <Panel title="Response">
            <JsonView data={testState.data} />
          </Panel>
        )}

        {testState.data === undefined && testState.text && (
          <Panel title="Response Text">
            <pre>{testState.text}</pre>
          </Panel>
        )}
      </Panel>
    </WorkspacePage>
  );
}

export function DemoRoute(): JSX.Element {
  const { actor, actorLoading } = useAppState();
  if (actorLoading) {
    return (
      <section className={stylex(styles.loadingPanel)}>
        <Status>Loading…</Status>
      </section>
    );
  }
  if (!actor?.isSystemAdmin) {
    return <NotAuthorized />;
  }
  return <DemoPanel />;
}

export function TemplatesRoute(): JSX.Element {
  const { selectedWorkspaceId, actor, actorLoading } = useAppState();
  const { templateKey } = useParams();
  const navigate = useNavigate();
  const selectedKey = templateKey ? decodeURIComponent(templateKey) : undefined;
  const isWorkspaceAdmin = Boolean(
    actor?.isSystemAdmin ||
    (selectedWorkspaceId && actor?.workspaceAdminIds.includes(selectedWorkspaceId))
  );
  if (actorLoading) {
    return (
      <section className={stylex(styles.loadingPanel)}>
        <Status>Loading…</Status>
      </section>
    );
  }
  if (!isWorkspaceAdmin) {
    return <NotAuthorized />;
  }

  return (
    <TemplatesPanel
      workspaceId={selectedWorkspaceId}
      selectedTemplateKeyOverride={selectedKey}
      onSelectedTemplateKeyChange={(nextKey) => {
        if (nextKey) {
          navigate(`/templates/${encodeURIComponent(nextKey)}`);
        } else {
          navigate("/templates");
        }
      }}
    />
  );
}

export function CustomersRoute(): JSX.Element {
  const { selectedWorkspaceId, actor, actorLoading, userPreferences, updateUserPreference } =
    useAppState();
  const { customerId } = useParams();
  const isWorkspaceMember = Boolean(
    actor?.isSystemAdmin ||
    (selectedWorkspaceId && actor?.workspaceIds.includes(selectedWorkspaceId))
  );
  if (actorLoading)
    return (
      <section className={stylex(styles.loadingPanel)}>
        <Status>Loading…</Status>
      </section>
    );
  if (!isWorkspaceMember) return <NotAuthorized />;
  return (
    <CustomersPanel
      workspaceId={selectedWorkspaceId}
      customerId={customerId ? decodeURIComponent(customerId) : undefined}
      initialStatuses={userPreferences.customer_status_filters ?? ["lead", "active"]}
      onStatusesChange={(statuses) => updateUserPreference("customer_status_filters", statuses)}
    />
  );
}

export function ProjectsRoute(): JSX.Element {
  const {
    selectedProjectId,
    setSelectedProjectId,
    contextLookup,
    selectedWorkspaceId,
    actor,
    actorLoading,
  } = useAppState();
  const { projectId } = useParams();
  const navigate = useNavigate();
  const isWorkspaceMember = Boolean(
    actor?.isSystemAdmin ||
    (selectedWorkspaceId && actor?.workspaceIds.includes(selectedWorkspaceId))
  );

  useEffect(() => {
    if (!isWorkspaceMember || !projectId) return;
    const decoded = decodeURIComponent(projectId);
    if (decoded && decoded !== selectedProjectId) {
      setSelectedProjectId(decoded);
    }
  }, [isWorkspaceMember, projectId, selectedProjectId, setSelectedProjectId]);

  const handleSelectProject = useCallback(
    (nextId: string | null) => {
      const decodedCurrent = projectId ? decodeURIComponent(projectId) : "";
      if (nextId === decodedCurrent) {
        setSelectedProjectId(nextId);
        return;
      }
      setSelectedProjectId(nextId);
      if (nextId) {
        navigate(`/projects/${encodeURIComponent(nextId)}`);
      } else {
        navigate("/projects");
      }
    },
    [navigate, projectId, setSelectedProjectId]
  );

  if (actorLoading) {
    return (
      <section className={stylex(styles.loadingPanel)}>
        <Status>Loading…</Status>
      </section>
    );
  }
  if (!isWorkspaceMember) {
    return <NotAuthorized />;
  }

  return (
    <ProjectsPanel
      workspaceId={selectedWorkspaceId}
      selectedProjectId={selectedProjectId}
      onSelectProject={handleSelectProject}
      contextLookup={contextLookup}
    />
  );
}

export function TasksRoute(): JSX.Element {
  const { selectedWorkspaceId, actor, actorLoading } = useAppState();
  const isWorkspaceMember = Boolean(
    actor?.isSystemAdmin ||
    (selectedWorkspaceId && actor?.workspaceIds.includes(selectedWorkspaceId))
  );
  if (actorLoading) {
    return (
      <section className={stylex(styles.loadingPanel)}>
        <Status>Loading…</Status>
      </section>
    );
  }
  if (!isWorkspaceMember) {
    return <NotAuthorized />;
  }
  return <TasksBoard workspaceId={selectedWorkspaceId} />;
}

export function IntegrationsRoute(): JSX.Element {
  const { selectedWorkspaceId, workspaces, actor, actorLoading, websiteIntegrationId } =
    useAppState();
  const requestId = new URLSearchParams(useLocation().search).get("authorize");
  const isWorkspaceAdmin = Boolean(
    actor?.isSystemAdmin ||
    (selectedWorkspaceId && actor?.workspaceAdminIds.includes(selectedWorkspaceId))
  );
  if (actorLoading) {
    return (
      <section className={stylex(styles.loadingPanel)}>
        <Status>Loading…</Status>
      </section>
    );
  }
  // Consent has its own admin-filtered workspace list. Do not bind a grant to the
  // dashboard's default selection or to the workspace query parameter.
  if (requestId) {
    return actor?.workspaceAdminIds.length ? (
      <ApplicationConsent key={requestId} requestId={requestId} />
    ) : (
      <NotAuthorized />
    );
  }
  if (!isWorkspaceAdmin) {
    return <NotAuthorized />;
  }
  return (
    <IntegrationsPanel
      canManageApplications={
        !!selectedWorkspaceId && !!actor?.workspaceAdminIds.includes(selectedWorkspaceId)
      }
      workspaceId={selectedWorkspaceId}
      workspaces={workspaces}
      websiteIntegrationId={websiteIntegrationId}
    />
  );
}

export function IngestRoute(): JSX.Element {
  const { selectedWorkspaceId, workspaces, actor, actorLoading } = useAppState();
  const isWorkspaceAdmin = Boolean(
    actor?.isSystemAdmin ||
    (selectedWorkspaceId && actor?.workspaceAdminIds.includes(selectedWorkspaceId))
  );
  if (actorLoading) {
    return (
      <section className={stylex(styles.loadingPanel)}>
        <Status>Loading…</Status>
      </section>
    );
  }
  if (!isWorkspaceAdmin) {
    return <NotAuthorized />;
  }
  return <IngestPanel workspaceId={selectedWorkspaceId} workspaces={workspaces} />;
}

export function WorkspacesRoute(): JSX.Element {
  const { selectedWorkspaceId, setSelectedWorkspaceId, actor, actorLoading } = useAppState();
  if (actorLoading) {
    return (
      <section className={stylex(styles.loadingPanel)}>
        <Status>Loading…</Status>
      </section>
    );
  }
  if (!actor?.isSystemAdmin) {
    return <NotAuthorized />;
  }
  return (
    <WorkspacesPanel
      selectedWorkspaceId={selectedWorkspaceId}
      onSelectWorkspace={setSelectedWorkspaceId}
    />
  );
}

export function UsersRoute(): JSX.Element {
  const { selectedWorkspaceId, actor, actorLoading } = useAppState();
  const isWorkspaceAdmin = Boolean(
    actor?.isSystemAdmin ||
    (selectedWorkspaceId && actor?.workspaceAdminIds.includes(selectedWorkspaceId))
  );
  if (actorLoading) {
    return (
      <section className={stylex(styles.loadingPanel)}>
        <Status>Loading…</Status>
      </section>
    );
  }
  if (!isWorkspaceAdmin) {
    return <NotAuthorized />;
  }
  return (
    <>
      <UsersPanel
        workspaceId={selectedWorkspaceId}
        canEditSystemAdmin={Boolean(actor?.isSystemAdmin)}
      />
      {selectedWorkspaceId && (
        <StaffSignInSettings key={selectedWorkspaceId} workspaceId={selectedWorkspaceId} />
      )}
    </>
  );
}

function NotAuthorized(): JSX.Element {
  return (
    <WorkspacePage label="Access" title="Not authorized">
      <p className={stylex(styles.metaText)}>Ask an admin for access to this section.</p>
    </WorkspacePage>
  );
}

export function ConfiguratorRoute(): JSX.Element {
  const { actor, actorLoading, chosenReportingWorkspace, workspaceLoading } = useAppState();
  if (actorLoading || workspaceLoading)
    return (
      <section className={stylex(styles.loadingPanel)}>
        <Status>Loading…</Status>
      </section>
    );
  if (!actor || !chosenReportingWorkspace) return <NotAuthorized />;
  const canViewCostReport =
    actor.isSystemAdmin || actor.workspaceAdminIds.includes(chosenReportingWorkspace);
  return <ConfiguratorPanel canViewCostReport={canViewCostReport} />;
}

export function AnalyticsRoute(): JSX.Element {
  const { actorLoading, websiteIntegrationId, workspaceLoading } = useAppState();
  const { integrationId } = useParams();
  if (actorLoading || workspaceLoading) return <AcquisitionDashboard loadingAccess />;
  if (!websiteIntegrationId || (integrationId && integrationId !== websiteIntegrationId))
    return <NotAuthorized />;
  if (!integrationId) return <Navigate to={websiteAnalyticsPath(websiteIntegrationId)} replace />;
  return <AcquisitionDashboard key={integrationId} integrationId={integrationId} />;
}
