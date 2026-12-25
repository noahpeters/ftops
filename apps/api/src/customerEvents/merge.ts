// Include only in the caller's existing customer merge transaction. Keep the
// original envelope unchanged, including when both customers were on one event.
export function moveEventHistory(
  db: D1Database,
  w: string,
  previous: string,
  survivor: string,
  actor: string,
  sourceType: string | null = null
) {
  if (previous === survivor) throw Error("same_customer");
  const guard =
    " AND EXISTS(SELECT 1 FROM event_customer_aliases WHERE workspace_id=? AND old_id=? AND customer_id=?)";
  const move = (sql: string, ...args: string[]) =>
    db.prepare(sql + guard).bind(...args, w, previous, survivor);
  return [
    db
      .prepare(
        `INSERT INTO event_customer_aliases(workspace_id,old_id,customer_id)
 SELECT a.workspace_id,a.id,b.id FROM customers a JOIN customers b ON b.workspace_id=a.workspace_id
 WHERE a.workspace_id=? AND a.id=? AND b.id=? AND (? IS NULL OR a.customer_type=?)`
      )
      .bind(w, previous, survivor, sourceType, sourceType),
    move(
      "UPDATE event_customer_aliases SET customer_id=? WHERE workspace_id=? AND customer_id=?",
      survivor,
      w,
      previous
    ),
    move(
      `INSERT INTO event_audit(id,workspace_id,event_id,actor,action,created_at,before_ids,after_ids)
 SELECT lower(hex(randomblob(16))),workspace_id,event_id,?,'merge',?,json_array(customer_id),json_array(?)
 FROM event_customers WHERE workspace_id=? AND customer_id=?`,
      actor,
      new Date().toISOString(),
      survivor,
      w,
      previous
    ),
    move(
      `UPDATE customer_events SET revision=revision+1 WHERE workspace_id=? AND id IN
 (SELECT event_id FROM event_customers WHERE workspace_id=? AND customer_id=?)`,
      w,
      w,
      previous
    ),
    move(
      `INSERT OR IGNORE INTO event_customers(workspace_id,event_id,customer_id,occurred_at)
 SELECT workspace_id,event_id,?,occurred_at FROM event_customers WHERE workspace_id=? AND customer_id=?`,
      survivor,
      w,
      previous
    ),
    move("DELETE FROM event_customers WHERE workspace_id=? AND customer_id=?", w, previous),
  ];
}
