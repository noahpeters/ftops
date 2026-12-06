import { Panel, Status, WorkspaceHeader } from "@from-trees/ui";

export default function NotFound(): JSX.Element {
  return (
    <>
      <WorkspaceHeader label="Navigation" title="Not found" level={1} />
      <Panel title="Unavailable page">
        <Status>That page does not exist.</Status>
      </Panel>
    </>
  );
}
