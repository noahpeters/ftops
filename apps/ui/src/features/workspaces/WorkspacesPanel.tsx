"use client";

import { WorkspacePage } from "~/components/WorkspacePage";
import { useEffect, useState } from "react";
import {
  Button,
  DataTable,
  Dialog,
  Panel,
  Status,
  TextInput,
  gap,
  layout,
  type TableColumn,
  type TableQuery,
} from "@from-trees/ui";
import stylex from "~/lib/stylex";
import {
  createWorkspace,
  deleteWorkspace,
  listWorkspaces,
  updateWorkspace,
  type WorkspaceRow,
} from "./api";

const SLUG_REGEX = /^[a-z0-9-]{3,40}$/;

const columns: TableColumn<WorkspaceRow>[] = [
  { id: "slug", label: "Slug", kind: "text", value: (row) => row.slug ?? null },
  { id: "name", label: "Name", kind: "text", fillWidth: true, value: (row) => row.name },
  { id: "created", label: "Created", kind: "date", value: (row) => row.created_at ?? null },
  { id: "updated", label: "Updated", kind: "date", value: (row) => row.updated_at ?? null },
];

const initialQuery: TableQuery = { search: "", filters: {}, sort: null, page: 1, pageSize: 10 };

export function WorkspacesPanel({
  selectedWorkspaceId,
  onSelectWorkspace,
}: {
  selectedWorkspaceId: string | null;
  onSelectWorkspace: (id: string | null) => void;
}): JSX.Element {
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [createSlug, setCreateSlug] = useState("");
  const [createName, setCreateName] = useState("");
  const [editTarget, setEditTarget] = useState<WorkspaceRow | null>(null);
  const [editSlug, setEditSlug] = useState("");
  const [editName, setEditName] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceRow | null>(null);
  const [mutation, setMutation] = useState<"create" | "edit" | "delete" | null>(null);
  const [query, setQuery] = useState<TableQuery>(initialQuery);
  const filtered = workspaces.filter((workspace) =>
    `${workspace.slug ?? ""} ${workspace.name}`
      .toLowerCase()
      .includes(query.search.trim().toLowerCase())
  );
  const start = (query.page - 1) * query.pageSize;

  useEffect(() => {
    void refresh();
  }, []);

  async function refresh() {
    setLoading(true);
    setLoadError(null);
    try {
      const result = await listWorkspaces();
      if (result.ok) {
        setWorkspaces(result.data ?? []);
        setQuery((current) => ({ ...current, page: 1 }));
      } else {
        setLoadError(result.text || "Failed to load workspaces.");
      }
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : "Failed to load workspaces.");
    } finally {
      setLoading(false);
    }
  }

  async function handleCreate() {
    if (mutation) return;
    setError(null);
    if (!SLUG_REGEX.test(createSlug)) {
      setError("Slug must be 3-40 chars: lowercase letters, digits, hyphens.");
      return;
    }
    if (!createName.trim()) {
      setError("Name is required.");
      return;
    }
    setMutation("create");
    try {
      const result = await createWorkspace({ slug: createSlug, name: createName });
      if (!result.ok) {
        setError(result.text || "Failed to create workspace.");
        return;
      }
      setCreateSlug("");
      setCreateName("");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to create workspace.");
    } finally {
      setMutation(null);
    }
  }

  async function handleUpdate() {
    if (!editTarget || mutation) return;
    setError(null);
    if (editSlug && !SLUG_REGEX.test(editSlug)) {
      setError("Slug must be 3-40 chars: lowercase letters, digits, hyphens.");
      return;
    }
    setMutation("edit");
    try {
      const result = await updateWorkspace(editTarget.id, {
        slug: editSlug || editTarget.slug || undefined,
        name: editName || editTarget.name,
      });
      if (!result.ok) {
        setError(result.text || "Failed to update workspace.");
        return;
      }
      setEditTarget(null);
      setEditSlug("");
      setEditName("");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to update workspace.");
    } finally {
      setMutation(null);
    }
  }

  async function handleDelete(workspace: WorkspaceRow) {
    if (mutation) return;
    setDeleteError(null);
    setMutation("delete");
    try {
      const result = await deleteWorkspace(workspace.id);
      if (!result.ok) {
        let message = result.text || "Delete failed.";
        if (result.data && typeof result.data === "object") {
          const payload = result.data as {
            error?: string;
            counts?: Record<string, number>;
          };
          if (payload.error === "workspace_not_empty" && payload.counts) {
            const detail = Object.entries(payload.counts)
              .map(([key, value]) => `${key}: ${value}`)
              .join(", ");
            message = `Workspace not empty. ${detail}`;
          }
          if (payload.error === "cannot_delete_default_workspace") {
            message = "Default workspace cannot be deleted.";
          }
        }
        setDeleteError(message);
        return;
      }
      setDeleteTarget(null);
      if (selectedWorkspaceId === workspace.id) {
        onSelectWorkspace(null);
      }
      await refresh();
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : "Delete failed.");
    } finally {
      setMutation(null);
    }
  }

  return (
    <WorkspacePage
      bodyClassName={stylex(layout.stack, gap.lg)}
      label="Workspaces"
      title="Workspaces"
    >
      {error && !editTarget && <Status tone="danger">{error}</Status>}

      <Panel title="Create workspace">
        <TextInput
          label="Slug"
          disabled={mutation === "create"}
          help="3–40 lowercase letters, digits or hyphens."
          value={createSlug}
          onChange={(event) => setCreateSlug(event.target.value)}
          placeholder="acme-production"
        />
        <TextInput
          label="Name"
          disabled={mutation === "create"}
          value={createName}
          onChange={(event) => setCreateName(event.target.value)}
          placeholder="Acme Production"
        />
        <div className={stylex(layout.row, layout.wrap, gap.sm)}>
          <Button
            variant="primary"
            onPress={handleCreate}
            busy={mutation === "create"}
            isDisabled={mutation !== null}
          >
            Create
          </Button>
        </div>
      </Panel>

      <Panel
        title="Existing workspaces"
        actions={
          <Button onPress={refresh} isDisabled={loading}>
            Refresh
          </Button>
        }
      >
        <DataTable
          label="workspaces"
          columns={columns}
          query={query}
          onQueryChange={setQuery}
          page={{
            query,
            items: filtered.slice(start, start + query.pageSize),
            total: filtered.length,
          }}
          loading={loading}
          error={loadError ?? undefined}
          onRetry={refresh}
          getRowId={(workspace) => workspace.id}
          getRowLabel={(workspace) => workspace.name}
          rowActions={(workspace) => [
            {
              id: "edit",
              label: "Edit workspace",
              icon: "edit",
              disabled: mutation !== null,
              onAction: () => {
                setError(null);
                setEditTarget(workspace);
                setEditSlug(workspace.slug ?? "");
                setEditName(workspace.name);
              },
            },
            {
              id: "delete",
              label: "Delete workspace",
              icon: "delete",
              destructive: true,
              disabled: mutation !== null,
              onAction: () => {
                setDeleteError(null);
                setDeleteTarget(workspace);
              },
            },
          ]}
        />
      </Panel>

      <Dialog
        title="Edit workspace"
        open={editTarget !== null}
        onOpenChange={(open) => {
          if (!open) setEditTarget(null);
        }}
        dismissible={mutation !== "edit"}
        footer={
          <>
            <Button onPress={() => setEditTarget(null)} isDisabled={mutation === "edit"}>
              Cancel
            </Button>
            <Button variant="primary" onPress={handleUpdate} busy={mutation === "edit"}>
              Save
            </Button>
          </>
        }
      >
        <div className={stylex(layout.stack, gap.md)}>
          {error && <Status tone="danger">{error}</Status>}
          <TextInput
            label="Slug"
            disabled={mutation === "edit"}
            value={editSlug}
            onChange={(event) => setEditSlug(event.target.value)}
          />
          <TextInput
            label="Name"
            disabled={mutation === "edit"}
            value={editName}
            onChange={(event) => setEditName(event.target.value)}
          />
        </div>
      </Dialog>

      <Dialog
        title="Delete workspace"
        description={`Delete workspace ${deleteTarget?.slug ?? deleteTarget?.name ?? ""}?`}
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        dismissible={mutation !== "delete"}
        footer={
          <>
            <Button onPress={() => setDeleteTarget(null)} isDisabled={mutation === "delete"}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onPress={() => {
                if (deleteTarget) void handleDelete(deleteTarget);
              }}
              busy={mutation === "delete"}
            >
              Delete
            </Button>
          </>
        }
      >
        {deleteError ? (
          <Status tone="danger">{deleteError}</Status>
        ) : (
          <p>This action cannot be undone.</p>
        )}
      </Dialog>
    </WorkspacePage>
  );
}
