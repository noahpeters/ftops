import { Panel } from "@from-trees/ui";
import type { DemoScenario } from "./scenarios";

type ScenarioDetailsProps = {
  scenario: DemoScenario;
};

export function ScenarioDetails({ scenario }: ScenarioDetailsProps): JSX.Element {
  return (
    <Panel title={scenario.name}>
      <p>{scenario.description}</p>
    </Panel>
  );
}
