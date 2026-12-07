import { WorkspacePage } from "~/components/WorkspacePage";
import { useEffect, useRef, useState } from "react";
import { Button, DataTable, Dialog, Panel, Select, Status, type TableQuery } from "@from-trees/ui";
import { buildUrl, fetchJson } from "../../lib/api";
import stylex from "~/lib/stylex";
import { styles } from "./styles";
import { CostReport } from "./CostReport";
import { SketchupExport } from "./SketchupExport";

type Plan = {
  width: number;
  depth: number;
  outline?: { x: number; z: number }[];
  elements: {
    x: number;
    z: number;
    width: number;
    depth: number;
    rotation: number;
    kind: string;
    material: string;
  }[];
};
type Design = { slug: string; updated_at: string; revision: number; preview: Plan | null };
type Lead = {
  request_id: string;
  sender_name: string;
  sender_email: string;
  sender_phone: string | null;
  room_slug: string;
  consent_at: string;
  lead_source: string;
};
type Report = {
  start: string;
  end: string;
  trackingStartedAt: string | null;
  totals: {
    visits: number;
    designs: number;
    shares: number;
    emails: number;
    prices: number;
    leads: number;
    leadSubmissions: number;
    convertedVisits: number;
  };
  daily: { date: string; visits: number }[];
  sources: {
    source: string;
    medium: string;
    campaign: string;
    visits: number;
    shares: number;
    convertedVisits: number;
  }[];
  designs: Design[];
  leads: Lead[];
  hasMoreDesigns: boolean;
  hasMoreLeads: boolean;
};
const date = (value: string) =>
  new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
const number = (value: number) => value.toLocaleString();
function PlanPreview({
  plan,
  label,
  expanded = false,
}: {
  plan: Plan | null;
  label: string;
  expanded?: boolean;
}) {
  if (!plan) return <div className={stylex(styles.planEmpty)}>Preview unavailable</div>;
  return (
    <svg
      className={stylex(styles.plan, expanded && styles.dialogPlan)}
      viewBox={`-12 -12 ${plan.width + 24} ${plan.depth + 24}`}
      role="img"
      aria-label={label}
    >
      {plan.outline ? (
        <polygon
          points={plan.outline.map((p) => `${p.x},${p.z}`).join(" ")}
          fill="#f6f1e8"
          stroke="#706a5e"
          strokeWidth="2"
        />
      ) : (
        <rect
          width={plan.width}
          height={plan.depth}
          fill="#f6f1e8"
          stroke="#706a5e"
          strokeWidth="2"
        />
      )}
      {plan.elements.map((element, index) => (
        <rect
          key={index}
          x={element.x - element.width / 2}
          y={element.z - element.depth / 2}
          width={element.width}
          height={element.depth}
          transform={`rotate(${-element.rotation} ${element.x} ${element.z})`}
          fill={
            element.kind === "appliance"
              ? "#b6bdbc"
              : element.kind === "wall-cabinet"
                ? "#e1d2b8"
                : "#bda37b"
          }
          fillOpacity={element.kind === "wall-cabinet" ? 0.65 : 1}
          stroke="#6d604b"
          strokeWidth="0.8"
        />
      ))}
    </svg>
  );
}
export function ConfiguratorPanel({ canViewCostReport }: { canViewCostReport: boolean }) {
  const [days, setDays] = useState(30);
  const [page, setPage] = useState(0);
  const [reload, setReload] = useState(0);
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Design | null>(null);
  const [designError, setDesignError] = useState("");
  const [designLoading, setDesignLoading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [sourceQuery, setSourceQuery] = useState<TableQuery>({
    search: "",
    filters: {},
    sort: null,
    page: 1,
    pageSize: 50,
  });
  const [leadQuery, setLeadQuery] = useState<TableQuery>({
    search: "",
    filters: {},
    sort: null,
    page: 1,
    pageSize: 50,
  });
  const detailRequest = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setReport(null);
    void fetchJson<Report & { error?: string }>(buildUrl("/configurator", { days, page }), {
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (!result.ok || !result.data)
          throw new Error(
            result.data?.error === "configurator_not_connected"
              ? "The configurator connection hasn’t been set up yet. Once connected, saved designs and consenting leads will appear here."
              : "The configurator report couldn’t be loaded. Please try again."
          );
        setReport(result.data);
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : "Unable to load report.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [days, page, reload]);
  const inspect = async (slug: string, design?: Design) => {
    const request = ++detailRequest.current;
    setSelected(design || null);
    setDesignError("");
    setDesignLoading(!design);
    setDialogOpen(true);
    if (design) return;
    try {
      const result = await fetchJson<Design>(buildUrl("/configurator/design", { slug }));
      if (!result.ok || !result.data) throw new Error("This design couldn’t be loaded.");
      if (request === detailRequest.current) setSelected(result.data);
    } catch {
      if (request === detailRequest.current)
        setDesignError("This design couldn’t be loaded. Close this window and try again.");
    } finally {
      if (request === detailRequest.current) setDesignLoading(false);
    }
  };
  const sources = (report?.sources ?? []).filter((source) =>
    `${source.source} ${source.medium} ${source.campaign}`
      .toLowerCase()
      .includes(sourceQuery.search.trim().toLowerCase())
  );
  const leads = (report?.leads ?? []).filter((lead) =>
    `${lead.sender_name} ${lead.sender_email} ${lead.sender_phone ?? ""} ${lead.lead_source}`
      .toLowerCase()
      .includes(leadQuery.search.trim().toLowerCase())
  );
  const totals = report?.totals;
  const conversion = totals?.visits
    ? `${((100 * totals.convertedVisits) / totals.visits).toFixed(1)}%`
    : "—";
  const maxVisits = Math.max(1, ...(report?.daily.map((day) => day.visits) || []));
  return (
    <WorkspacePage
      label="Storefront"
      title="Cabinet configurator"
      metadata="See what people are designing—and what brings them here."
      headerControls={
        <>
          <Select
            label="Period"
            value={days}
            onChange={(event) => {
              setDays(Number(event.target.value));
              setPage(0);
            }}
          >
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </Select>
          <Button onPress={() => setReload((value) => value + 1)} isDisabled={loading}>
            Refresh
          </Button>
        </>
      }
    >
      {loading && <Status>Loading configurator activity…</Status>}
      {error && (
        <Panel title="Report unavailable">
          <Status tone="danger">{error}</Status>
          <Button onPress={() => setReload((value) => value + 1)}>Try again</Button>
        </Panel>
      )}
      {report && totals && (
        <>
          <div className={stylex(styles.metrics)}>
            {[
              ["Visits", number(totals.visits), "Tracked sessions"],
              ["Designs created", number(totals.designs), "New saved rooms, including copies"],
              [
                "Shares",
                number(totals.shares),
                `${number(totals.emails)} emails accepted by provider*`,
              ],
              ["Price requests", number(totals.prices), "Successfully prepared estimates"],
              [
                "Leads",
                number(totals.leads),
                `${number(totals.leadSubmissions)} consenting submissions`,
              ],
              ["Visit → lead", conversion, "Tracked visits with a consenting lead"],
            ].map(([label, value, note]) => (
              <Panel key={label} title={label}>
                <strong className={stylex(styles.metricValue)}>{value}</strong>
                <p className={stylex(styles.metricNote)}>{note}</p>
              </Panel>
            ))}
          </div>
          <p className={stylex(styles.coverage)}>
            {report.trackingStartedAt
              ? `Visit, new-design, and email acceptance tracking began ${date(report.trackingStartedAt)}. `
              : "Visit tracking coverage is unavailable. "}
            Visits represent sessions, not unique people. Earlier shares, price requests, and leads
            are included when available. *Email acceptance does not confirm inbox delivery.
          </p>
          <div className={stylex(styles.grid)}>
            <Panel title="Visits over time">
              <p>Daily · UTC</p>
              {totals.visits === 0 ? (
                <p className={stylex(styles.empty)}>No tracked visits in this period.</p>
              ) : (
                <div
                  className={stylex(styles.chart)}
                  role="img"
                  aria-label={`${number(totals.visits)} visits over the last ${days} days`}
                >
                  {Array.from({ length: days + 1 }, (_, index) => {
                    const key = new Date(new Date(report.start).getTime() + index * 86400000)
                      .toISOString()
                      .slice(0, 10);
                    const count = report.daily.find((day) => day.date === key)?.visits || 0;
                    return (
                      <div key={key} className={stylex(styles.barColumn)}>
                        <div
                          className={stylex(styles.bar)}
                          style={{ height: `${(count / maxVisits) * 100}%` }}
                          title={`${key}: ${count} visits`}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
              <div className={stylex(styles.chartLabels)}>
                <span className={stylex(styles.cardMeta)}>{date(report.start)}</span>
                <span className={stylex(styles.cardMeta)}>{date(report.end)}</span>
              </div>
            </Panel>
            <Panel title="Traffic sources">
              <p>Top 50 · tracked visits</p>
              <DataTable
                label="Traffic source records"
                query={sourceQuery}
                onQueryChange={setSourceQuery}
                page={{
                  query: sourceQuery,
                  items: sources.slice(
                    (sourceQuery.page - 1) * sourceQuery.pageSize,
                    sourceQuery.page * sourceQuery.pageSize
                  ),
                  total: sources.length,
                }}
                getRowId={(source) =>
                  JSON.stringify([source.source, source.medium, source.campaign])
                }
                getRowLabel={(source) => source.source}
                columns={[
                  {
                    id: "source",
                    label: "Source / campaign",
                    kind: "text",
                    value: (source) => source.source,
                    metadata: (source) =>
                      [source.medium, source.campaign].filter(Boolean).join(" · "),
                  },
                  {
                    id: "visits",
                    label: "Visits",
                    kind: "number",
                    value: (source) => source.visits,
                  },
                  {
                    id: "shares",
                    label: "Shares",
                    kind: "number",
                    value: (source) => source.shares,
                  },
                  {
                    id: "leads",
                    label: "Lead visits",
                    kind: "number",
                    value: (source) => source.convertedVisits,
                  },
                ]}
              />
              {!report.sources.length && (
                <p className={stylex(styles.empty)}>
                  Traffic sources will appear as tracked visits arrive.
                </p>
              )}
              <p className={stylex(styles.footnote)}>
                Source is the first referrer or campaign tag seen in that browser-tab session.
                Untagged and untracked activity cannot be attributed.
              </p>
            </Panel>
          </div>
          <Panel title="Recent designs">
            <p>{`Rooms updated during this period. Share snapshots are excluded. Page ${page + 1}`}</p>
            <div className={stylex(styles.designs)}>
              {report.designs.map((design) => (
                <Panel key={design.slug} title={`Design ${design.slug.slice(0, 8)}`}>
                  <Button onPress={() => void inspect(design.slug, design)}>View design</Button>
                  <PlanPreview
                    plan={design.preview}
                    label={`Plan of design ${design.slug.slice(0, 8)}`}
                  />
                  <div className={stylex(styles.designInfo)}>
                    <strong className={stylex(styles.designTitle)}>
                      Design {design.slug.slice(0, 8)}
                    </strong>
                    <span className={stylex(styles.designMeta)}>
                      {design.preview?.elements.length ?? "—"} elements · Updated{" "}
                      {date(design.updated_at)}
                    </span>
                  </div>
                </Panel>
              ))}
            </div>
            {!report.designs.length && (
              <p className={stylex(styles.empty)}>
                No designs on this page for the selected period.
              </p>
            )}
          </Panel>
          <Panel title="Consenting leads">
            <p>{`People who asked to be contacted. Share recipients are never included. Page ${page + 1}`}</p>
            <DataTable
              label="Lead records"
              query={leadQuery}
              onQueryChange={setLeadQuery}
              page={{
                query: leadQuery,
                items: leads.slice(
                  (leadQuery.page - 1) * leadQuery.pageSize,
                  leadQuery.page * leadQuery.pageSize
                ),
                total: leads.length,
              }}
              getRowId={(lead) => lead.request_id}
              getRowLabel={(lead) => lead.sender_name}
              columns={[
                {
                  id: "contact",
                  label: "Contact",
                  kind: "text",
                  value: (lead) => lead.sender_name,
                  metadata: (lead) => lead.sender_email,
                },
                { id: "phone", label: "Phone", kind: "text", value: (lead) => lead.sender_phone },
                {
                  id: "source",
                  label: "Created through",
                  kind: "text",
                  value: (lead) => (lead.lead_source === "price" ? "Price request" : "Share"),
                },
                {
                  id: "received",
                  label: "Received",
                  kind: "date",
                  value: (lead) => lead.consent_at,
                },
                {
                  id: "design",
                  label: "Design",
                  kind: "action",
                  value: (lead) => ({
                    label: "View design",
                    icon: "view",
                    onAction: () => void inspect(lead.room_slug),
                  }),
                },
              ]}
            />
            {!report.leads.length && (
              <Status>No consenting leads on this page for the selected period.</Status>
            )}
          </Panel>
          <footer className={stylex(styles.pagination)}>
            <Button isDisabled={page === 0} onPress={() => setPage((value) => value - 1)}>
              Previous page
            </Button>
            <span className={stylex(styles.cardMeta, styles.paginationMeta)}>
              Designs and leads · Page {page + 1}
            </span>
            <Button
              isDisabled={!report.hasMoreDesigns && !report.hasMoreLeads}
              onPress={() => setPage((value) => value + 1)}
            >
              Next page
            </Button>
          </footer>
        </>
      )}
      <Dialog
        title="Design preview"
        size="workflow"
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) detailRequest.current++;
        }}
      >
        {designLoading && <Status>Loading design…</Status>}
        {designError && <Status tone="danger">{designError}</Status>}
        {selected && (
          <>
            <PlanPreview plan={selected.preview} expanded label="Cabinet design floor plan" />
            <p className={stylex(styles.intro)}>
              Design {selected.slug.slice(0, 8)} · Revision {selected.revision} · Updated{" "}
              {date(selected.updated_at)}
            </p>
            <p className={stylex(styles.intro)}>
              {selected.preview
                ? `${selected.preview.width}″ × ${selected.preview.depth}″ · ${selected.preview.elements.length} elements`
                : "Preview unavailable"}
            </p>
            <a
              className={stylex(styles.button, styles.controlButton, styles.focus)}
              href={`https://from-trees.com/cabinet-configurator?design=${encodeURIComponent(selected.slug)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open on from-trees.com
            </a>
            <p className={stylex(styles.footnote)}>
              Opens a copy of this saved configuration for editing.
            </p>
            {canViewCostReport && (
              <CostReport
                key={`cost:${selected.slug}:${selected.revision}`}
                slug={selected.slug}
                revision={selected.revision}
              />
            )}
            <SketchupExport
              key={`${selected.slug}:${selected.revision}`}
              slug={selected.slug}
              revision={selected.revision}
            />
            <p className={stylex(styles.footnote)}>
              Read-only plan of the saved design. Upper cabinets appear lighter.
            </p>
          </>
        )}
      </Dialog>
    </WorkspacePage>
  );
}
