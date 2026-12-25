import { Parser } from "htmlparser2";
import { type Block, EventError } from "./contract";

// Re-emit only known tag names and escaped character data. No attributes,
// styles, URLs, embedded content or markup from the original byte stream.
const formatting = new Set([
  "p",
  "br",
  "strong",
  "b",
  "i",
  "em",
  "u",
  "s",
  "blockquote",
  "code",
  "pre",
  "ul",
  "ol",
  "li",
  "h2",
  "h3",
  "h4",
  "hr",
  "sub",
  "sup",
]);

function sanitizeHtml(input: string) {
  const output: string[] = [];
  let suppressed = 0;
  const parser = new Parser({
    onopentag(name) {
      if (name === "script" || name === "style") suppressed++;
      if (!suppressed && formatting.has(name)) output.push(`<${name}>`);
    },
    ontext(data) {
      if (!suppressed)
        output.push(data.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"));
    },
    onclosetag(name) {
      if (!suppressed && formatting.has(name) && name !== "br" && name !== "hr")
        output.push(`</${name}>`);
      if (name === "script" || name === "style") suppressed--;
    },
  });
  parser.end(input);
  return output.join("");
}

type Fields = Record<string, unknown>;
function object(value: unknown, field: string) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new EventError("invalid_object", 422, field);
  return value as Fields;
}
function required(value: unknown, field: string, max = 256) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0"))
    throw new EventError("invalid_text", 422, field);
  return value;
}

function date(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value;
}

function block(raw: unknown, index: number): Block {
  const field = "blocks." + index;
  const row = object(raw, field);
  const text = (key: string, max?: number) => required(row[key], field + "." + key, max);
  const optional = (key: string, max?: number) =>
    row[key] === undefined ? undefined : text(key, max);
  const type = row.type;
  switch (type) {
    case "text":
    case "markdown":
    case "html": {
      const content = text("text", 65536);
      if (new TextEncoder().encode(content).length > 65536)
        throw new EventError("text_too_large", 422, field + ".text");
      return {
        type,
        text: type === "html" ? required(sanitizeHtml(content), field + ".text", 65536) : content,
      };
    }
    case "image":
    case "document":
    case "file": {
      const attachmentId = text("attachmentId", 36);
      const thumbnailId = optional("thumbnailId", 36);
      for (const id of [attachmentId, thumbnailId]) {
        if (
          id !== undefined &&
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
        )
          throw new EventError("invalid_attachment_id", 422, field);
      }
      return {
        type,
        attachmentId,
        thumbnailId,
        caption: optional("caption", 512),
        description: optional("description", 2048),
      };
    }
    case "fields": {
      if (!Array.isArray(row.items) || !row.items.length || row.items.length > 64)
        throw new EventError("invalid_items", 422, field + ".items");
      return {
        type,
        items: row.items.map((item, i) => {
          const itemField = field + ".items." + i;
          const entry = object(item, itemField);
          if (Object.keys(entry).some((key) => key !== "label" && key !== "value"))
            throw new EventError("unknown_field", 422, itemField);
          return {
            label: required(entry.label, itemField + ".label"),
            value: required(entry.value, itemField + ".value", 4096),
          };
        }),
      };
    }
    case "money": {
      const amount = text("amount", 40);
      const currency = text("currency", 3);
      if (!/^-?\d+(?:\.\d+)?$/.test(amount))
        throw new EventError("invalid_amount", 422, field + ".amount");
      if (!/^[A-Z]{3}$/.test(currency))
        throw new EventError("invalid_currency", 422, field + ".currency");
      return { type, label: text("label"), amount, currency };
    }
    case "date":
    case "timestamp":
    case "status": {
      const value = text("value", 512);
      if (type === "date" && !date(value))
        throw new EventError("invalid_date", 422, field + ".value");
      if (
        type === "timestamp" &&
        (!date(value.slice(0, 10)) ||
          !/^.{10}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
          !Number.isFinite(Date.parse(value)))
      )
        throw new EventError("invalid_timestamp", 422, field + ".value");
      return { type, label: text("label"), value };
    }
    case "entity":
      return {
        type,
        label: text("label"),
        entityId: text("entityId"),
        entityType: text("entityType"),
      };
    case "link":
    case "externalFile": {
      const url = text("url", 4096);
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new EventError("invalid_url", 422, field + ".url");
      }
      if (
        !/^https:\/\//i.test(url) ||
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password ||
        /[\s\\\p{Cc}]/u.test(url) ||
        [...parsed.searchParams.keys()].some((key) =>
          /^(?:x-amz-signature|x-goog-signature|access_token|signature|sig|token)$/i.test(key)
        ) ||
        /(?:#|&)access_token=/i.test(parsed.hash)
      )
        throw new EventError("invalid_url", 422, field + ".url");
      return {
        type,
        label: text("label"),
        url,
        relationship: optional("relationship"),
        description: optional("description", 2048),
        entityType: optional("entityType"),
        entityId: optional("entityId"),
        application: optional("application"),
      };
    }
    default:
      throw new EventError("invalid_block_type", 422, field + ".type");
  }
}

export function validateBlocks(value: unknown = []): Block[] {
  if (!Array.isArray(value) || value.length > 128)
    throw new EventError("invalid_blocks", 422, "blocks");
  return value.map((raw, index) => {
    const result = block(raw, index);
    if (Object.keys(raw).some((key) => !Object.hasOwn(result, key)))
      throw new EventError("unknown_field", 422, "blocks." + index);
    return result;
  });
}

export function attachmentIds(blocks: Block[]): string[] {
  const ids = new Set<string>();
  for (const value of blocks) {
    if ("attachmentId" in value) {
      ids.add(value.attachmentId);
      if (value.thumbnailId) ids.add(value.thumbnailId);
    }
  }
  if (ids.size > 48) throw new EventError("too_many_attachments", 422, "blocks");
  return [...ids];
}
