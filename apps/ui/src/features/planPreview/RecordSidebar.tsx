"use client";

import { useEffect, useRef, useState } from "react";
import { Button, DataTable, Panel, type TableColumn, type TableQuery } from "@from-trees/ui";
import { listCommercialRecords } from "../api/commercialRecords";
import type { CommercialRecordListItem } from "../api/commercialRecords";

type RecordSidebarProps = {
  selectedUri: string;
  onSelect: (uri: string) => void;
};

export function RecordSidebar({ selectedUri, onSelect }: RecordSidebarProps): JSX.Element {
  const [records, setRecords] = useState<CommercialRecordListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState<TableQuery>({
    search: "",
    filters: {},
    sort: null,
    page: 1,
    pageSize: 10,
  });
  const [error, setError] = useState<string | null>(null);
  const latestRequest = useRef(0);

  useEffect(() => {
    const handle = setTimeout(() => {
      void fetchRecords(query.search);
    }, 300);
    return () => {
      clearTimeout(handle);
      latestRequest.current += 1;
    };
  }, [query.search]);

  async function fetchRecords(search: string): Promise<void> {
    const request = ++latestRequest.current;
    setLoading(true);
    setError(null);
    try {
      const result = await listCommercialRecords({
        limit: 50,
        offset: 0,
        query: search || undefined,
      });
      if (request !== latestRequest.current) return;
      if (!result.ok) {
        const apiError =
          result.data && typeof result.data === "object"
            ? (result.data as { error?: string }).error
            : undefined;
        setError(
          apiError === "commercial_schema_not_installed"
            ? "Commercial schema is not installed in this environment yet."
            : result.text || "Failed to load commercial records."
        );
        setRecords([]);
      } else {
        setRecords(result.data?.records ?? []);
      }
    } catch (cause) {
      if (request === latestRequest.current) {
        setError(cause instanceof Error ? cause.message : "Failed to load commercial records.");
        setRecords([]);
      }
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }

  const columns: TableColumn<CommercialRecordListItem>[] = [
    {
      id: "uri",
      label: "Record",
      kind: "text",
      value: (record) => record.uri,
      metadata: (record) =>
        `${record.source}/${record.kind}${record.uri === selectedUri ? " · Selected" : ""}`,
    },
    { id: "customer", label: "Customer", kind: "text", value: (record) => record.customer_display },
    { id: "seen", label: "Last seen", kind: "date", value: (record) => record.last_seen_at },
  ];

  return (
    <Panel
      title="Commercial records"
      actions={
        <Button onPress={() => fetchRecords(query.search)} isDisabled={loading}>
          Refresh
        </Button>
      }
    >
      <DataTable
        label="Commercial record directory"
        columns={columns}
        query={query}
        onQueryChange={setQuery}
        page={{
          query,
          items: records.slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
          total: records.length,
        }}
        getRowId={(record) => record.uri}
        getRowLabel={(record) => record.uri}
        onOpenRow={(record) => onSelect(record.uri)}
        loading={loading}
        error={error ?? undefined}
        onRetry={() => {
          void fetchRecords(query.search);
        }}
      />
    </Panel>
  );
}
