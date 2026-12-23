import type { EmailIngestionSummary } from "./api";
export function emailActions(item: EmailIngestionSummary) {
  const actions: { id: "authorize" | "dismiss" | "files" | "recover"; label: string }[] = [];
  const retry =
    item.kind === "ingestion" &&
    item.status === "failed" &&
    !!item.customer_id &&
    !item.conversation_id;
  if (item.can_review) {
    if (
      item.kind === "ingestion" &&
      item.conversation_id &&
      item.status === "failed" &&
      !item.activity_id &&
      [
        "email_staff_sender_not_authorized",
        "email_sender_authentication_failed",
        "email_routing_loop_or_sender_mismatch",
      ].includes(item.failure_reason || "")
    )
      actions.push({ id: "authorize", label: "Record reviewed reply without forwarding" });
    if (item.file_error && item.activity_id)
      actions.push({ id: "files", label: "Retry attachment storage" });
    if (
      item.kind === "inquiry" &&
      item.status === "needs_review" &&
      !item.activity_id &&
      item.deliveries.every((d) => d.state === "not_started")
    ) {
      actions.push(
        { id: "authorize", label: "Authorize recording without forwarding" },
        { id: "dismiss", label: "Dismiss review" }
      );
    }
    if (
      item.kind === "ingestion" &&
      ["failed", "needs_match"].includes(item.status) &&
      !item.activity_id
    )
      actions.push({ id: "dismiss", label: "Dismiss review" });
    if (
      item.customer_id &&
      !item.activity_id &&
      !item.conversation_id &&
      ["sent", "recorded", "ready", "applied"].includes(item.status)
    )
      actions.push({ id: "recover", label: "Record archived message without sending" });
  }
  return { retry, actions };
}
