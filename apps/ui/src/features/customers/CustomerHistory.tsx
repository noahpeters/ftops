import { useEffect, useState, type ReactNode } from "react";
import {
  Badge,
  Button,
  Icon,
  Section,
  Select,
  Shimmer,
  Switch,
  TextInput,
  type IconName,
} from "@from-trees/ui";
import { color, metrics, space } from "@from-trees/ui/tokens.stylex";
import Markdown from "react-markdown";
import { DateTime } from "luxon";
import { buildUrl, fetchJson } from "@/lib/api";
import stylex from "~/lib/stylex";
import type { Block } from "../../../../api/src/customerEvents/contract";
import type { CustomerActivity, CustomerDetail } from "./api";
import { CustomerFileLink, type PreviewFile } from "./CustomerFileLink";
import { customerTimeZone } from "./CustomerNoteForm";

type Summary = {
  id: string;
  kind: "activity" | "event";
  title: string;
  summary: string | null;
  source: string;
  category: string | null;
  type: string;
  actor: string | null;
  occurredAt: string;
  icon: string | null;
  label: string | null;
  attachmentCount: number;
  relations: string | null;
  amendedBy: string | null;
};
type Page = { items: Summary[]; nextCursor: string | null };
type EventDetails = {
  blocks: Block[];
  files: PreviewFile[];
  related: { id: string; title: string; relationship: string; outgoing: number }[];
};
type Details = { activity: CustomerActivity } | EventDetails;
type Props = {
  detail: CustomerDetail;
  renderActivity: (activity: CustomerActivity, bodyOnly: boolean) => ReactNode;
  empty: ReactNode;
  latestNoteId?: string;
};

const styles = stylex.create({
  row: { display: "flex", flexWrap: "wrap", gap: space.sm, alignItems: "center" },
  stack: {
    display: "grid",
    gap: space.md,
    gridTemplateColumns: "minmax(0,1fr)",
    overflowWrap: "anywhere",
  },
  record: {
    display: "grid",
    gap: space.sm,
    gridTemplateColumns: "minmax(0,1fr)",
    overflowWrap: "anywhere",
    borderTop: `1px solid ${color.border}`,
    paddingTop: space.md,
  },
  muted: { color: color.muted, fontSize: metrics.small },
  search: { flex: "1 1 135px", minWidth: 0 },
  fields: {
    display: "grid",
    gap: space.md,
    gridTemplateColumns: "repeat(auto-fit,minmax(min(160px,100%),1fr))",
    margin: 0,
  },
  value: { margin: 0, marginTop: space.xs, whiteSpace: "pre-wrap" },
  rich: { overflowX: "auto", lineHeight: 1.5 },
  link: { color: color.accent, textDecoration: "underline" },
});
const dateTime = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: customerTimeZone,
  timeZoneName: "short",
});
const timestamp = (value: string) =>
  Number.isFinite(Date.parse(value)) ? dateTime.format(new Date(value)) : value;
const icons = new Set<IconName>([
  "history",
  "document",
  "receipt",
  "globe",
  "folder",
  "inbox",
  "camera",
  "table",
  "check",
  "info",
  "link",
  "users",
]);
function safeLink(value: string) {
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      /^https:\/\//i.test(value) &&
      !/[\s\\]/.test(value)
    )
      return url.href;
  } catch {
    /* Display the link label without navigation. */
  }
  return "";
}
function external(url: string, children: ReactNode) {
  const href = safeLink(url);
  return href ? (
    <a className={stylex(styles.link)} href={href} target="_blank" rel="noopener noreferrer">
      {children} <Icon name="external" size={13} />
    </a>
  ) : (
    children
  );
}
function content(block: Block, detail: EventDetails, path: string) {
  switch (block.type) {
    case "text":
      return <div className={stylex(styles.value)}>{block.text}</div>;
    case "markdown":
      return (
        <div className={stylex(styles.rich)}>
          <Markdown
            skipHtml
            urlTransform={safeLink}
            components={{
              img: () => null,
              a: ({ href, children }) => external(href || "", children),
            }}
          >
            {block.text}
          </Markdown>
        </div>
      );
    case "html": {
      // Only attribute-free formatting emitted by the server sanitizer can reach this sink.
      const plain = block.text.replace(
        /<\/?(?:p|br|strong|b|i|em|u|s|blockquote|code|pre|ul|ol|li|h2|h3|h4|hr|sub|sup)>/g,
        ""
      );
      return plain.includes("<") ? (
        <div>{block.text}</div>
      ) : (
        <div className={stylex(styles.rich)} dangerouslySetInnerHTML={{ __html: block.text }} />
      );
    }
    case "fields":
      return (
        <dl className={stylex(styles.fields)}>
          {block.items.map(({ label, value }, i) => (
            <div key={i}>
              <dt className={stylex(styles.muted)}>{label}</dt>
              <dd className={stylex(styles.value)}>{value}</dd>
            </div>
          ))}
        </dl>
      );
    case "money":
      return (
        <div>
          {block.label} ·{" "}
          <strong>
            {block.amount} {block.currency}
          </strong>
        </div>
      );
    case "date":
    case "timestamp":
      return (
        <div>
          {block.label} ·{" "}
          <time dateTime={block.value}>
            {block.type === "timestamp" ? timestamp(block.value) : block.value}
          </time>
        </div>
      );
    case "status":
      return (
        <div>
          {block.label} · {block.value.length < 30 ? <Badge>{block.value}</Badge> : block.value}
        </div>
      );
    case "link":
    case "externalFile":
      return (
        <div>
          {block.type === "externalFile" && <Badge>External file</Badge>}{" "}
          {external(block.url, block.label)}
          {block.description && <div>{block.description}</div>}
          <div className={stylex(styles.muted)}>
            {[block.application, block.relationship, block.entityType, block.entityId]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>
      );
    case "entity":
      return (
        <div>
          {block.label} · {block.entityType} · {block.entityId}
        </div>
      );
    case "file":
    case "document":
    case "image": {
      const file = detail.files.find((f) => f.id === block.attachmentId);
      if (!file)
        return (
          <Section title="Attachment unavailable" hasError collapsible>
            Refresh the activity to check again.
          </Section>
        );
      const base = path + "/files";
      return (
        <div className={stylex(styles.stack)}>
          <CustomerFileLink file={file} base={base} thumbnailId={block.thumbnailId} />
          {block.caption && <strong>{block.caption}</strong>}
          {block.description && <span>{block.description}</span>}
          <div className={stylex(styles.row)}>
            <a
              className={stylex(styles.link)}
              href={buildUrl(base + "/" + file.id + "/blob")}
              download
            >
              Download
            </a>
            <span className={stylex(styles.muted)}>
              {file.content_type} · {Math.ceil(file.size_bytes / 1024).toLocaleString()} KB
            </span>
          </div>
        </div>
      );
    }
  }
}

function relation(value: string, outgoing: boolean) {
  switch (value) {
    case "corrects":
      return outgoing ? "Corrects" : "Corrected by";
    case "retracts":
      return outgoing ? "Retracts" : "Retracted by";
    case "supersedes":
      return outgoing ? "Supersedes" : "Superseded by";
    default:
      return "Related to";
  }
}

function HistoryItem({
  row,
  detail,
  renderActivity,
  latestNoteId,
  path,
}: Omit<Props, "empty"> & { row: Summary; path: string }) {
  const legacy =
    row.kind === "activity" ? detail.activities.find((a) => a.id === row.id) : undefined;
  const [open, setOpen] = useState(Boolean(legacy && legacy.id === latestNoteId));
  const [loaded, setLoaded] = useState<Details | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!open || legacy || loaded) return;
    const controller = new AbortController();
    setError(false);
    void fetchJson<Details>(buildUrl(path, { kind: row.kind, id: row.id }), {
      signal: controller.signal,
    })
      .then((r) => {
        if (controller.signal.aborted) return;
        if (r.ok && r.data) setLoaded(r.data);
        else setError(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [open, legacy, loaded, path, row.kind, row.id]);
  const icon = row.icon as IconName;
  const badges = [
    ...(row.relations?.split(",") ?? []).map((v) => relation(v, true)),
    ...(row.amendedBy?.split(",") ?? []).map((v) => relation(v, false)),
  ];
  const activity = legacy ?? (loaded && "activity" in loaded ? loaded.activity : null);
  return (
    <article className={stylex(styles.record)}>
      <header className={stylex(styles.row)}>
        <Icon name={icons.has(icon) ? icon : row.kind === "event" ? "history" : "document"} />
        <strong>{row.title}</strong>
        {badges
          .filter((b) => b !== "Related to")
          .map((b) => (
            <Badge key={b}>{b.replace(/ by$/, "")}</Badge>
          ))}
        {row.attachmentCount > 0 && (
          <Badge>
            {row.attachmentCount} {row.attachmentCount === 1 ? "attachment" : "attachments"}
          </Badge>
        )}
      </header>
      <div className={stylex(styles.muted)}>
        <div>{[row.source, row.category, row.label, row.type].filter(Boolean).join(" · ")}</div>
        <time dateTime={row.occurredAt}>{timestamp(row.occurredAt)}</time>
        {row.actor && <> · {row.actor}</>}
      </div>
      {row.summary && <div>{row.summary}</div>}
      <div>
        <Button
          variant="ghost"
          icon={open ? "chevronDown" : "chevronRight"}
          aria-expanded={open}
          aria-label={(open ? "Hide details for " : "Show details for ") + row.title}
          onPress={() => {
            setOpen(!open);
            if (open) setLoaded(null);
          }}
        >
          {open ? "Hide details" : "Show details"}
        </Button>
      </div>
      {open &&
        (activity ? (
          renderActivity(activity, true)
        ) : loaded && "blocks" in loaded ? (
          <div className={stylex(styles.stack)}>
            {loaded.blocks.map((block, i) => (
              <div key={i}>{content(block, loaded, path)}</div>
            ))}
            {loaded.related.map((r) => (
              <div key={r.id + r.relationship + r.outgoing}>
                {relation(r.relationship, !!r.outgoing)} <strong>{r.title}</strong> · {r.id}
              </div>
            ))}
            <span className={stylex(styles.muted)}>Event {row.id}</span>
          </div>
        ) : error ? (
          <Section title="Activity unavailable" hasError collapsible defaultOpen>
            Reopen details to retry.
          </Section>
        ) : (
          <Shimmer width="100%" height={48} variant="block" />
        ))}
    </article>
  );
}

function ProjectFilter({ path }: { path: string }) {
  const [projects, setProjects] = useState<{ id: string; title: string }[] | null>();
  useEffect(() => {
    const controller = new AbortController();
    void fetchJson<{ id: string; title: string }[]>(buildUrl(path, { projects: "1" }), {
      signal: controller.signal,
    })
      .then((r) => {
        if (!controller.signal.aborted) setProjects(r.ok ? r.data : null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setProjects(null);
      });
    return () => controller.abort();
  }, [path]);
  if (projects === null) return <TextInput label="Project ID" name="projectId" />;
  return (
    <Select label="Project" name="projectId">
      <option value="">{projects ? "All projects" : "Loading…"}</option>
      {projects?.map((p) => (
        <option key={p.id} value={p.id}>
          {p.title}
        </option>
      ))}
    </Select>
  );
}

export function CustomerHistory({ empty, ...props }: Props) {
  const { detail } = props;
  const path = "/customers/" + detail.customer.id + "/history";
  // Keep the fields mounted after the first opening so collapsing them preserves the filter.
  const [expanded, setExpanded] = useState<boolean>();
  const [attachments, setAttachments] = useState(false);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    void fetchJson<Page>(buildUrl(path, { ...filters, cursor }), { signal: controller.signal })
      .then((r) => {
        if (controller.signal.aborted) return;
        const data = r.data;
        if (!r.ok || !data) setFailed(true);
        else
          setPage((old) =>
            cursor && old ? { ...data, items: [...old.items, ...data.items] } : data
          );
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [path, filters, cursor, retry]);

  function apply(values: Record<string, string>) {
    setPage(null);
    setCursor(null);
    setFilters(values);
  }

  return (
    <>
      <form
        className={stylex(styles.stack)}
        onSubmit={(e) => {
          e.preventDefault();
          const values: Record<string, string> = {};
          new FormData(e.currentTarget).forEach((v, key) => {
            if (typeof v === "string" && v.trim()) values[key] = v.trim();
          });
          if (attachments) values.attachments = "1";
          if (values.from)
            values.from = DateTime.fromISO(values.from, { zone: customerTimeZone })
              .toUTC()
              .toISO()!;
          if (values.before)
            values.before = DateTime.fromISO(values.before, { zone: customerTimeZone })
              .plus({ days: 1 })
              .toUTC()
              .toISO()!;
          apply(values);
        }}
        onReset={() => {
          setAttachments(false);
          apply({});
        }}
      >
        <div className={stylex(styles.row)}>
          <div className={stylex(styles.search)}>
            <TextInput
              type="search"
              placeholder="Search activity"
              name="search"
              aria-label="Search activity"
            />
          </div>
          <Button
            aria-expanded={!!expanded}
            type="button"
            icon="settings"
            onPress={() => setExpanded(!expanded)}
          >
            Filters
          </Button>
          <Button type="submit">{expanded ? "Apply" : "Search"}</Button>
          {(expanded || Object.keys(filters).length > 0) && (
            <Button type="reset" variant="ghost">
              Clear
            </Button>
          )}
        </div>
        {expanded !== undefined && (
          <div hidden={!expanded}>
            <div className={stylex(styles.fields)}>
              {(["source", "category", "type"] as const).map((key) => (
                <div key={key}>
                  <TextInput
                    name={key}
                    list={"history-" + key}
                    label={
                      key === "source" ? "Source" : key === "category" ? "Category" : "Event type"
                    }
                  />
                  <datalist id={"history-" + key}>
                    {Array.from(new Set(page?.items.map((i) => i[key]).filter(Boolean))).map(
                      (v) => v && <option key={v} value={v} />
                    )}
                  </datalist>
                </div>
              ))}
              <TextInput label="From" type="date" name="from" />
              <TextInput label="Through" type="date" name="before" />
              <Select label="Contact" name="contactId">
                <option value="">All contacts</option>
                {detail.contacts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.display_name}
                  </option>
                ))}
              </Select>
              <ProjectFilter path={path} />
              <Switch label="Has attachments" selected={attachments} onChange={setAttachments} />
            </div>
          </div>
        )}
      </form>
      {failed && (
        <Section title="Could not load activity" hasError collapsible defaultOpen>
          <Button onPress={() => setRetry((v) => v + 1)}>Try again</Button>
        </Section>
      )}
      {page?.items.map((row) => (
        <HistoryItem key={row.kind + row.id} row={row} path={path} {...props} />
      ))}
      {loading ? (
        <Shimmer width="100%" height={96} variant="block" />
      ) : !failed && !page?.items.length ? (
        empty
      ) : null}
      {page?.nextCursor && !failed && (
        <Button busy={loading} onPress={() => setCursor(page.nextCursor)}>
          Load older activity
        </Button>
      )}
    </>
  );
}
