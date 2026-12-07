import { WorkspacePage } from "~/components/WorkspacePage";
import { Panel, Status } from "@from-trees/ui";

export default function NotFound(): JSX.Element {
  return (
    <WorkspacePage label="Navigation" title="Not found">
      <Panel title="Unavailable page">
        <Status>That page does not exist.</Status>
      </Panel>
    </WorkspacePage>
  );
}
