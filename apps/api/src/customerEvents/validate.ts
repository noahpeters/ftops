import { DateTime } from "luxon";
import { validateBlocks } from "./content";
import {
  EventError,
  requireScope,
  type CustomerRef,
  type EventInput,
  type Producer,
} from "./contract";

export function bytes(s: string) {
  return new TextEncoder().encode(s).length;
}

export function fields(raw: unknown, allowed: string[], field = "event") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new EventError("expected_object", 422, field);
  for (const key of Object.keys(raw))
    if (!allowed.includes(key)) throw new EventError("unknown_field", 422, field);
  return raw as Record<string, unknown>;
}

export function text(value: unknown, field: string, max = 256): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0"))
    throw new EventError("invalid_string", 422, field);
  return value;
}
function list(raw: unknown, field: string) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 32) throw new EventError("invalid_list", 422, field);
  return raw as unknown[];
}
export function customerRef(raw: unknown): CustomerRef {
  const ref = fields(raw, ["id", "externalId", "integrationId"], "customers");
  if ("id" in ref && Object.keys(ref).length === 1) return { id: text(ref.id, "customers.id") };
  if ("id" in ref) throw new EventError("ambiguous_customer");
  return {
    externalId: text(ref.externalId, "customers.externalId"),
    integrationId:
      ref.integrationId === undefined
        ? undefined
        : text(ref.integrationId, "customers.integrationId"),
  };
}

// Enforce depth before canonical serialization or handing untrusted objects to other code.
export function checkTree(value: unknown, depth = 0) {
  if (depth > 16) throw new EventError("too_deep");
  if (typeof value === "number" && !Number.isFinite(value)) throw new EventError("invalid_number");
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (["__proto__", "prototype", "constructor"].includes(key))
        throw new EventError("unsafe_key");
      checkTree(item, depth + 1);
    }
  }
}

export function validateEvent(raw: unknown, p: Producer): EventInput {
  checkTree(raw);
  if (bytes(JSON.stringify(raw)) > 512 * 1024) throw new EventError("event_too_large", 413);
  const e = fields(raw, [
    "externalId",
    "type",
    "schemaVersion",
    "category",
    "occurredAt",
    "title",
    "summary",
    "actor",
    "correlationId",
    "causationId",
    "entity",
    "presentation",
    "customers",
    "contactIds",
    "projectIds",
    "opportunityIds",
    "relatedEvents",
    "blocks",
    "metadata",
  ]);
  text(e.externalId, "externalId");
  if (!/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/.test(text(e.type, "type", 160)))
    throw new EventError("invalid_namespaced_type", 422, "type");
  if (
    typeof e.schemaVersion !== "number" ||
    !Number.isSafeInteger(e.schemaVersion) ||
    e.schemaVersion < 1
  )
    throw new EventError("invalid_schema_version", 422, "schemaVersion");
  const time = text(e.occurredAt, "occurredAt", 64);
  if (
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(
      time
    ) ||
    !DateTime.fromISO(time).isValid
  )
    throw new EventError("invalid_timestamp", 422, "occurredAt");
  text(e.title, "title", 512);
  if (e.summary !== undefined) text(e.summary, "summary", 2048);
  for (const key of ["category", "correlationId", "causationId"]) if (key in e) text(e[key], key);
  for (const [key, required, optional] of [
    ["entity", ["id", "type"], ["version"]],
    ["actor", ["name"], ["id"]],
    ["presentation", [], ["label", "icon", "category"]],
  ] as const) {
    if (!(key in e)) continue;
    const obj = fields(e[key], [...required, ...optional], key);
    for (const f of required) text(obj[f], key + "." + f);
    for (const f of optional) if (f in obj) text(obj[f], key + "." + f);
  }
  if ("metadata" in e) {
    if (
      !e.metadata ||
      typeof e.metadata !== "object" ||
      Array.isArray(e.metadata) ||
      bytes(JSON.stringify(e.metadata)) > 65536
    )
      throw new EventError("invalid_metadata", 422, "metadata");
  }
  const customers = list(e.customers, "customers").map(customerRef);
  if (customers.some((c) => "externalId" in c)) requireScope(p, "customer:lookup");
  for (const name of ["contactIds", "projectIds", "opportunityIds"])
    for (const id of list(e[name], name)) text(id, name);
  if (customers.length || e.contactIds || e.projectIds || e.opportunityIds)
    requireScope(p, "customer:associate");
  for (const rawRef of list(e.relatedEvents, "relatedEvents")) {
    const ref = fields(rawRef, ["id", "relationship"], "relatedEvents");
    text(ref.id, "relatedEvents.id");
    if (
      !["related", "corrects", "supersedes", "retracts"].includes(String(ref.relationship)) ||
      typeof ref.relationship !== "string"
    )
      throw new EventError("invalid_relationship", 422, "relatedEvents");
    if (ref.relationship !== "related") requireScope(p, "event:correct");
  }
  const blocks = validateBlocks(e.blocks);
  return { ...e, occurredAt: new Date(time).toISOString(), blocks, customers } as EventInput;
}

export function references(e: EventInput) {
  const refs: { kind: string; id: string; relationship: string }[] = [];
  function add(kind: string, id: string, relationship = "") {
    refs.push({ kind, id, relationship });
  }
  for (const id of e.contactIds ?? []) add("contact", id);
  for (const id of e.projectIds ?? []) add("project", id);
  for (const id of e.opportunityIds ?? []) add("opportunity", id);
  for (const r of e.relatedEvents ?? []) add("event", r.id, r.relationship);
  if (e.entity) add("external", e.entity.id, e.entity.type);
  for (const b of e.blocks ?? [])
    if ("entityId" in b && b.entityId) add("external", b.entityId, b.entityType);
  return refs;
}
