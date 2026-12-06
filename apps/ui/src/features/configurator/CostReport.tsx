import { Button, DataTable, Panel, Status, type TableQuery } from "@from-trees/ui";
import { useEffect, useRef, useState } from "react";
import { buildUrl, fetchJson } from "../../lib/api";
import stylex from "~/lib/stylex";
import { styles } from "./styles";
type Totals = { cost: number; price: number; profit: number; profitMargin: number | null };
type Bundle = {
  filename: string;
  csv: string;
  ratesUpdatedAt: string;
  error?: string;
  report: { totals: Totals; cabinets: (Totals & { id: string; kind: string })[] };
};
const money = (value: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const margin = (value: number | null) => (value === null ? "—" : `${(value * 100).toFixed(2)}%`);
export function CostReport({ slug, revision }: { slug: string; revision: number }) {
  const [query, setQuery] = useState<TableQuery>({
    search: "",
    filters: {},
    sort: null,
    page: 1,
    pageSize: 25,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const download = async () => {
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    setError("");
    setBundle(null);
    try {
      const result = await fetchJson<Bundle>(
        buildUrl("/configurator/cost-report", { slug, revision }),
        { signal: current.signal }
      );
      if (current.signal.aborted) return;
      if (!result.ok || !result.data)
        throw new Error(
          result.data?.error === "design_revision_changed"
            ? "This design has changed. Refresh the configurator view and reopen it before downloading."
            : "The cost / price report is unavailable. Check the pricing configuration or try again."
        );
      const data = result.data;
      const url = URL.createObjectURL(new Blob([data.csv], { type: "text/csv;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = data.filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setBundle(data);
    } catch (err) {
      if (!current.signal.aborted)
        setError(err instanceof Error ? err.message : "Unable to download report.");
    } finally {
      if (!current.signal.aborted) setBusy(false);
    }
  };
  return (
    <Panel title="Cost / price report">
      <p className={stylex(styles.footnote)}>
        Internal estimate in USD using current rates. Includes selected option costs, cabinet
        prices, costs, profit and profit margin. Shared material purchases and overhead are
        allocated; exclusions and assumptions are included in the CSV.
      </p>
      <Button isDisabled={busy} onPress={() => void download()}>
        {busy ? "Preparing report…" : "Download cost / price report (CSV)"}
      </Button>
      {error && <Status tone="danger">{error}</Status>}
      {bundle && (
        <>
          <Status tone="success">
            Report downloaded · Rates updated {new Date(bundle.ratesUpdatedAt).toLocaleString()}
          </Status>
          <DataTable
            label="Cabinet costs"
            query={query}
            onQueryChange={setQuery}
            page={{
              query,
              total: bundle.report.cabinets.filter((cabinet) =>
                `${cabinet.kind} ${cabinet.id}`
                  .toLowerCase()
                  .includes(query.search.trim().toLowerCase())
              ).length,
              items: bundle.report.cabinets
                .filter((cabinet) =>
                  `${cabinet.kind} ${cabinet.id}`
                    .toLowerCase()
                    .includes(query.search.trim().toLowerCase())
                )
                .slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
            }}
            getRowId={(cabinet) => cabinet.id}
            getRowLabel={(cabinet) => `${cabinet.kind} ${cabinet.id}`}
            columns={[
              {
                id: "cabinet",
                label: "Cabinet",
                kind: "text",
                value: (cabinet) => `${cabinet.kind} · ${cabinet.id}`,
              },
              {
                id: "cost",
                label: "Cost",
                kind: "money",
                currency: "USD",
                value: (cabinet) => cabinet.cost,
              },
              {
                id: "price",
                label: "Price",
                kind: "money",
                currency: "USD",
                value: (cabinet) => cabinet.price,
              },
              {
                id: "profit",
                label: "Profit",
                kind: "money",
                currency: "USD",
                value: (cabinet) => cabinet.profit,
              },
              {
                id: "margin",
                label: "Profit margin",
                kind: "text",
                value: (cabinet) => margin(cabinet.profitMargin),
              },
            ]}
          />
          <Panel title="Project total">
            <dl>
              <dt>Cost</dt>
              <dd>{money(bundle.report.totals.cost)}</dd>
              <dt>Price</dt>
              <dd>{money(bundle.report.totals.price)}</dd>
              <dt>Profit</dt>
              <dd>{money(bundle.report.totals.profit)}</dd>
              <dt>Profit margin</dt>
              <dd>{margin(bundle.report.totals.profitMargin)}</dd>
            </dl>
          </Panel>
        </>
      )}
    </Panel>
  );
}
