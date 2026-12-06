import { Select } from "@from-trees/ui";
import type { DemoScenario } from "./scenarios";

type ScenarioPickerProps = {
  scenarios: DemoScenario[];
  selectedId: string;
  onSelect: (id: string) => void;
};

export function ScenarioPicker({
  scenarios,
  selectedId,
  onSelect,
}: ScenarioPickerProps): JSX.Element {
  return (
    <Select label="Scenario" value={selectedId} onChange={(event) => onSelect(event.target.value)}>
      {scenarios.map((scenario) => (
        <option key={scenario.id} value={scenario.id}>
          {scenario.name}
        </option>
      ))}
    </Select>
  );
}
