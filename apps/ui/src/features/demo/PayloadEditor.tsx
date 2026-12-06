import { TextArea } from "@from-trees/ui";

type PayloadEditorProps = {
  payloadText: string;
  onChange: (value: string) => void;
};

export function PayloadEditor({ payloadText, onChange }: PayloadEditorProps): JSX.Element {
  return (
    <TextArea
      label="Advanced: Edit Payload"
      rows={8}
      value={payloadText}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
