"use client";

import { WorkspacePage } from "~/components/WorkspacePage";
import { InquirySettings } from "../customers/InquiryReplies";

import { useCallback, useEffect, useMemo, useState } from "react";
import stylex from "~/lib/stylex";
import {
  Badge,
  Button,
  Dialog,
  DataTable,
  Panel,
  Section,
  Select,
  Status,
  Switch,
  TextArea,
  TextInput,
  type TableColumn,
  type TableQuery,
} from "@from-trees/ui";
import { color } from "@from-trees/ui/tokens.stylex";
import { JsonView } from "../../components/JsonView";
import {
  createRule,
  createTemplate,
  deleteRule,
  deleteTemplate,
  getTemplate,
  listTemplates,
  updateRule,
  updateTemplate,
} from "./api";
import type { TemplateDetail, TemplateListItem, TemplateRule } from "./api";

const EMPTY_RULE_JSON = '{\n  "attach_to": "project"\n}';

const TEMPLATE_KINDS = ["task", "checklist", "milestone"] as const;

const templateColumns: TableColumn<TemplateListItem>[] = [
  {
    id: "title",
    label: "Template",
    kind: "text",
    value: (item) => item.title,
    metadata: (item) => item.key,
  },
  { id: "kind", label: "Kind", kind: "text", value: (item) => item.kind },
  {
    id: "scope",
    label: "Scope",
    kind: "text",
    value: (item) =>
      `${item.scope}${item.category_key ? ` · ${item.category_key}` : ""}${item.deliverable_key ? `/${item.deliverable_key}` : ""}`,
  },
  {
    id: "active",
    label: "Status",
    kind: "status",
    value: (item) => ({
      label: item.is_active ? "Active" : "Inactive",
      tone: item.is_active ? "success" : "neutral",
    }),
  },
];

const styles = stylex.create({
  panel: {
    display: "flex",
    flexDirection: "column",
    gap: "16px",
  },
  toolbar: {
    display: "flex",
    justifyContent: "space-between",
    gap: "12px",
    flexWrap: "wrap",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
  },
  layout: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) minmax(0, 2fr)",
      "@media (max-width: 960px)": "minmax(0, 1fr)",
    },
    gap: "16px",
  },
  detailHeader: {
    display: "flex",
    justifyContent: "space-between",
    gap: "8px",
    flexWrap: "wrap",
  },
  urlHint: {
    fontSize: "12px",
    color: color.muted,
  },
  formGrid: {
    display: "grid",
    gap: "12px",
  },
  advanced: {
    border: `1px dashed ${color.border}`,
    borderRadius: "8px",
    padding: "10px",
  },
  ruleCreate: {
    border: `1px solid ${color.border}`,
    borderRadius: "8px",
    padding: "10px",
    backgroundColor: color.subtle,
  },
  rulesList: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
  jsonBlock: {
    border: `1px solid ${color.border}`,
    borderRadius: "8px",
    padding: "10px",
    backgroundColor: color.subtle,
  },
});

type TemplatesState = {
  status?: number;
  url?: string;
  durationMs?: number;
  data?: TemplateListItem[];
  text?: string;
  error?: string;
};

type TemplateDetailState = {
  status?: number;
  url?: string;
  durationMs?: number;
  data?: TemplateDetail;
  text?: string;
  error?: string;
};

type RuleEditState = {
  priority: string;
  is_active: boolean;
  match_json: string;
};

type TemplateFormState = {
  title: string;
  kind: string;
  scope: string;
  category_key: string;
  deliverable_key: string;
  default_position: string;
  default_state_json: string;
  is_active: boolean;
};

type NewTemplateFormState = TemplateFormState & {
  key: string;
};

type TemplatesPanelProps = {
  workspaceId: string | null;
  selectedTemplateKeyOverride?: string;
  onSelectedTemplateKeyChange?: (key: string) => void;
};

export function TemplatesPanel({
  workspaceId,
  selectedTemplateKeyOverride,
  onSelectedTemplateKeyChange,
}: TemplatesPanelProps): JSX.Element {
  const [templatesState, setTemplatesState] = useState<TemplatesState>({});
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [templateDetailState, setTemplateDetailState] = useState<TemplateDetailState>({});
  const [templateDetailLoading, setTemplateDetailLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    templateKey: string;
    rule?: TemplateRule;
  } | null>(null);

  const [selectedTemplateKey, setSelectedTemplateKey] = useState<string>("");
  const [query, setQuery] = useState<TableQuery>({
    search: "",
    filters: {},
    sort: null,
    page: 1,
    pageSize: 10,
  });
  const searchTerm = query.search;

  const [templateForm, setTemplateForm] = useState<TemplateFormState>({
    title: "",
    kind: "task",
    scope: "project",
    category_key: "",
    deliverable_key: "",
    default_position: "",
    default_state_json: "",
    is_active: true,
  });

  const [ruleCreateForm, setRuleCreateForm] = useState<RuleEditState>({
    priority: "100",
    is_active: true,
    match_json: EMPTY_RULE_JSON,
  });
  const [ruleEdits, setRuleEdits] = useState<Record<string, RuleEditState>>({});

  const [showNewTemplateModal, setShowNewTemplateModal] = useState(false);
  const [newTemplateForm, setNewTemplateForm] = useState<NewTemplateFormState>({
    key: "",
    title: "",
    kind: "task",
    scope: "project",
    category_key: "",
    deliverable_key: "",
    default_position: "",
    default_state_json: "",
    is_active: true,
  });

  const [savingTemplate, setSavingTemplate] = useState(false);
  const [deletingTemplate, setDeletingTemplate] = useState(false);
  const [creatingTemplate, setCreatingTemplate] = useState(false);
  const [creatingRule, setCreatingRule] = useState(false);
  const [savingRuleId, setSavingRuleId] = useState<string | null>(null);
  const [deletingRuleId, setDeletingRuleId] = useState<string | null>(null);

  useEffect(() => {
    setTemplatesState({});
    setTemplateDetailState({});
    setSelectedTemplateKey("");
  }, [workspaceId]);

  const updateSelectedTemplateKey = useCallback(
    (nextKey: string, syncRoute = true) => {
      setSelectedTemplateKey(nextKey);
      if (syncRoute) {
        onSelectedTemplateKeyChange?.(nextKey);
      }
    },
    [onSelectedTemplateKeyChange]
  );

  useEffect(() => {
    if (selectedTemplateKeyOverride === undefined) return;
    if (selectedTemplateKeyOverride === selectedTemplateKey) return;
    updateSelectedTemplateKey(selectedTemplateKeyOverride || "", false);
  }, [selectedTemplateKey, selectedTemplateKeyOverride, updateSelectedTemplateKey]);

  const refreshTemplates = useCallback(async (): Promise<void> => {
    if (!workspaceId) {
      setTemplatesState({
        error: "Select a workspace to load templates.",
      });
      return;
    }
    setTemplatesLoading(true);
    setActionError(null);
    const result = await listTemplates(workspaceId);
    setTemplatesState({
      status: result.status,
      durationMs: result.durationMs,
      data: result.data ?? undefined,
      text: result.text,
      error: result.ok ? undefined : formatApiError(result, "Failed to load templates."),
    });

    if (result.ok && Array.isArray(result.data)) {
      const keys = result.data.map((item) => item.key);
      if (!selectedTemplateKey || !keys.includes(selectedTemplateKey)) {
        updateSelectedTemplateKey(keys[0] || "", !selectedTemplateKeyOverride);
      }
    }
    setTemplatesLoading(false);
  }, [selectedTemplateKey, selectedTemplateKeyOverride, updateSelectedTemplateKey, workspaceId]);

  const loadTemplateDetail = useCallback(
    async (key: string): Promise<void> => {
      if (!key) {
        setTemplateDetailState({});
        return;
      }
      if (!workspaceId) {
        setTemplateDetailState({ error: "Select a workspace to load templates." });
        return;
      }
      setTemplateDetailLoading(true);
      setActionError(null);
      const result = await getTemplate(key, workspaceId);
      setTemplateDetailState({
        status: result.status,
        durationMs: result.durationMs,
        data: result.data ?? undefined,
        text: result.text,
        error: result.ok ? undefined : formatApiError(result, "Failed to load template."),
      });
      setTemplateDetailLoading(false);
    },
    [workspaceId]
  );

  useEffect(() => {
    if (templatesState.data) {
      return;
    }
    void refreshTemplates();
  }, [refreshTemplates, templatesState.data]);

  useEffect(() => {
    if (!selectedTemplateKey) {
      return;
    }
    void loadTemplateDetail(selectedTemplateKey);
  }, [loadTemplateDetail, selectedTemplateKey]);

  useEffect(() => {
    if (!templateDetailState.data) {
      return;
    }
    const template = templateDetailState.data.template;
    setTemplateForm({
      title: template.title ?? "",
      kind: template.kind ?? "task",
      scope: template.scope ?? "project",
      category_key: template.category_key ?? "",
      deliverable_key: template.deliverable_key ?? "",
      default_position:
        template.default_position !== null && template.default_position !== undefined
          ? String(template.default_position)
          : "",
      default_state_json: template.default_state_json ?? "",
      is_active: Boolean(template.is_active),
    });

    const nextRuleEdits: Record<string, RuleEditState> = {};
    for (const rule of templateDetailState.data.rules ?? []) {
      nextRuleEdits[rule.id] = {
        priority: String(rule.priority ?? ""),
        is_active: Boolean(rule.is_active),
        match_json: rule.match_json ?? "",
      };
    }
    setRuleEdits(nextRuleEdits);
  }, [templateDetailState.data]);

  const templates = useMemo(() => templatesState.data ?? [], [templatesState.data]);

  const filteredTemplates = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return templates;
    return templates.filter((template) => {
      return (
        template.key.toLowerCase().includes(term) ||
        template.title.toLowerCase().includes(term) ||
        template.scope.toLowerCase().includes(term)
      );
    });
  }, [templates, searchTerm]);

  const templateDetail = templateDetailState.data;
  const rules = templateDetail?.rules ?? [];

  async function handleCreateTemplate(): Promise<void> {
    if (!workspaceId) {
      setActionError("Select a workspace to create templates.");
      return;
    }
    if (!newTemplateForm.key.trim() || !newTemplateForm.title.trim()) {
      setActionError("Template key and title are required.");
      return;
    }

    const defaultState = parseJsonOrError(newTemplateForm.default_state_json);
    if (defaultState.error) {
      setActionError("Default state JSON must be valid.");
      return;
    }

    setCreatingTemplate(true);
    setActionError(null);
    const result = await createTemplate(
      {
        key: newTemplateForm.key.trim(),
        title: newTemplateForm.title.trim(),
        kind: newTemplateForm.kind,
        scope: newTemplateForm.scope,
        category_key: newTemplateForm.category_key || undefined,
        deliverable_key: newTemplateForm.deliverable_key || undefined,
        default_state_json: defaultState.value,
        default_position: normalizePosition(newTemplateForm.default_position),
        is_active: newTemplateForm.is_active,
      },
      workspaceId
    );

    if (!result.ok) {
      setActionError(formatApiError(result, "Failed to create template."));
      setCreatingTemplate(false);
      return;
    }

    setShowNewTemplateModal(false);
    setNewTemplateForm({
      key: "",
      title: "",
      kind: "task",
      scope: "project",
      category_key: "",
      deliverable_key: "",
      default_position: "",
      default_state_json: "",
      is_active: true,
    });

    if (result.data?.template?.key) {
      updateSelectedTemplateKey(result.data.template.key);
      setTemplateDetailState({
        status: result.status,
        durationMs: result.durationMs,
        data: result.data,
        text: result.text,
      });
    }

    await refreshTemplates();
    setCreatingTemplate(false);
  }

  async function handleUpdateTemplate(): Promise<void> {
    if (!templateDetail?.template?.key) {
      return;
    }
    if (!workspaceId) {
      setActionError("Select a workspace to update templates.");
      return;
    }

    const defaultState = parseJsonOrError(templateForm.default_state_json);
    if (defaultState.error) {
      setActionError("Default state JSON must be valid.");
      return;
    }

    setSavingTemplate(true);
    setActionError(null);
    const result = await updateTemplate(
      templateDetail.template.key,
      {
        title: templateForm.title,
        kind: templateForm.kind,
        scope: templateForm.scope,
        category_key: templateForm.category_key || null,
        deliverable_key: templateForm.deliverable_key || null,
        default_state_json: defaultState.value,
        default_position: normalizePosition(templateForm.default_position),
        is_active: templateForm.is_active,
      },
      workspaceId
    );

    if (!result.ok) {
      setActionError(formatApiError(result, "Failed to update template."));
      setSavingTemplate(false);
      return;
    }

    setTemplateDetailState({
      status: result.status,
      durationMs: result.durationMs,
      data: result.data ?? undefined,
      text: result.text,
    });

    await refreshTemplates();
    setSavingTemplate(false);
  }

  async function handleDeleteTemplate(): Promise<void> {
    if (!templateDetail?.template?.key) {
      return;
    }
    if (!workspaceId) {
      setActionError("Select a workspace to delete templates.");
      return;
    }
    if (deleteTarget?.templateKey !== templateDetail.template.key) {
      return;
    }
    setDeletingTemplate(true);
    setActionError(null);
    const result = await deleteTemplate(templateDetail.template.key, workspaceId);
    if (!result.ok) {
      setActionError(formatApiError(result, "Failed to delete template."));
      setDeletingTemplate(false);
      return;
    }

    setDeleteTarget(null);
    setTemplateDetailState({});
    updateSelectedTemplateKey("");
    await refreshTemplates();
    setDeletingTemplate(false);
  }

  async function handleCreateRule(): Promise<void> {
    if (!templateDetail?.template?.key) {
      return;
    }
    if (!workspaceId) {
      setActionError("Select a workspace to manage rules.");
      return;
    }
    setCreatingRule(true);
    setActionError(null);

    const priority = Number(ruleCreateForm.priority);
    if (Number.isNaN(priority)) {
      setActionError("Rule priority must be a number.");
      setCreatingRule(false);
      return;
    }

    const result = await createRule(
      templateDetail.template.key,
      {
        priority,
        match_json: ruleCreateForm.match_json,
        is_active: ruleCreateForm.is_active,
      },
      workspaceId
    );

    if (!result.ok) {
      setActionError(formatApiError(result, "Failed to create rule."));
      setCreatingRule(false);
      return;
    }

    setRuleCreateForm({
      priority: "100",
      is_active: true,
      match_json: EMPTY_RULE_JSON,
    });

    await loadTemplateDetail(templateDetail.template.key);
    setCreatingRule(false);
  }

  async function handleSaveRule(rule: TemplateRule): Promise<void> {
    if (!templateDetail?.template?.key) {
      return;
    }
    if (!workspaceId) {
      setActionError("Select a workspace to manage rules.");
      return;
    }
    const edit = ruleEdits[rule.id];
    if (!edit) {
      return;
    }

    const priority = Number(edit.priority);
    if (Number.isNaN(priority)) {
      setActionError("Rule priority must be a number.");
      return;
    }

    setSavingRuleId(rule.id);
    setActionError(null);

    const result = await updateRule(
      templateDetail.template.key,
      rule.id,
      {
        priority,
        match_json: edit.match_json,
        is_active: edit.is_active,
      },
      workspaceId
    );

    if (!result.ok) {
      setActionError(formatApiError(result, "Failed to update rule."));
      setSavingRuleId(null);
      return;
    }

    await loadTemplateDetail(templateDetail.template.key);
    setSavingRuleId(null);
  }

  async function handleDeleteRule(rule: TemplateRule): Promise<void> {
    if (!templateDetail?.template?.key) {
      return;
    }
    if (!workspaceId) {
      setActionError("Select a workspace to manage rules.");
      return;
    }
    if (
      deleteTarget?.templateKey !== templateDetail.template.key ||
      deleteTarget.rule?.id !== rule.id
    ) {
      return;
    }
    setDeletingRuleId(rule.id);
    setActionError(null);

    const result = await deleteRule(templateDetail.template.key, rule.id, workspaceId);
    if (!result.ok) {
      setActionError(formatApiError(result, "Failed to delete rule."));
      setDeletingRuleId(null);
      return;
    }

    setDeleteTarget(null);
    await loadTemplateDetail(templateDetail.template.key);
    setDeletingRuleId(null);
  }

  function updateRuleEdit(ruleId: string, patch: Partial<RuleEditState>) {
    setRuleEdits((prev) => ({
      ...prev,
      [ruleId]: { ...prev[ruleId], ...patch },
    }));
  }

  return (
    <WorkspacePage bodyClassName={stylex(styles.panel)} label="Templates" title="Templates">
      {workspaceId && <InquirySettings key={workspaceId} workspace={workspaceId} />}
      <div className={stylex(styles.toolbar)}>
        <div className={stylex(styles.actions)}>
          <Button type="button" onPress={refreshTemplates} isDisabled={templatesLoading}>
            {templatesLoading ? "Refreshing..." : "Refresh"}
          </Button>
          <Button type="button" onPress={() => setShowNewTemplateModal(true)}>
            New Template
          </Button>
        </div>
      </div>

      {actionError && <Status tone="danger">{actionError}</Status>}

      <div className={stylex(styles.layout)}>
        <Panel title="Template directory">
          <DataTable
            label="templates"
            columns={templateColumns}
            query={query}
            onQueryChange={setQuery}
            page={{
              query,
              items: filteredTemplates.slice(
                (query.page - 1) * query.pageSize,
                query.page * query.pageSize
              ),
              total: filteredTemplates.length,
            }}
            getRowId={(item) => item.key}
            getRowLabel={(item) => item.title}
            onOpenRow={(item) => updateSelectedTemplateKey(item.key)}
            loading={templatesLoading}
            error={templatesState.error}
            onRetry={refreshTemplates}
          />
        </Panel>

        <Panel title="Template editor">
          <div className={stylex(styles.detailHeader)}>
            {templateDetailState.status !== undefined && (
              <span className={stylex(styles.urlHint)}>
                Status {templateDetailState.status} · {templateDetailState.durationMs}ms
              </span>
            )}
          </div>

          {templateDetailLoading && <Status>Loading template details...</Status>}

          {templateDetailState.error && <Status tone="danger">{templateDetailState.error}</Status>}

          {!templateDetail && !templateDetailLoading && <Status>Select a template to edit.</Status>}

          {templateDetail && (
            <>
              <Section title="Template">
                <div className={stylex(styles.formGrid)}>
                  <TextInput label="Key" type="text" value={templateDetail.template.key} disabled />

                  <TextInput
                    label="Title"
                    type="text"
                    value={templateForm.title}
                    onChange={(event) =>
                      setTemplateForm((prev) => ({
                        ...prev,
                        title: event.target.value,
                      }))
                    }
                  />

                  <Select
                    label="Kind"
                    value={templateForm.kind}
                    onChange={(event) =>
                      setTemplateForm((prev) => ({
                        ...prev,
                        kind: event.target.value,
                      }))
                    }
                  >
                    {TEMPLATE_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {kind}
                      </option>
                    ))}
                  </Select>

                  <Select
                    label="Scope"
                    value={templateForm.scope}
                    onChange={(event) =>
                      setTemplateForm((prev) => ({
                        ...prev,
                        scope: event.target.value,
                      }))
                    }
                  >
                    <option value="project">project</option>
                    <option value="shared">shared</option>
                    <option value="deliverable">deliverable</option>
                  </Select>

                  <TextInput
                    label="Category Key"
                    type="text"
                    value={templateForm.category_key}
                    onChange={(event) =>
                      setTemplateForm((prev) => ({
                        ...prev,
                        category_key: event.target.value,
                      }))
                    }
                  />

                  <TextInput
                    label="Deliverable Key"
                    type="text"
                    value={templateForm.deliverable_key}
                    onChange={(event) =>
                      setTemplateForm((prev) => ({
                        ...prev,
                        deliverable_key: event.target.value,
                      }))
                    }
                  />

                  <TextInput
                    label="Default Position"
                    type="number"
                    value={templateForm.default_position}
                    onChange={(event) =>
                      setTemplateForm((prev) => ({
                        ...prev,
                        default_position: event.target.value,
                      }))
                    }
                  />

                  <Switch
                    label="Active"
                    selected={templateForm.is_active}
                    onChange={(selected) =>
                      setTemplateForm((prev) => ({
                        ...prev,
                        is_active: selected,
                      }))
                    }
                  />
                </div>

                <details className={stylex(styles.advanced)}>
                  <summary>Advanced: Default State JSON</summary>
                  <TextArea
                    label="Default state JSON"
                    rows={6}
                    value={templateForm.default_state_json}
                    onChange={(event) =>
                      setTemplateForm((prev) => ({
                        ...prev,
                        default_state_json: event.target.value,
                      }))
                    }
                  />
                </details>

                <div className={stylex(styles.actions)}>
                  <Button type="button" onPress={handleUpdateTemplate} isDisabled={savingTemplate}>
                    {savingTemplate ? "Saving..." : "Save Template"}
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    onPress={() => {
                      setActionError(null);
                      setDeleteTarget({ templateKey: templateDetail.template.key });
                    }}
                    isDisabled={deletingTemplate}
                  >
                    {deletingTemplate ? "Deleting..." : "Delete Template"}
                  </Button>
                </div>
              </Section>

              <Section title="Rules">
                <div className={stylex(styles.ruleCreate)}>
                  <TextInput
                    label="Priority"
                    type="number"
                    value={ruleCreateForm.priority}
                    onChange={(event) =>
                      setRuleCreateForm((prev) => ({
                        ...prev,
                        priority: event.target.value,
                      }))
                    }
                  />

                  <Switch
                    label="Active"
                    selected={ruleCreateForm.is_active}
                    onChange={(selected) =>
                      setRuleCreateForm((prev) => ({
                        ...prev,
                        is_active: selected,
                      }))
                    }
                  />
                  <TextArea
                    label="Match JSON"
                    rows={4}
                    value={ruleCreateForm.match_json}
                    onChange={(event) =>
                      setRuleCreateForm((prev) => ({
                        ...prev,
                        match_json: event.target.value,
                      }))
                    }
                  />

                  <Button type="button" onPress={handleCreateRule} isDisabled={creatingRule}>
                    {creatingRule ? "Creating..." : "Create Rule"}
                  </Button>
                </div>

                {rules.length === 0 && <Status>No rules yet.</Status>}

                <div className={stylex(styles.rulesList)}>
                  {rules.map((rule) => {
                    const edit = ruleEdits[rule.id];
                    const attachTo = getAttachTo(rule.match_json);
                    return (
                      <Panel
                        key={rule.id}
                        title={`Rule ${rule.id}`}
                        actions={attachTo ? <Badge>{attachTo}</Badge> : undefined}
                      >
                        <div className={stylex(styles.formGrid)}>
                          <TextInput
                            label="Priority"
                            type="number"
                            value={edit?.priority ?? ""}
                            onChange={(event) =>
                              updateRuleEdit(rule.id, {
                                priority: event.target.value,
                              })
                            }
                          />

                          <Switch
                            label="Active"
                            selected={edit?.is_active ?? false}
                            onChange={(selected) =>
                              updateRuleEdit(rule.id, {
                                is_active: selected,
                              })
                            }
                          />
                          <TextArea
                            label="Match JSON"
                            rows={4}
                            value={edit?.match_json ?? ""}
                            onChange={(event) =>
                              updateRuleEdit(rule.id, {
                                match_json: event.target.value,
                              })
                            }
                          />
                        </div>
                        <div className={stylex(styles.actions)}>
                          <Button
                            type="button"
                            onPress={() => handleSaveRule(rule)}
                            isDisabled={savingRuleId === rule.id}
                          >
                            {savingRuleId === rule.id ? "Saving..." : "Save"}
                          </Button>
                          <Button
                            type="button"
                            variant="danger"
                            onPress={() => {
                              setActionError(null);
                              setDeleteTarget({ templateKey: templateDetail.template.key, rule });
                            }}
                            isDisabled={deletingRuleId === rule.id}
                          >
                            {deletingRuleId === rule.id ? "Deleting..." : "Delete"}
                          </Button>
                        </div>
                      </Panel>
                    );
                  })}
                </div>
              </Section>

              <Section title="Raw JSON">
                <div className={stylex(styles.jsonBlock)}>
                  <JsonView data={templateDetail} />
                </div>
              </Section>
            </>
          )}
        </Panel>
      </div>

      <Dialog
        title={deleteTarget?.rule ? "Delete rule" : "Delete template"}
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        dismissible={!deletingTemplate && deletingRuleId === null}
        footer={
          <>
            <Button
              isDisabled={deletingTemplate || deletingRuleId !== null}
              onPress={() => setDeleteTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              busy={deletingTemplate || deletingRuleId !== null}
              onPress={() => {
                if (deleteTarget?.rule) void handleDeleteRule(deleteTarget.rule);
                else void handleDeleteTemplate();
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        <p>
          Delete{" "}
          {deleteTarget?.rule
            ? `rule ${deleteTarget.rule.id}`
            : `template ${deleteTarget?.templateKey ?? ""}`}
          ? This action cannot be undone.
        </p>
        {actionError && <Status tone="danger">{actionError}</Status>}
      </Dialog>

      <Dialog
        title="New template"
        open={showNewTemplateModal}
        onOpenChange={setShowNewTemplateModal}
        dismissible={!creatingTemplate}
      >
        {actionError && <Status tone="danger">{actionError}</Status>}
        <div className={stylex(styles.formGrid)}>
          <TextInput
            label="Key"
            type="text"
            value={newTemplateForm.key}
            onChange={(event) =>
              setNewTemplateForm((prev) => ({
                ...prev,
                key: event.target.value,
              }))
            }
          />

          <TextInput
            label="Title"
            type="text"
            value={newTemplateForm.title}
            onChange={(event) =>
              setNewTemplateForm((prev) => ({
                ...prev,
                title: event.target.value,
              }))
            }
          />

          <Select
            label="Kind"
            value={newTemplateForm.kind}
            onChange={(event) =>
              setNewTemplateForm((prev) => ({
                ...prev,
                kind: event.target.value,
              }))
            }
          >
            {TEMPLATE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {kind}
              </option>
            ))}
          </Select>

          <Select
            label="Scope"
            value={newTemplateForm.scope}
            onChange={(event) =>
              setNewTemplateForm((prev) => ({
                ...prev,
                scope: event.target.value,
              }))
            }
          >
            <option value="project">project</option>
            <option value="shared">shared</option>
            <option value="deliverable">deliverable</option>
          </Select>

          {newTemplateForm.scope === "deliverable" && (
            <>
              <TextInput
                label="Category Key"
                type="text"
                value={newTemplateForm.category_key}
                onChange={(event) =>
                  setNewTemplateForm((prev) => ({
                    ...prev,
                    category_key: event.target.value,
                  }))
                }
              />

              <TextInput
                label="Deliverable Key"
                type="text"
                value={newTemplateForm.deliverable_key}
                onChange={(event) =>
                  setNewTemplateForm((prev) => ({
                    ...prev,
                    deliverable_key: event.target.value,
                  }))
                }
              />
            </>
          )}
          <TextInput
            label="Default Position"
            type="number"
            value={newTemplateForm.default_position}
            onChange={(event) =>
              setNewTemplateForm((prev) => ({
                ...prev,
                default_position: event.target.value,
              }))
            }
          />

          <Switch
            label="Active"
            selected={newTemplateForm.is_active}
            onChange={(selected) =>
              setNewTemplateForm((prev) => ({
                ...prev,
                is_active: selected,
              }))
            }
          />
        </div>
        <details className={stylex(styles.advanced)}>
          <summary>Advanced: Default State JSON</summary>
          <TextArea
            label="Default state JSON"
            rows={6}
            value={newTemplateForm.default_state_json}
            onChange={(event) =>
              setNewTemplateForm((prev) => ({
                ...prev,
                default_state_json: event.target.value,
              }))
            }
          />
        </details>
        <div className={stylex(styles.actions)}>
          <Button type="button" onPress={handleCreateTemplate} isDisabled={creatingTemplate}>
            {creatingTemplate ? "Creating..." : "Create"}
          </Button>
          <Button
            type="button"
            variant="secondary"
            isDisabled={creatingTemplate}
            onPress={() => setShowNewTemplateModal(false)}
          >
            Cancel
          </Button>
        </div>
      </Dialog>
    </WorkspacePage>
  );
}

function formatApiError(result: { data: unknown; text: string }, fallback: string) {
  if (result.data && typeof result.data === "object") {
    const data = result.data as { error?: string; details?: unknown };
    if (data.error) {
      return data.details ? `${data.error}: ${JSON.stringify(data.details)}` : data.error;
    }
  }
  if (result.text) {
    return result.text;
  }
  return fallback;
}

function getAttachTo(matchJson: string) {
  try {
    const parsed = JSON.parse(matchJson) as { attach_to?: string };
    return parsed.attach_to || "";
  } catch {
    return "";
  }
}

function parseJsonOrError(value: string) {
  if (!value.trim()) {
    return { value: null, error: false };
  }
  try {
    return { value: JSON.parse(value), error: false };
  } catch {
    return { value: null, error: true };
  }
}

function normalizePosition(value: string) {
  if (!value.trim()) {
    return null;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}
