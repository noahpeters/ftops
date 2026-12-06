"use client";
import type { ReactNode } from "react";
import { Button, SidePanel } from "@from-trees/ui";

type Props = {
  eyebrow: string;
  title: string;
  children: ReactNode;
  onCancel: () => void;
  onSave?: () => void;
  formId?: string;
  saveDisabled?: boolean;
  saving?: boolean;
  saveLabel?: string;
};

export function RightSideEditor({
  eyebrow,
  title,
  children,
  onCancel,
  onSave,
  formId,
  saveDisabled = false,
  saving = false,
  saveLabel = "Save",
}: Props): JSX.Element {
  const saveIsDisabled = saveDisabled || saving;
  return (
    <SidePanel
      open
      title={title}
      description={eyebrow}
      dismissible={!saving}
      onOpenChange={(open) => {
        if (!open && !saving) onCancel();
      }}
      footer={
        <>
          <Button
            variant="primary"
            type={formId ? "submit" : "button"}
            form={formId}
            onPress={onSave}
            isDisabled={saveIsDisabled}
          >
            {saving ? "Saving…" : saveLabel}
          </Button>
          <Button onPress={onCancel} isDisabled={saving}>
            Cancel
          </Button>
        </>
      }
    >
      {children}
    </SidePanel>
  );
}
