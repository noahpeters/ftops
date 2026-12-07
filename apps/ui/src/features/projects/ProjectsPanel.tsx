"use client";

import { WorkspacePage } from "~/components/WorkspacePage";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  DataTable,
  Panel,
  Section,
  Select,
  Status,
  TextArea,
  gap,
  layout,
  type TableColumn,
  type TableQuery,
} from "@from-trees/ui";
import stylex from "~/lib/stylex";
import { color } from "@from-trees/ui/tokens.stylex";
import {
  addTaskNote,
  getProject,
  getProjectTasks,
  listProjects,
  listTaskNotes,
  patchTaskStatus,
  type ProjectRow,
  type TaskNote,
  type TaskRow,
} from "./api";

const projectColumns: TableColumn<ProjectRow>[] = [
  { id: "title", label: "Project", kind: "text", value: (item) => item.title },
  { id: "status", label: "Status", kind: "status", value: (item) => ({ label: item.status }) },
  {
    id: "updated",
    label: "Updated",
    kind: "date",
    value: (item) => item.updated_at ?? item.created_at ?? null,
  },
];

const STATUS_OPTIONS = ["scheduled", "in progress", "blocked", "done", "canceled"];

type ContextLookup = Record<string, { title?: string | null }>;

const styles = stylex.create({
  layout: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) minmax(0, 2fr)",
      "@media (max-width: 960px)": "minmax(0, 1fr)",
    },
    gap: "16px",
  },

  muted: {
    color: color.muted,
  },

  projectHeader: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
  },

  tasksSection: {
    display: "flex",
    flexDirection: "column",
    gap: "16px",
  },

  taskMeta: {
    fontSize: "12px",
    color: color.muted,
  },
  taskActions: {
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    alignItems: "center",
  },
  taskNotes: {
    borderTop: `1px solid ${color.border}`,
    paddingTop: "10px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  },
  noteRow: {
    border: `1px solid ${color.border}`,
    borderRadius: "8px",
    padding: "8px",
    backgroundColor: color.subtle,
  },
  noteMeta: {
    display: "flex",
    gap: "8px",
    fontSize: "12px",
    color: color.muted,
  },
});

export function ProjectsPanel({
  workspaceId,
  selectedProjectId,
  onSelectProject,
  contextLookup,
}: {
  workspaceId: string | null;
  selectedProjectId: string | null;
  onSelectProject: (id: string | null) => void;
  contextLookup?: ContextLookup;
}): JSX.Element {
  const [query, setQuery] = useState<TableQuery>({
    search: "",
    filters: {},
    sort: null,
    page: 1,
    pageSize: 10,
  });
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsError, setProjectsError] = useState<string | null>(null);

  const [project, setProject] = useState<ProjectRow | null>(null);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [tasksError, setTasksError] = useState<string | null>(null);

  const [expandedTasks, setExpandedTasks] = useState<Record<string, boolean>>({});
  const [notesByTask, setNotesByTask] = useState<Record<string, TaskNote[]>>({});
  const [notesLoading, setNotesLoading] = useState<Record<string, boolean>>({});
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [statusSaving, setStatusSaving] = useState<Record<string, boolean>>({});
  const [noteError, setNoteError] = useState<string | null>(null);

  const refreshProjects = useCallback(async () => {
    if (!workspaceId) {
      setProjects([]);
      setProjectsError("Select a workspace to view projects.");
      return;
    }
    setProjectsLoading(true);
    setProjectsError(null);
    const result = await listProjects(workspaceId);
    if (!result.ok) {
      setProjectsError(result.text || "Failed to load projects.");
    } else {
      setProjects(result.data ?? []);
    }
    setProjectsLoading(false);
  }, [workspaceId]);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  useEffect(() => {
    if (!selectedProjectId) {
      setProject(null);
      setTasks([]);
      return;
    }
    void loadProject(selectedProjectId);
    void loadTasks(selectedProjectId);
  }, [selectedProjectId]);

  async function loadProject(projectId: string) {
    const result = await getProject(projectId);
    if (result.ok) {
      setProject(result.data ?? null);
    }
  }

  async function loadTasks(projectId: string) {
    setTasksLoading(true);
    setTasksError(null);
    const result = await getProjectTasks(projectId);
    if (!result.ok) {
      setTasksError(result.text || "Failed to load tasks.");
      setTasks([]);
    } else {
      setTasks(result.data ?? []);
    }
    setTasksLoading(false);
  }

  async function handleStatusChange(taskId: string, nextStatus: string) {
    if (!selectedProjectId) return;
    setStatusSaving((prev) => ({ ...prev, [taskId]: true }));
    const result = await patchTaskStatus(taskId, nextStatus);
    if (result.ok) {
      await loadTasks(selectedProjectId);
    }
    setStatusSaving((prev) => ({ ...prev, [taskId]: false }));
  }

  async function toggleNotes(taskId: string) {
    setExpandedTasks((prev) => ({ ...prev, [taskId]: !prev[taskId] }));
    if (!notesByTask[taskId]) {
      setNotesLoading((prev) => ({ ...prev, [taskId]: true }));
      const result = await listTaskNotes(taskId);
      if (result.ok) {
        setNotesByTask((prev) => ({ ...prev, [taskId]: result.data ?? [] }));
      }
      setNotesLoading((prev) => ({ ...prev, [taskId]: false }));
    }
  }

  async function submitNote(taskId: string) {
    const body = noteDrafts[taskId]?.trim();
    if (!body) {
      setNoteError("Note body cannot be empty.");
      return;
    }
    setNoteError(null);
    const result = await addTaskNote(taskId, body);
    if (result.ok) {
      setNoteDrafts((prev) => ({ ...prev, [taskId]: "" }));
      const refreshed = await listTaskNotes(taskId);
      if (refreshed.ok) {
        setNotesByTask((prev) => ({ ...prev, [taskId]: refreshed.data ?? [] }));
      }
    } else {
      setNoteError(result.text || "Failed to add note.");
    }
  }

  const groupedTasks = useMemo(() => {
    const groups: Record<string, TaskRow[]> = {
      project: [],
      shared: [],
      deliverable: [],
    };
    tasks.forEach((task) => {
      groups[task.scope]?.push(task);
    });
    return groups;
  }, [tasks]);

  const deliverableGroups = useMemo(() => {
    const map = new Map<string, TaskRow[]>();
    groupedTasks.deliverable.forEach((task) => {
      const key = task.line_item_uri ?? "unknown";
      const list = map.get(key) ?? [];
      list.push(task);
      map.set(key, list);
    });
    return map;
  }, [groupedTasks.deliverable]);

  const sharedGroups = useMemo(() => {
    const map = new Map<string, TaskRow[]>();
    groupedTasks.shared.forEach((task) => {
      const key = task.group_key ?? "ungrouped";
      const list = map.get(key) ?? [];
      list.push(task);
      map.set(key, list);
    });
    return map;
  }, [groupedTasks.shared]);

  const filteredProjects = projects.filter((item) =>
    `${item.title} ${item.status}`.toLowerCase().includes(query.search.trim().toLowerCase())
  );

  return (
    <WorkspacePage bodyClassName={stylex(layout.stack, gap.lg)} label="Projects" title="Projects">
      <div className={stylex(styles.layout)}>
        <Panel
          title="Project directory"
          actions={
            <Button onPress={refreshProjects} isDisabled={projectsLoading}>
              {projectsLoading ? "Loading…" : "Refresh"}
            </Button>
          }
        >
          <DataTable
            label="projects"
            columns={projectColumns}
            query={query}
            onQueryChange={setQuery}
            page={{
              query,
              items: filteredProjects.slice(
                (query.page - 1) * query.pageSize,
                query.page * query.pageSize
              ),
              total: filteredProjects.length,
            }}
            loading={projectsLoading}
            error={projectsError ?? undefined}
            onRetry={refreshProjects}
            getRowId={(item) => item.id}
            getRowLabel={(item) => item.title}
            onOpenRow={(item) => onSelectProject(item.id)}
          />
        </Panel>

        <Panel title={project?.title ?? "Project details"}>
          {!selectedProjectId && <p className={stylex(styles.muted)}>Select a project.</p>}
          {selectedProjectId && (
            <>
              <div className={stylex(styles.projectHeader)}>
                <div>
                  <p className={stylex(styles.muted)}>
                    Record: {project?.commercial_record_uri ?? "n/a"}
                  </p>
                </div>
                <Button type="button" onPress={() => onSelectProject(null)}>
                  Back to list
                </Button>
              </div>

              {tasksError && <Status tone="danger">{tasksError}</Status>}
              {tasksLoading && <Status>Loading tasks…</Status>}

              {!tasksLoading && (
                <div className={stylex(styles.tasksSection)}>
                  <TaskGroup
                    title="Project"
                    tasks={groupedTasks.project}
                    onStatusChange={handleStatusChange}
                    statusSaving={statusSaving}
                    onToggleNotes={toggleNotes}
                    expandedTasks={expandedTasks}
                    notesByTask={notesByTask}
                    notesLoading={notesLoading}
                    noteDrafts={noteDrafts}
                    setNoteDrafts={setNoteDrafts}
                    submitNote={submitNote}
                    noteError={noteError}
                  />

                  <TaskGroupCollection
                    title="Shared"
                    groups={sharedGroups}
                    contextLookup={contextLookup}
                    onStatusChange={handleStatusChange}
                    statusSaving={statusSaving}
                    onToggleNotes={toggleNotes}
                    expandedTasks={expandedTasks}
                    notesByTask={notesByTask}
                    notesLoading={notesLoading}
                    noteDrafts={noteDrafts}
                    setNoteDrafts={setNoteDrafts}
                    submitNote={submitNote}
                    noteError={noteError}
                  />

                  <TaskGroupCollection
                    title="Deliverable"
                    groups={deliverableGroups}
                    contextLookup={contextLookup}
                    onStatusChange={handleStatusChange}
                    statusSaving={statusSaving}
                    onToggleNotes={toggleNotes}
                    expandedTasks={expandedTasks}
                    notesByTask={notesByTask}
                    notesLoading={notesLoading}
                    noteDrafts={noteDrafts}
                    setNoteDrafts={setNoteDrafts}
                    submitNote={submitNote}
                    noteError={noteError}
                  />
                </div>
              )}
            </>
          )}
        </Panel>
      </div>
    </WorkspacePage>
  );
}

function TaskGroup({
  title,
  tasks,
  onStatusChange,
  statusSaving,
  onToggleNotes,
  expandedTasks,
  notesByTask,
  notesLoading,
  noteDrafts,
  setNoteDrafts,
  submitNote,
  noteError,
}: {
  title: string;
  tasks: TaskRow[];
  onStatusChange: (taskId: string, status: string) => void;
  statusSaving: Record<string, boolean>;
  onToggleNotes: (taskId: string) => void;
  expandedTasks: Record<string, boolean>;
  notesByTask: Record<string, TaskNote[]>;
  notesLoading: Record<string, boolean>;
  noteDrafts: Record<string, string>;
  setNoteDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  submitNote: (taskId: string) => void;
  noteError: string | null;
}) {
  if (!tasks.length) {
    return (
      <Section title={title}>
        <Status>No tasks.</Status>
      </Section>
    );
  }
  return (
    <Section title={title}>
      {tasks.map((task) => (
        <TaskRowView
          key={task.id}
          task={task}
          onStatusChange={onStatusChange}
          statusSaving={statusSaving}
          onToggleNotes={onToggleNotes}
          expandedTasks={expandedTasks}
          notesByTask={notesByTask}
          notesLoading={notesLoading}
          noteDrafts={noteDrafts}
          setNoteDrafts={setNoteDrafts}
          submitNote={submitNote}
          noteError={noteError}
        />
      ))}
    </Section>
  );
}

function TaskGroupCollection({
  title,
  groups,
  contextLookup,
  ...taskProps
}: {
  title: string;
  groups: Map<string, TaskRow[]>;
  contextLookup?: ContextLookup;
  onStatusChange: (taskId: string, status: string) => void;
  statusSaving: Record<string, boolean>;
  onToggleNotes: (taskId: string) => void;
  expandedTasks: Record<string, boolean>;
  notesByTask: Record<string, TaskNote[]>;
  notesLoading: Record<string, boolean>;
  noteDrafts: Record<string, string>;
  setNoteDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  submitNote: (taskId: string) => void;
  noteError: string | null;
}) {
  return (
    <Section title={title}>
      {groups.size === 0 && <p className={stylex(styles.muted)}>No tasks.</p>}
      {Array.from(groups.entries()).map(([key, tasks]) => {
        const contextTitle = contextLookup?.[key]?.title;
        return (
          <Panel key={key} title={contextTitle ?? shorten(key)}>
            {contextTitle && <span className={stylex(styles.muted)}>{shorten(key)}</span>}
            {tasks.map((task) => (
              <TaskRowView key={task.id} task={task} {...taskProps} />
            ))}
          </Panel>
        );
      })}
    </Section>
  );
}

function TaskRowView({
  task,
  onStatusChange,
  statusSaving,
  onToggleNotes,
  expandedTasks,
  notesByTask,
  notesLoading,
  noteDrafts,
  setNoteDrafts,
  submitNote,
  noteError,
}: {
  task: TaskRow;
  onStatusChange: (taskId: string, status: string) => void;
  statusSaving: Record<string, boolean>;
  onToggleNotes: (taskId: string) => void;
  expandedTasks: Record<string, boolean>;
  notesByTask: Record<string, TaskNote[]>;
  notesLoading: Record<string, boolean>;
  noteDrafts: Record<string, string>;
  setNoteDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  submitNote: (taskId: string) => void;
  noteError: string | null;
}) {
  const isExpanded = expandedTasks[task.id];
  const notes = notesByTask[task.id] ?? [];
  const isSaving = statusSaving[task.id];

  return (
    <Panel title={task.title}>
      <div className={stylex(styles.taskActions)}>
        <Select
          label={`Status for ${task.title}`}
          value={task.status}
          onChange={(event) => onStatusChange(task.id, event.target.value)}
          disabled={isSaving}
        >
          {STATUS_OPTIONS.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </Select>
        <Button
          type="button"
          aria-expanded={Boolean(isExpanded)}
          onPress={() => onToggleNotes(task.id)}
        >
          {isExpanded ? "Hide notes" : "Notes"}
        </Button>
      </div>
      <div className={stylex(styles.taskMeta)}>{task.template_key}</div>
      {isExpanded && (
        <div className={stylex(styles.taskNotes)}>
          {notesLoading[task.id] && <Status>Loading notes…</Status>}
          {noteError && <Status tone="danger">{noteError}</Status>}
          {notes.length === 0 && !notesLoading[task.id] && (
            <p className={stylex(styles.muted)}>No notes yet.</p>
          )}
          {notes.map((note) => (
            <div key={note.id} className={stylex(styles.noteRow)}>
              <div className={stylex(styles.noteMeta)}>
                <strong>{note.author_email}</strong>
                <span>{note.created_at}</span>
              </div>
              <p>{note.body}</p>
            </div>
          ))}
          <TextArea
            label={`Add a note to ${task.title}`}
            value={noteDrafts[task.id] ?? ""}
            onChange={(event) =>
              setNoteDrafts((prev) => ({ ...prev, [task.id]: event.target.value }))
            }
            rows={3}
            placeholder="Add a note..."
          />
          <Button type="button" onPress={() => submitNote(task.id)}>
            Add note
          </Button>
        </div>
      )}
    </Panel>
  );
}

function shorten(value: string, max = 42) {
  if (value.length <= max) return value;
  return `${value.slice(0, 18)}…${value.slice(-12)}`;
}
