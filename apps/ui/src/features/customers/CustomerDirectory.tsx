import {
  Button,
  DataTable,
  tableQueryKey,
  type TableColumn,
  type TableFilter,
  type TableQuery,
} from "@from-trees/ui";
import { space } from "@from-trees/ui/tokens.stylex";
import stylex from "~/lib/stylex";
import type { CustomerPage, CustomerSummary } from "./api";
import { formatPhoneNumber } from "../../lib/formatPhoneNumber";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const date = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "America/Los_Angeles",
  timeZoneName: "short",
});

export const customerStatusFilter = {
  id: "status",
  label: "Status",
  operators: ["in"],
  options: [
    { value: "lead", label: "Lead" },
    { value: "active", label: "Active" },
    { value: "completed", label: "Completed" },
    { value: "archived", label: "Archived" },
  ],
} satisfies TableFilter;

export function customerStatuses(query: TableQuery): string[] {
  const filter = query.filters.status;
  return filter?.operator === "in" ? filter.value : [];
}

const firstResponseLabel = "Needs first response";
const styles = stylex.create({
  filterRow: { marginBottom: space.md },
});

export function customerFirstResponseFilter(query: TableQuery): "1" | undefined {
  const filter = query.filters.needsFirstResponse;
  return filter?.operator === "eq" && filter.value === "1" ? "1" : undefined;
}

const statusLabels = new Map(
  customerStatusFilter.options.map(({ value, label }) => [value, label])
);

const columns = [
  {
    id: "name",
    label: "Customer",
    kind: "text",
    value: (row) => row.display_name,
    metadata: (row) => (row.company_name === row.display_name ? null : row.company_name),
  },
  {
    id: "primary_contact",
    label: "Primary contact",
    kind: "text",
    value: (row) => row.primary_contact,
    metadata: (row) => row.email || formatPhoneNumber(row.phone) || null,
  },
  {
    id: "status",
    label: "Status",
    kind: "status",
    value: (row) => ({
      label: statusLabels.get(row.status) ?? row.status,
      tone: row.status === "active" ? "success" : row.status === "lead" ? "warning" : "neutral",
    }),
  },
  {
    id: "first_response",
    label: firstResponseLabel,
    kind: "text",
    value: (row) => (row.needs_first_response ? "Yes" : "No"),
  },
  {
    id: "inquiry_or_created",
    label: "Inquiry / created",
    kind: "date",
    value: (row) => row.inquiry_or_created_at,
  },
  {
    id: "last_note",
    label: "Last note",
    kind: "date",
    value: (row) => row.last_note_at,
  },
  {
    id: "next_follow_up",
    label: "Next follow-up",
    kind: "text",
    value: (row) => (row.next_follow_up_at ? date.format(new Date(row.next_follow_up_at)) : null),
    metadata: (row) =>
      row.follow_up_urgency === "overdue"
        ? "Overdue"
        : row.follow_up_urgency === "due_today"
          ? "Due today"
          : null,
  },
  {
    id: "quickbooks",
    label: "QuickBooks",
    kind: "status",
    value: (row) => {
      const label = (
        {
          linked: "Linked",
          not_linked: "Unlinked",
          pending_push: "Pending push",
          pending_refresh: "Pending refresh",
          conflict: "Conflict",
          error: "Error",
        } as Record<string, string>
      )[row.quickbooks_sync_status];
      return {
        label: label ?? row.quickbooks_sync_status,
        tone:
          row.quickbooks_sync_status === "error"
            ? "danger"
            : row.quickbooks_sync_status === "conflict"
              ? "warning"
              : "neutral",
      };
    },
  },
  {
    id: "qualification",
    label: "Qualification",
    kind: "status",
    value: (row) => {
      const classification = row.qualification_classification;
      if (!classification) return null;
      const label = { qualified: "Qualified", not_qualified: "Unqualified", unclear: "Unclear" }[
        classification
      ];
      return { label, tone: classification === "qualified" ? "success" : "warning" };
    },
  },
  {
    id: "work",
    label: "Work",
    kind: "text",
    value: (row) =>
      `${row.open_estimate_count} open ${row.open_estimate_count === 1 ? "estimate" : "estimates"}`,
    metadata: (row) =>
      `${money.format(row.open_invoice_balance || 0)} due · ${money.format((row.non_lost_opportunity_total_cents || 0) / 100)} opportunities`,
  },
] satisfies TableColumn<CustomerSummary>[];

const sortableColumns: TableColumn<CustomerSummary>[] = columns.map((column) => ({
  ...column,
  sortable: true,
}));

const defaultSort = { key: "next_follow_up", direction: "ascending" } as const;

export function customerTableSort(value: string | null): NonNullable<TableQuery["sort"]> {
  const separator = value?.lastIndexOf("_") ?? -1;
  const key = value?.slice(0, separator);
  const direction = value?.slice(separator + 1);
  return key &&
    columns.some((column) => column.id === key) &&
    (direction === "asc" || direction === "desc")
    ? { key, direction: direction === "asc" ? "ascending" : "descending" }
    : defaultSort;
}

export function customerSortParam(sort: TableQuery["sort"]) {
  const { key, direction } = sort ?? defaultSort;
  return `${key}_${direction === "ascending" ? "asc" : "desc"}`;
}

export function CustomerDirectory({
  query,
  page,
  loading,
  error,
  onChange,
  onRetry,
  onOpen,
}: {
  query: TableQuery;
  page: (CustomerPage & { query: TableQuery }) | null;
  loading: boolean;
  error: string | undefined;
  onChange: (query: TableQuery) => void;
  onRetry: () => void;
  onOpen: (row: CustomerSummary, mode?: "activity" | "qualification") => void;
}) {
  const needsFirstResponse = customerFirstResponseFilter(query) === "1";

  function toggleFirstResponse() {
    const filters = { ...query.filters };
    if (needsFirstResponse) delete filters.needsFirstResponse;
    else filters.needsFirstResponse = { operator: "eq", value: "1" };
    onChange({ ...query, filters, page: 1 });
  }

  return (
    <>
      <div className={stylex(styles.filterRow)}>
        <Button
          aria-pressed={needsFirstResponse}
          variant={needsFirstResponse ? "primary" : "secondary"}
          onPress={toggleFirstResponse}
        >
          {firstResponseLabel}
        </Button>
      </div>
      <DataTable
        label="customers"
        columns={sortableColumns}
        timeZone="America/Los_Angeles"
        query={query}
        onQueryChange={onChange}
        page={page}
        loading={loading}
        error={error}
        onRetry={onRetry}
        filters={[customerStatusFilter]}
        getRowId={(row) => row.id}
        getRowLabel={(row) => row.display_name}
        onOpenRow={onOpen}
        rowActions={(row) => [
          { id: "open", label: "View customer", icon: "view", onAction: () => onOpen(row) },
          {
            id: "activity",
            label: "Activity / Notes",
            icon: "history",
            onAction: () => onOpen(row, "activity"),
          },
          {
            id: "qualification",
            label: "Review qualification",
            icon: "check",
            onAction: () => onOpen(row, "qualification"),
          },
        ]}
      />
      {page && tableQueryKey(page.query) === tableQueryKey(query) && !loading && !error && (
        <p aria-live="polite">
          {page.totalContacts} {page.totalContacts === 1 ? "matching contact" : "matching contacts"}
        </p>
      )}
    </>
  );
}
