export const scopes = [
  "event:create",
  "event:read",
  "customer:lookup",
  "customer:associate",
  "attachment:upload",
  "attachment:read",
  "event:correct",
] as const;
export type Producer = {
  workspaceId: string;
  integrationId: string;
  producer: string;
  scopes: string[];
};
export class EventError extends Error {
  constructor(
    public code: string,
    public status = 422,
    public field?: string
  ) {
    super(code);
  }
}
export function requireScope(p: Producer, scope: (typeof scopes)[number]) {
  if (!p.scopes.includes(scope)) throw new EventError("missing_scope", 403, scope);
}
export type Link = {
  label: string;
  url: string;
  relationship?: string;
  description?: string;
  entityType?: string;
  entityId?: string;
  application?: string;
};
export type Block =
  | { type: "text" | "markdown" | "html"; text: string }
  | {
      type: "image" | "document" | "file";
      attachmentId: string;
      thumbnailId?: string;
      caption?: string;
      description?: string;
    }
  | { type: "fields"; items: { label: string; value: string }[] }
  | { type: "money"; label: string; amount: string; currency: string }
  | { type: "date" | "timestamp" | "status"; label: string; value: string }
  | ({ type: "link" | "externalFile" } & Link)
  | { type: "entity"; entityType: string; entityId: string; label: string };
export type CustomerRef = { id: string } | { externalId: string; integrationId?: string };
export type EventInput = {
  externalId: string;
  type: string;
  schemaVersion: number;
  category?: string;
  occurredAt: string;
  title: string;
  summary?: string;
  actor?: { id?: string; name: string };
  correlationId?: string;
  causationId?: string;
  entity?: { type: string; id: string; version?: string };
  presentation?: { label?: string; icon?: string; category?: string };
  customers?: CustomerRef[];
  contactIds?: string[];
  projectIds?: string[];
  opportunityIds?: string[];
  relatedEvents?: {
    id: string;
    relationship: "related" | "corrects" | "supersedes" | "retracts";
  }[];
  blocks?: Block[];
  metadata?: Record<string, unknown>;
};
