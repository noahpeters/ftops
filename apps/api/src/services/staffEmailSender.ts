import type { Env } from "../lib/types";

import { validEmail as validEmailAddress } from "./inquirySender";
export { validEmailAddress };

// Shared send-as contract for task #36. Grants must reflect provider-verified identities.
// A forwarder entry alone never grants permission to send as a staff member.
export async function authorizedStaffSender(env: Env, workspace: string, email: string) {
  const row = await env.DB.prepare(
    `SELECT s.from_address FROM email_staff_senders s
     JOIN users u ON u.workspace_id=s.workspace_id AND lower(u.email)=s.email AND u.ops_enabled=1
     JOIN email_ingestion_forwarders f ON f.workspace_id=s.workspace_id AND f.email=s.email AND f.enabled=1
     WHERE s.workspace_id=? AND s.email=? AND s.enabled=1 LIMIT 1`
  )
    .bind(workspace, email.toLowerCase())
    .first<{ from_address: string }>();
  if (!row || !validEmailAddress(row.from_address))
    throw new Error("email_staff_sender_not_authorized");
  return row.from_address;
}
