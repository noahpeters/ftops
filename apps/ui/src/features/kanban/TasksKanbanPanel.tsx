"use client";

import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import stylex from "~/lib/stylex";
import {
  Badge,
  Button,
  Panel,
  Section,
  Select,
  SidePanel,
  Status,
  TextArea,
  WorkspaceHeader,
} from "@from-trees/ui";
import { color, metrics, space } from "@from-trees/ui/tokens.stylex";
import {
  completeTaskFile,
  deleteTaskFile,
  downloadTaskFile,
  getKanban,
  initTaskFile,
  listTaskFiles,
  patchTask,
  type KanbanResponse,
  type KanbanTask,
  type TaskFile,
} from "./api";
import { addTaskNote, listTaskNotes, type TaskNote } from "@/features/projects/api";
import { buildUrl } from "@/lib/api";

type LaneKey = "overdue" | "due_this_week" | "in_progress" | "blocked" | "canceled";

const LANE_CONFIG: Array<{ key: LaneKey; label: string }> = [
  { key: "overdue", label: "Overdue" },
  { key: "due_this_week", label: "Due This Week" },
  { key: "in_progress", label: "In Progress" },
  { key: "blocked", label: "Blocked" },
  { key: "canceled", label: "Canceled" },
];

const STATUS_OPTIONS = ["scheduled", "in progress", "blocked", "done", "canceled"];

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
  lane: { flex: "1 1 240px", minWidth: 0 },
  laneBody: {
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    padding: "12px",
    minHeight: "180px",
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
  cardActions: {
    display: "flex",
    gap: space.xs,
    flexWrap: "wrap",
    marginTop: space.xs,
  },
  emptyLane: {
    color: color.muted,
    fontSize: "14px",
    lineHeight: "1.5",
  },
  drawerRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: space.sm,
    alignItems: "center",
  },
  fileRow: {
    display: "flex",
    justifyContent: "space-between",
    gap: space.sm,
    alignItems: "center",
    border: `1px solid ${color.border}`,
    padding: "8px 10px",
    borderRadius: metrics.radius,
    backgroundColor: color.subtle,
  },
  fileMeta: {
    display: "flex",
    flexDirection: "column",
    gap: space.xs,
    fontSize: "12px",
    lineHeight: "1.4",
  },
  notesList: {
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
  },
  noteCard: {
    border: `1px solid ${color.border}`,
    borderRadius: metrics.radius,
    padding: "8px 10px",
    backgroundColor: color.subtle,
    fontSize: "14px",
    lineHeight: "1.5",
  },
  noteMeta: {
    fontSize: "12px",
    lineHeight: "1.4",
    color: color.muted,
  },
});

export function TasksKanbanPanel(): JSX.Element {
  const [kanban, setKanban] = useState<KanbanResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{ taskId: string; fromLane: LaneKey } | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [notes, setNotes] = useState<TaskNote[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const [files, setFiles] = useState<TaskFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const activeTask = useMemo(() => {
    if (!activeTaskId || !kanban) return null;
    for (const { key } of LANE_CONFIG) {
      const task = kanban[key].find((item) => item.id === activeTaskId);
      if (task) return task;
    }
    return null;
  }, [activeTaskId, kanban]);

  const loadKanban = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await getKanban();
    if (!result.ok) {
      setError(result.text || "Failed to load kanban data.");
      setKanban(null);
    } else {
      setKanban(result.data);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadKanban();
  }, [loadKanban]);

  useEffect(() => {
    if (!activeTaskId) {
      setNotes([]);
      setFiles([]);
      setNoteDraft("");
      return;
    }
    void (async () => {
      setNotesLoading(true);
      setFilesLoading(true);
      setNoteError(null);
      setFileError(null);

      const [notesResult, filesResult] = await Promise.all([
        listTaskNotes(activeTaskId),
        listTaskFiles(activeTaskId),
      ]);

      if (!notesResult.ok) {
        setNoteError(notesResult.text || "Failed to load notes.");
        setNotes([]);
      } else {
        setNotes(notesResult.data ?? []);
      }

      if (!filesResult.ok) {
        setFileError(filesResult.text || "Failed to load files.");
        setFiles([]);
      } else {
        setFiles(filesResult.data ?? []);
      }

      setNotesLoading(false);
      setFilesLoading(false);
    })();
  }, [activeTaskId]);

  function getLaneTasks(lane: LaneKey) {
    return kanban ? kanban[lane] : [];
  }

  async function updateLanePriorities(
    lane: LaneKey,
    tasks: KanbanTask[],
    statusOverride?: string,
    statusTaskId?: string
  ) {
    const base = 1000;
    const step = 10;
    const reindexed = tasks.map((task, index) => ({
      ...task,
      priority: base - index * step,
      status: statusOverride && task.id === statusTaskId ? statusOverride : task.status,
    }));

    setKanban((prev) => (prev ? { ...prev, [lane]: reindexed } : prev));

    const updates = reindexed.map((task) => {
      const payload: { priority: number; status?: string } = { priority: task.priority };
      if (statusOverride && task.id === statusTaskId) {
        payload.status = statusOverride;
      }
      return patchTask(task.id, payload);
    });

    const results = await Promise.all(updates);
    if (results.some((result) => !result.ok)) {
      await loadKanban();
    }
  }

  async function handleDrop(lane: LaneKey, targetIndex: number) {
    if (!dragState || !kanban) return;
    const { taskId, fromLane } = dragState;
    const fromTasks = [...kanban[fromLane]];
    const taskIndex = fromTasks.findIndex((task) => task.id === taskId);
    if (taskIndex === -1) return;
    const [moved] = fromTasks.splice(taskIndex, 1);
    const targetTasks = fromLane === lane ? fromTasks : [...kanban[lane]];
    const insertIndex =
      fromLane === lane && taskIndex < targetIndex ? Math.max(0, targetIndex - 1) : targetIndex;
    targetTasks.splice(insertIndex, 0, moved);

    setDragState(null);

    if (fromLane === lane) {
      await updateLanePriorities(lane, targetTasks);
      return;
    }

    setKanban((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        [fromLane]: fromTasks,
        [lane]: targetTasks,
      };
    });

    await updateLanePriorities(lane, targetTasks, statusForLane(lane), moved.id);
  }

  async function bumpTask(task: KanbanTask, lane: LaneKey, direction: "up" | "down") {
    if (!kanban) return;
    const tasks = [...kanban[lane]];
    const index = tasks.findIndex((item) => item.id === task.id);
    if (index === -1) return;
    const nextIndex = direction === "up" ? index - 1 : index + 1;
    if (nextIndex < 0 || nextIndex >= tasks.length) return;
    const [moved] = tasks.splice(index, 1);
    tasks.splice(nextIndex, 0, moved);
    await updateLanePriorities(lane, tasks);
  }

  async function markDone(task: KanbanTask) {
    const result = await patchTask(task.id, { status: "done" });
    if (result.ok) {
      await loadKanban();
    }
  }

  async function handleStatusChange(taskId: string, status: string) {
    const result = await patchTask(taskId, { status });
    if (result.ok) {
      await loadKanban();
    }
  }

  async function handleAddNote() {
    if (!activeTaskId) return;
    const trimmed = noteDraft.trim();
    if (!trimmed) {
      setNoteError("Note body cannot be empty.");
      return;
    }
    setNoteError(null);
    const result = await addTaskNote(activeTaskId, trimmed);
    if (!result.ok) {
      setNoteError(result.text || "Failed to add note.");
      return;
    }
    const refreshed = await listTaskNotes(activeTaskId);
    if (refreshed.ok) {
      setNotes(refreshed.data ?? []);
      setNoteDraft("");
    }
  }

  async function handleUpload(event: ChangeEvent<HTMLInputElement>) {
    if (!activeTaskId) return;
    const file = event.target.files?.[0];
    if (!file) return;
    setFileError(null);
    setFilesLoading(true);
    const init = await initTaskFile(activeTaskId, {
      filename: file.name,
      contentType: file.type || "application/octet-stream",
      sizeBytes: file.size,
    });
    if (!init.ok || !init.data) {
      setFileError(init.text || "Failed to start upload.");
      setFilesLoading(false);
      return;
    }
    const { uploadUrl, storageKey } = init.data;
    const resolvedUploadUrl = uploadUrl.startsWith("/") ? buildUrl(uploadUrl) : uploadUrl;
    const uploadResponse = await fetch(resolvedUploadUrl, {
      method: "PUT",
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file,
    });
    if (!uploadResponse.ok) {
      setFileError("Upload failed.");
      setFilesLoading(false);
      return;
    }
    const complete = await completeTaskFile(activeTaskId, {
      storageKey,
      filename: file.name,
      contentType: file.type || "application/octet-stream",
      sizeBytes: file.size,
    });
    if (!complete.ok) {
      setFileError(complete.text || "Failed to finalize upload.");
      setFilesLoading(false);
      return;
    }
    const refreshed = await listTaskFiles(activeTaskId);
    if (refreshed.ok) {
      setFiles(refreshed.data ?? []);
    }
    setFilesLoading(false);
    event.target.value = "";
    await loadKanban();
  }

  async function handleDownload(file: TaskFile) {
    const result = await downloadTaskFile(file.id);
    if (!result.ok || !result.data?.downloadUrl) {
      setFileError(result.text || "Failed to fetch download URL.");
      return;
    }
    try {
      const resolvedDownloadUrl = result.data.downloadUrl.startsWith("/")
        ? buildUrl(result.data.downloadUrl)
        : result.data.downloadUrl;
      const response = await fetch(resolvedDownloadUrl);
      if (!response.ok) {
        setFileError("Failed to download file.");
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.original_filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setFileError(error instanceof Error ? error.message : "Failed to download file.");
    }
  }

  async function handleDelete(fileId: string) {
    const result = await deleteTaskFile(fileId);
    if (!result.ok) {
      setFileError(result.text || "Failed to delete file.");
      return;
    }
    if (activeTaskId) {
      const refreshed = await listTaskFiles(activeTaskId);
      if (refreshed.ok) {
        setFiles(refreshed.data ?? []);
      }
    }
    await loadKanban();
  }

  return (
    <section className={stylex(styles.panel)}>
      <div className={stylex(styles.header)}>
        <WorkspaceHeader
          label="Tasks"
          title="Tasks Kanban"
          level={1}
          metadata={
            kanban
              ? `Week of ${formatDate(kanban.weekStart)} – ${formatDate(kanban.weekEnd)}`
              : undefined
          }
        />
        <Button type="button" onPress={loadKanban} isDisabled={loading}>
          {loading ? "Refreshing..." : "Refresh"}
        </Button>
      </div>

      {error && <Status tone="danger">{error}</Status>}
      {loading && !kanban && <Status>Loading tasks…</Status>}

      {kanban && (
        <div className={stylex(styles.board)}>
          {LANE_CONFIG.map((lane) => {
            const laneTasks = getLaneTasks(lane.key);
            return (
              <div
                key={lane.key}
                className={stylex(styles.lane)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => void handleDrop(lane.key, laneTasks.length)}
              >
                <Panel title={lane.label} actions={<Badge>{laneTasks.length}</Badge>}>
                  <div className={stylex(styles.laneBody)}>
                    {laneTasks.length === 0 && (
                      <span className={stylex(styles.emptyLane)}>No tasks.</span>
                    )}
                    {laneTasks.map((task, index) => {
                      const overdue = isOverdue(task.due_at, kanban.weekStart);
                      return (
                        <div
                          key={task.id}
                          className={stylex(
                            styles.card,
                            dragState?.taskId === task.id && styles.cardDragging
                          )}
                          draggable
                          onDragStart={() => setDragState({ taskId: task.id, fromLane: lane.key })}
                          onDragEnd={() => setDragState(null)}
                          onDragOver={(event) => event.preventDefault()}
                          onDrop={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            void handleDrop(lane.key, index);
                          }}
                        >
                          <Panel
                            title={task.title}
                            actions={
                              <Button
                                onPress={() => setActiveTaskId(task.id)}
                                aria-label={`Open task ${task.title}`}
                              >
                                Open
                              </Button>
                            }
                          >
                            <div className={stylex(styles.cardMeta)}>
                              <span>{formatDueDate(task.due_at)}</span>
                              {overdue && <Badge tone="danger">Overdue</Badge>}
                              <Badge>Priority {task.priority}</Badge>
                              <span>{task.attachments_count ?? 0} files</span>
                            </div>
                            <div className={stylex(styles.cardActions)}>
                              <Button
                                type="button"
                                onPress={() => {
                                  void markDone(task);
                                }}
                              >
                                Mark done
                              </Button>
                              <Button
                                type="button"
                                onPress={() => {
                                  void bumpTask(task, lane.key, "up");
                                }}
                              >
                                Priority ↑
                              </Button>
                              <Button
                                type="button"
                                onPress={() => {
                                  void bumpTask(task, lane.key, "down");
                                }}
                              >
                                Priority ↓
                              </Button>
                            </div>
                          </Panel>
                        </div>
                      );
                    })}
                  </div>
                </Panel>
              </div>
            );
          })}
        </div>
      )}

      {activeTask && (
        <SidePanel
          title={activeTask.title}
          open
          onOpenChange={(open) => {
            if (!open) setActiveTaskId(null);
          }}
        >
          <Section title="Status">
            <div className={stylex(styles.drawerRow)}>
              <Select
                label="Task status"
                value={activeTask.status}
                onChange={(event) => void handleStatusChange(activeTask.id, event.target.value)}
              >
                {STATUS_OPTIONS.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </Select>
              <span className={stylex(styles.metaText)}>
                Due {formatDueDate(activeTask.due_at)}
              </span>
              <Badge>Priority {activeTask.priority}</Badge>
            </div>
          </Section>

          <Section title="Details">
            <div className={stylex(styles.metaText)}>
              {activeTask.description || "No description."}
            </div>
            <div className={stylex(styles.drawerRow)}>
              <span className={stylex(styles.metaText)}>
                Template ID: {activeTask.template_id || "—"}
              </span>
              <span className={stylex(styles.metaText)}>
                Customer ID: {activeTask.customer_id || "—"}
              </span>
            </div>
          </Section>

          <Section title="Notes">
            {notesLoading && <span className={stylex(styles.metaText)}>Loading notes...</span>}
            {noteError && <Status tone="danger">{noteError}</Status>}
            <div className={stylex(styles.notesList)}>
              {notes.length === 0 && !notesLoading && (
                <span className={stylex(styles.metaText)}>No notes yet.</span>
              )}
              {notes.map((note) => (
                <div key={note.id} className={stylex(styles.noteCard)}>
                  <div className={stylex(styles.noteMeta)}>
                    {note.author_email} · {note.created_at}
                  </div>
                  <div>{note.body}</div>
                </div>
              ))}
            </div>
            <TextArea
              label="New task note"
              value={noteDraft}
              onChange={(event) => setNoteDraft(event.target.value)}
              placeholder="Add a note..."
            />
            <Button type="button" onPress={() => void handleAddNote()}>
              Add note
            </Button>
          </Section>

          <Section title="Attachments">
            {filesLoading && <span className={stylex(styles.metaText)}>Loading files...</span>}
            {fileError && <Status tone="danger">{fileError}</Status>}
            <div className={stylex(styles.notesList)}>
              {files.length === 0 && !filesLoading && (
                <span className={stylex(styles.metaText)}>No files yet.</span>
              )}
              {files.map((file) => (
                <div key={file.id} className={stylex(styles.fileRow)}>
                  <div className={stylex(styles.fileMeta)}>
                    <strong>{file.original_filename}</strong>
                    <span>{formatFileMeta(file)}</span>
                  </div>
                  <div className={stylex(styles.drawerRow)}>
                    <Button type="button" onPress={() => void handleDownload(file)}>
                      Download
                    </Button>
                    <Button type="button" onPress={() => void handleDelete(file.id)}>
                      Delete
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            <label>
              Upload task attachment
              <input type="file" onChange={handleUpload} />
            </label>
          </Section>
        </SidePanel>
      )}
    </section>
  );
}

function statusForLane(lane: LaneKey) {
  if (lane === "in_progress") return "in progress";
  if (lane === "blocked") return "blocked";
  if (lane === "canceled") return "canceled";
  return "scheduled";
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

function isOverdue(value: string | null, weekStart: string) {
  if (!value) return false;
  return new Date(value).getTime() < new Date(weekStart).getTime();
}

function formatFileMeta(file: TaskFile) {
  const sizeKb = Math.round(file.size_bytes / 1024);
  return `${sizeKb} KB · ${file.content_type}`;
}
