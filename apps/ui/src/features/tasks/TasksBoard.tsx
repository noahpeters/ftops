"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, Panel, Select, Status, WorkspaceHeader } from "@from-trees/ui";
import stylex from "~/lib/stylex";
import { color, space } from "@from-trees/ui/tokens.stylex";
import {
  fetchKanban,
  listWorkspaceUsers,
  updateTask,
  type KanbanResponse,
  type TaskRow,
  type WorkspaceUser,
} from "./api";
import { TaskEditorDrawer } from "./TaskDetailDrawer";
import { listProjects, type ProjectRow } from "../projects/api";

type LaneKey = "scheduled" | "blocked" | "in progress" | "done" | "canceled";

const LANE_CONFIG: Array<{ key: LaneKey; label: string }> = [
  { key: "scheduled", label: "Scheduled" },
  { key: "in progress", label: "In Progress" },
  { key: "blocked", label: "Blocked" },
  { key: "done", label: "Done" },
  { key: "canceled", label: "Canceled" },
];

const styles = stylex.create({
  panel: {
    padding: { default: "24px 32px", "@media (max-width: 640px)": "12px 4px" },
  },
  header: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    marginBottom: space.lg,
  },
  metaText: {
    fontSize: "14px",
    lineHeight: "1.5",
    color: color.muted,
  },
  board: {
    display: "flex",
    flexWrap: "wrap",
    gap: space.lg,
    alignItems: "flex-start",
  },
  lane: {
    flex: "1 1 240px",
    minWidth: 0,
  },
  laneBody: {
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    minHeight: "180px",
  },
  sectionLabel: {
    fontSize: "12px",
    lineHeight: "1.4",
    textTransform: "uppercase",
    letterSpacing: "0.08em",
    color: color.muted,
  },
  card: { cursor: "grab", minWidth: 0 },
  cardDragging: {
    opacity: 0.6,
  },

  cardMeta: {
    display: "flex",
    flexWrap: "wrap",
    gap: space.sm,
    fontSize: "12px",
    lineHeight: "1.4",
    color: color.muted,
  },

  emptyLane: {
    color: color.muted,
    fontSize: "14px",
    lineHeight: "1.5",
  },
});

export function TasksBoard({ workspaceId }: { workspaceId: string | null }): JSX.Element {
  const [kanban, setKanban] = useState<KanbanResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{ taskId: string; fromLane: LaneKey } | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [users, setUsers] = useState<WorkspaceUser[]>([]);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [taskType, setTaskType] = useState<"all" | "customer" | "project">("all");

  const loadKanban = useCallback(async () => {
    if (!workspaceId) {
      setKanban(null);
      setError("Select a workspace to view tasks.");
      return;
    }
    setLoading(true);
    setError(null);
    const result = await fetchKanban(workspaceId);
    if (!result.ok) {
      setError(result.text || "Failed to load tasks.");
      setKanban(null);
    } else {
      setKanban(result.data);
    }
    setLoading(false);
  }, [workspaceId]);

  useEffect(() => {
    void loadKanban();
  }, [loadKanban]);

  useEffect(() => {
    if (!workspaceId) {
      setUsers([]);
      return;
    }
    void (async () => {
      const result = await listWorkspaceUsers(workspaceId);
      if (result.ok) {
        setUsers(result.data ?? []);
      } else {
        setUsers([]);
      }
    })();
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId) {
      setProjects([]);
      return;
    }
    void (async () => {
      const result = await listProjects(workspaceId);
      if (result.ok) {
        setProjects(result.data ?? []);
      }
    })();
  }, [workspaceId]);

  const activeTask = useMemo(() => {
    if (!activeTaskId || !kanban) return null;
    const lanes = [
      kanban.scheduled,
      kanban.in_progress,
      kanban.blocked,
      kanban.done,
      kanban.canceled,
    ];
    for (const lane of lanes) {
      const task = lane.find((item) => item.id === activeTaskId);
      if (task) return task;
    }
    return null;
  }, [activeTaskId, kanban]);

  const matchesTaskType = useCallback(
    (task: TaskRow) => {
      if (taskType === "customer") return Boolean(task.customer_id);
      if (taskType === "project") return Boolean(task.project_id);
      return true;
    },
    [taskType]
  );

  const scheduledGroups = useMemo(() => {
    if (!kanban) {
      return { overdue: [], due: [], rest: [] } as {
        overdue: TaskRow[];
        due: TaskRow[];
        rest: TaskRow[];
      };
    }
    const overdueIds = new Set(kanban.overdue.map((task) => task.id));
    const dueIds = new Set(kanban.due_this_week.map((task) => task.id));
    const visible = kanban.scheduled.filter(matchesTaskType);
    const overdue = visible.filter((task) => overdueIds.has(task.id));
    const due = visible.filter((task) => dueIds.has(task.id));
    const rest = visible.filter((task) => !overdueIds.has(task.id) && !dueIds.has(task.id));
    return { overdue, due, rest };
  }, [kanban, matchesTaskType]);

  const scheduledIndex = useMemo(() => {
    const map = new Map<string, number>();
    if (kanban) {
      kanban.scheduled.forEach((task, index) => {
        map.set(task.id, index);
      });
    }
    return map;
  }, [kanban]);

  function laneTasks(lane: LaneKey) {
    if (!kanban) return [];
    if (lane === "scheduled") return kanban.scheduled.filter(matchesTaskType);
    if (lane === "in progress") return kanban.in_progress.filter(matchesTaskType);
    if (lane === "blocked") return kanban.blocked.filter(matchesTaskType);
    if (lane === "done") return kanban.done.filter(matchesTaskType);
    return kanban.canceled.filter(matchesTaskType);
  }

  async function updateLanePriorities(lane: LaneKey, tasks: TaskRow[], statusOverride?: string) {
    const base = 1000;
    const step = 10;
    const reindexed = tasks.map((task, index) => ({
      ...task,
      priority: base - index * step,
      status: statusOverride ?? task.status,
    }));
    setKanban((prev) => {
      if (!prev) return prev;
      if (lane === "scheduled") {
        return { ...prev, scheduled: reindexed };
      }
      if (lane === "in progress") {
        return { ...prev, in_progress: reindexed };
      }
      if (lane === "blocked") {
        return { ...prev, blocked: reindexed };
      }
      if (lane === "done") {
        return { ...prev, done: reindexed };
      }
      return { ...prev, canceled: reindexed };
    });

    const updates = reindexed.map((task) =>
      updateTask(task.id, {
        priority: task.priority,
        status: task.status,
      })
    );
    const results = await Promise.all(updates);
    if (results.some((result) => !result.ok)) {
      await loadKanban();
    }
  }

  async function handleDrop(lane: LaneKey, targetIndex: number) {
    if (!dragState || !kanban || taskType !== "all") return;
    const { taskId, fromLane } = dragState;
    const fromTasks = [...laneTasks(fromLane)];
    const taskIndex = fromTasks.findIndex((task) => task.id === taskId);
    if (taskIndex === -1) return;
    const [moved] = fromTasks.splice(taskIndex, 1);
    const targetTasks = fromLane === lane ? fromTasks : [...laneTasks(lane)];
    const insertIndex =
      fromLane === lane && taskIndex < targetIndex ? Math.max(0, targetIndex - 1) : targetIndex;
    targetTasks.splice(insertIndex, 0, moved);

    setDragState(null);

    if (fromLane === lane) {
      await updateLanePriorities(lane, targetTasks, lane);
      return;
    }

    setKanban((prev) => {
      if (!prev) return prev;
      if (fromLane === "scheduled") {
        return { ...prev, scheduled: fromTasks };
      }
      if (fromLane === "in progress") {
        return { ...prev, in_progress: fromTasks };
      }
      if (fromLane === "blocked") {
        return { ...prev, blocked: fromTasks };
      }
      if (fromLane === "done") {
        return { ...prev, done: fromTasks };
      }
      return { ...prev, canceled: fromTasks };
    });

    await updateLanePriorities(lane, targetTasks, lane);
  }

  const userLookup = useMemo(() => {
    const map = new Map<string, WorkspaceUser>();
    users.forEach((user) => map.set(user.user_id, user));
    return map;
  }, [users]);

  const projectLookup = useMemo(() => {
    const map = new Map<string, ProjectRow>();
    projects.forEach((project) => map.set(project.id, project));
    return map;
  }, [projects]);

  return (
    <section className={stylex(styles.panel)}>
      <div className={stylex(styles.header)}>
        <WorkspaceHeader
          label="Tasks"
          title="Tasks"
          level={1}
          metadata={
            kanban
              ? `Week of ${formatDate(kanban.weekStart)} – ${formatDate(kanban.weekEnd)}`
              : undefined
          }
        >
          <Button onPress={loadKanban} isDisabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </Button>
        </WorkspaceHeader>
        <Select
          label="Task type"
          value={taskType}
          onChange={(event) => setTaskType(event.target.value as "all" | "customer" | "project")}
        >
          <option value="all">All tasks</option>
          <option value="customer">Customer outreach</option>
          <option value="project">Project tasks</option>
        </Select>
        {taskType !== "all" && (
          <span className={stylex(styles.metaText)}>Show all tasks to reorder them.</span>
        )}
      </div>

      {error && <Status tone="danger">{error}</Status>}
      {loading && !kanban && <Status>Loading tasks…</Status>}

      {kanban && (
        <div className={stylex(styles.board)}>
          {LANE_CONFIG.map((lane) => {
            const tasks = laneTasks(lane.key);
            return (
              <div
                key={lane.key}
                className={stylex(styles.lane)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => void handleDrop(lane.key, tasks.length)}
              >
                <Panel title={lane.label} actions={<Badge>{tasks.length}</Badge>}>
                  <div className={stylex(styles.laneBody)}>
                    {lane.key === "scheduled" ? (
                      <>
                        <div className={stylex(styles.sectionLabel)}>Overdue</div>
                        {scheduledGroups.overdue.length === 0 && (
                          <span className={stylex(styles.emptyLane)}>No overdue tasks.</span>
                        )}
                        {scheduledGroups.overdue.map((task) => (
                          <TaskCard
                            key={task.id}
                            task={task}
                            dragging={dragState?.taskId === task.id}
                            onDragStart={() =>
                              setDragState({ taskId: task.id, fromLane: lane.key })
                            }
                            onDragEnd={() => setDragState(null)}
                            onDrop={(index) => void handleDrop(lane.key, index)}
                            onClick={() => setActiveTaskId(task.id)}
                            badge="overdue"
                            index={scheduledIndex.get(task.id) ?? 0}
                            users={userLookup}
                            projects={projectLookup}
                          />
                        ))}
                        <div className={stylex(styles.sectionLabel)}>Due this week</div>
                        {scheduledGroups.due.length === 0 && (
                          <span className={stylex(styles.emptyLane)}>No tasks due this week.</span>
                        )}
                        {scheduledGroups.due.map((task) => (
                          <TaskCard
                            key={task.id}
                            task={task}
                            dragging={dragState?.taskId === task.id}
                            onDragStart={() =>
                              setDragState({ taskId: task.id, fromLane: lane.key })
                            }
                            onDragEnd={() => setDragState(null)}
                            onDrop={(index) => void handleDrop(lane.key, index)}
                            onClick={() => setActiveTaskId(task.id)}
                            badge="due"
                            index={scheduledIndex.get(task.id) ?? 0}
                            users={userLookup}
                            projects={projectLookup}
                          />
                        ))}
                        <div className={stylex(styles.sectionLabel)}>Scheduled</div>
                        {scheduledGroups.rest.length === 0 && (
                          <span className={stylex(styles.emptyLane)}>
                            No other scheduled tasks.
                          </span>
                        )}
                        {scheduledGroups.rest.map((task) => (
                          <TaskCard
                            key={task.id}
                            task={task}
                            dragging={dragState?.taskId === task.id}
                            onDragStart={() =>
                              setDragState({ taskId: task.id, fromLane: lane.key })
                            }
                            onDragEnd={() => setDragState(null)}
                            onDrop={(index) => void handleDrop(lane.key, index)}
                            onClick={() => setActiveTaskId(task.id)}
                            index={scheduledIndex.get(task.id) ?? 0}
                            users={userLookup}
                            projects={projectLookup}
                          />
                        ))}
                      </>
                    ) : (
                      <>
                        {tasks.length === 0 && (
                          <span className={stylex(styles.emptyLane)}>No tasks.</span>
                        )}
                        {tasks.map((task, index) => (
                          <TaskCard
                            key={task.id}
                            task={task}
                            dragging={dragState?.taskId === task.id}
                            onDragStart={() =>
                              setDragState({ taskId: task.id, fromLane: lane.key })
                            }
                            onDragEnd={() => setDragState(null)}
                            onDrop={(dropIndex) => void handleDrop(lane.key, dropIndex)}
                            onClick={() => setActiveTaskId(task.id)}
                            index={index}
                            users={userLookup}
                            projects={projectLookup}
                          />
                        ))}
                      </>
                    )}
                  </div>
                </Panel>
              </div>
            );
          })}
        </div>
      )}

      {activeTask && (
        <TaskEditorDrawer
          taskId={activeTask.id}
          initialTask={activeTask}
          workspaceId={workspaceId}
          users={users}
          onClose={() => setActiveTaskId(null)}
          onUpdated={loadKanban}
        />
      )}
    </section>
  );
}

function TaskCard({
  task,
  dragging,
  onDragStart,
  onDragEnd,
  onDrop,
  onClick,
  badge,
  index,
  users,
  projects,
}: {
  task: TaskRow;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDrop: (index: number) => void;
  onClick: () => void;
  badge?: "overdue" | "due";
  index: number;
  users: Map<string, WorkspaceUser>;
  projects: Map<string, ProjectRow>;
}) {
  const assignedUser = task.assigned_to ? users.get(task.assigned_to) : null;
  const assignedLabel = assignedUser ? `${assignedUser.name} (${assignedUser.email})` : "—";
  const project = task.project_id ? projects.get(task.project_id) : null;
  const projectLabel = task.project_title ?? project?.title ?? task.project_id;
  return (
    <div
      className={stylex(styles.card, dragging && styles.cardDragging)}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDrop(index);
      }}
      onClick={onClick}
    >
      <Panel title={task.title}>
        <Button onPress={onClick} aria-label={`Open task ${task.title}`}>
          Open task
        </Button>
        <div className={stylex(styles.cardMeta)}>
          <span>{formatDueDate(task.due_at)}</span>
          {badge === "overdue" && <Badge tone="danger">Overdue</Badge>}
          {badge === "due" && <Badge tone="warning">Due this week</Badge>}
          <span>Assigned: {assignedLabel}</span>
          {task.customer_id && (
            <span>Customer: {task.customer_display_name ?? task.customer_id}</span>
          )}
          <span>Project: {projectLabel ?? "None"}</span>
          <span>Template: {task.template_id ?? task.template_key}</span>
          <span>Notes: {task.notes_count ?? 0}</span>
          <span>Files: {task.attachments_count ?? 0}</span>
        </div>
      </Panel>
    </div>
  );
}

function formatDate(value: string) {
  return new Date(value).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatDueDate(value: string | null) {
  if (!value) return "No due date";
  return new Date(value).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}
