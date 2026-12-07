"use client";

import { WorkspacePage } from "~/components/WorkspacePage";
import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import stylex from "~/lib/stylex";
import {
  Button,
  DataTable,
  Panel,
  Select,
  SegmentedControl,
  Status,
  TextInput,
  type TableColumn,
  type TableQuery,
} from "@from-trees/ui";
import { buildUrl, fetchJson } from "../../lib/api";
import { PayloadEditor } from "./PayloadEditor";
import { ScenarioDetails } from "./ScenarioDetails";
import { ScenarioPicker } from "./ScenarioPicker";
import { DEFAULT_SCENARIOS, buildIdempotencyVariant } from "./scenarios";

type IdStrategy = "increment" | "random" | "fixed" | "timestamped";

type DemoState = {
  selectedScenarioId: string;
  counters: Record<string, number>;
  payloadOverrides: Record<string, string>;
  variantByScenario: Record<string, "off" | "on">;
  baseExternalId: string;
  idStrategy: IdStrategy;
  repeatCount: number;
  delayMs: number;
};

type DemoLogEntry = {
  id: string;
  time: string;
  scenarioId: string;
  scenarioName: string;
  externalId: string;
  status: number | null;
  idempotencyKey: string | null;
  error: string | null;
};

const logColumns: TableColumn<DemoLogEntry>[] = [
  { id: "time", label: "Time", kind: "text", value: (entry) => entry.time },
  { id: "scenario", label: "Scenario", kind: "text", value: (entry) => entry.scenarioName },
  { id: "external", label: "External ID", kind: "text", value: (entry) => entry.externalId },
  { id: "status", label: "Status", kind: "number", value: (entry) => entry.status },
  { id: "key", label: "Idempotency key", kind: "text", value: (entry) => entry.idempotencyKey },
  { id: "error", label: "Error", kind: "text", value: (entry) => entry.error },
];

const DEFAULT_STATE: DemoState = {
  selectedScenarioId: DEFAULT_SCENARIOS[0]?.id ?? "",
  counters: {},
  payloadOverrides: {},
  variantByScenario: {},
  baseExternalId: DEFAULT_SCENARIOS[0]?.defaultRequest.baseExternalId ?? "",
  idStrategy: "increment",
  repeatCount: 3,
  delayMs: 300,
};

const styles = stylex.create({
  panel: {
    display: "flex",
    flexDirection: "column",
    gap: "16px",
  },
  controls: {
    display: "flex",
    flexWrap: "wrap",
    gap: "12px",
    alignItems: "center",
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    alignItems: "center",
  },
  formGrid: {
    display: "grid",
    gap: "12px",
  },
});

export function DemoPanel(): JSX.Element {
  const [state, setState] = useState<DemoState>(DEFAULT_STATE);
  const [query, setQuery] = useState<TableQuery>({
    search: "",
    filters: {},
    sort: null,
    page: 1,
    pageSize: 10,
  });
  const [logs, setLogs] = useState<DemoLogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const stopRef = useRef(false);
  const navigate = useNavigate();

  const scenario = useMemo(() => {
    return (
      DEFAULT_SCENARIOS.find((item) => item.id === state.selectedScenarioId) ?? DEFAULT_SCENARIOS[0]
    );
  }, [state.selectedScenarioId]);

  const payloadText = useMemo(() => {
    const override = state.payloadOverrides[scenario.id];
    if (override !== undefined) return override;
    return JSON.stringify(scenario.defaultRequest.payload, null, 2);
  }, [scenario, state.payloadOverrides]);

  const payloadError = useMemo(() => {
    try {
      JSON.parse(payloadText);
      return null;
    } catch {
      return "Payload JSON must be valid.";
    }
  }, [payloadText]);

  function updateState(patch: Partial<DemoState>) {
    setState((prev) => ({ ...prev, ...patch }));
  }

  function handleScenarioSelect(id: string) {
    const selected = DEFAULT_SCENARIOS.find((item) => item.id === id);
    if (!selected) return;
    updateState({
      selectedScenarioId: id,
      baseExternalId: selected.defaultRequest.baseExternalId,
      idStrategy: selected.supports.idStrategies.includes(state.idStrategy)
        ? state.idStrategy
        : (selected.supports.idStrategies[0] ?? "fixed"),
    });
  }

  function handleLoadScenario() {
    updateState({
      baseExternalId: scenario.defaultRequest.baseExternalId,
      payloadOverrides: {
        ...state.payloadOverrides,
        [scenario.id]: JSON.stringify(scenario.defaultRequest.payload, null, 2),
      },
    });
  }

  function handleResetScenario() {
    const nextOverrides = { ...state.payloadOverrides };
    delete nextOverrides[scenario.id];
    updateState({
      payloadOverrides: nextOverrides,
      baseExternalId: scenario.defaultRequest.baseExternalId,
      idStrategy: scenario.supports.idStrategies[0] ?? "fixed",
    });
  }

  function setPayloadOverride(value: string) {
    updateState({
      payloadOverrides: { ...state.payloadOverrides, [scenario.id]: value },
    });
  }

  function updateCounter(nextValue: number) {
    updateState({
      counters: { ...state.counters, [scenario.id]: nextValue },
    });
  }

  function updateVariant(nextValue: "off" | "on") {
    updateState({
      variantByScenario: { ...state.variantByScenario, [scenario.id]: nextValue },
    });
  }

  function addLog(entry: DemoLogEntry) {
    setLogs((prev) => [entry, ...prev].slice(0, 50));
  }

  function buildExternalId(counter: number) {
    switch (state.idStrategy) {
      case "increment":
        return `${state.baseExternalId}-${counter + 1}`;
      case "random":
        return `${state.baseExternalId}-${Math.random().toString(36).slice(2, 8)}`;
      case "timestamped":
        return `${state.baseExternalId}-${Date.now()}`;
      case "fixed":
      default:
        return state.baseExternalId;
    }
  }

  function buildPayload(externalId: string, nowIso: string) {
    if (scenario.id === "idempotency-variant") {
      const variant = state.variantByScenario[scenario.id] ?? "off";
      return buildIdempotencyVariant(externalId, variant);
    }
    if (scenario.buildRequest) {
      return scenario.buildRequest({ externalId, nowIso }).payload;
    }
    try {
      return JSON.parse(payloadText) as Record<string, unknown>;
    } catch {
      return scenario.defaultRequest.payload;
    }
  }

  async function sendOnce(count: number) {
    if (payloadError) {
      setError("Fix payload JSON before sending.");
      return;
    }
    setError(null);
    setSending(true);
    stopRef.current = false;

    let counter = state.counters[scenario.id] ?? 0;

    for (let index = 0; index < count; index += 1) {
      if (stopRef.current) break;
      const nowIso = new Date().toISOString();
      const externalId = buildExternalId(counter);
      const payload = buildPayload(externalId, nowIso);

      const result = await fetchJson(buildUrl("/events/test"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: scenario.defaultRequest.source,
          type: scenario.defaultRequest.type,
          externalId,
          payload,
        }),
      });

      const idempotencyKey =
        result.data && typeof result.data === "object"
          ? (result.data as { idempotencyKey?: string; idempotency_key?: string }).idempotencyKey ||
            (result.data as { idempotencyKey?: string; idempotency_key?: string })
              .idempotency_key ||
            null
          : null;

      addLog({
        id: `${scenario.id}-${Date.now()}-${index}`,
        time: nowIso,
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        externalId,
        status: result.status,
        idempotencyKey,
        error: result.ok ? null : result.text || "Request failed.",
      });

      if (state.idStrategy === "increment") {
        counter += 1;
        updateCounter(counter);
      }

      if (index < count - 1 && state.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, state.delayMs));
      }
    }

    setSending(false);
  }

  function stopSending() {
    stopRef.current = true;
    setSending(false);
  }

  function openInPlanPreview(externalId: string) {
    const uri = `manual://proposal/${externalId}`;
    navigate(`/plan-preview/${encodeURIComponent(uri)}`);
  }

  const filteredLogs = logs.filter((entry) =>
    `${entry.time} ${entry.scenarioName} ${entry.externalId} ${entry.status ?? ""} ${entry.idempotencyKey ?? ""} ${entry.error ?? ""}`
      .toLowerCase()
      .includes(query.search.trim().toLowerCase())
  );

  return (
    <WorkspacePage
      bodyClassName={stylex(styles.panel)}
      label="Demo"
      title="Demo"
      metadata="Trigger example events via POST /events/test."
    >
      <div className={stylex(styles.controls)}>
        <ScenarioPicker
          scenarios={DEFAULT_SCENARIOS}
          selectedId={scenario.id}
          onSelect={handleScenarioSelect}
        />
        <div className={stylex(styles.actions)}>
          <Button type="button" onPress={handleLoadScenario}>
            Load scenario
          </Button>
          <Button type="button" onPress={handleResetScenario}>
            Reset to defaults
          </Button>
        </div>
      </div>

      <ScenarioDetails scenario={scenario} />

      <div className={stylex(styles.formGrid)}>
        <TextInput label="Source" type="text" value={scenario.defaultRequest.source} disabled />

        <TextInput label="Type" type="text" value={scenario.defaultRequest.type} disabled />

        <TextInput
          label="Base External ID"
          type="text"
          value={state.baseExternalId}
          onChange={(event) => updateState({ baseExternalId: event.target.value })}
        />

        <Select
          label="ID Strategy"
          value={state.idStrategy}
          onChange={(event) => updateState({ idStrategy: event.target.value as IdStrategy })}
        >
          {scenario.supports.idStrategies.map((strategy) => (
            <option key={strategy} value={strategy}>
              {strategy}
            </option>
          ))}
        </Select>

        <TextInput
          label="Repeat Count"
          type="number"
          min={1}
          value={state.repeatCount}
          onChange={(event) => updateState({ repeatCount: Number(event.target.value) })}
        />

        <TextInput
          label="Delay (ms)"
          type="number"
          min={0}
          value={state.delayMs}
          onChange={(event) => updateState({ delayMs: Number(event.target.value) })}
        />
      </div>

      {scenario.id === "idempotency-variant" && (
        <SegmentedControl
          label="Requires design variant"
          value={state.variantByScenario[scenario.id] ?? "off"}
          onChange={(value) => updateVariant(value as "off" | "on")}
          options={[
            { value: "off", label: "requiresDesign false" },
            { value: "on", label: "requiresDesign true" },
          ]}
          narrowBehavior="select"
        />
      )}

      <PayloadEditor payloadText={payloadText} onChange={setPayloadOverride} />
      {payloadError && <Status tone="danger">{payloadError}</Status>}
      {error && <Status tone="danger">{error}</Status>}

      <div className={stylex(styles.actions)}>
        <Button type="button" onPress={() => sendOnce(1)} isDisabled={sending}>
          Send Once
        </Button>
        <Button type="button" onPress={() => sendOnce(state.repeatCount)} isDisabled={sending}>
          Send {state.repeatCount}
        </Button>
        <Button type="button" onPress={stopSending}>
          Stop
        </Button>
      </div>

      <Panel title="Results log · last 50">
        <DataTable
          label="demo results"
          columns={logColumns}
          query={query}
          onQueryChange={setQuery}
          page={{
            query,
            items: filteredLogs.slice(
              (query.page - 1) * query.pageSize,
              query.page * query.pageSize
            ),
            total: filteredLogs.length,
          }}
          getRowId={(entry) => entry.id}
          getRowLabel={(entry) => entry.externalId}
          rowActions={(entry) =>
            entry.error
              ? []
              : [
                  {
                    id: "open",
                    label: "Open in plan preview",
                    icon: "external",
                    onAction: () => openInPlanPreview(entry.externalId),
                  },
                ]
          }
        />
      </Panel>
    </WorkspacePage>
  );
}
