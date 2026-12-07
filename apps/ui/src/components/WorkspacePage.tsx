import { WorkspaceHeader } from "@from-trees/ui";
import type { ComponentProps, ReactNode } from "react";
import { space } from "@from-trees/ui/tokens.stylex";
import stylex from "~/lib/stylex";

const styles = stylex.create({
  page: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space.sm,
  },
});

export function WorkspacePage({
  headerControls,
  bodyClassName,
  children,
  ...header
}: Omit<ComponentProps<typeof WorkspaceHeader>, "children" | "level"> & {
  headerControls?: ReactNode;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <section className={stylex(styles.page)}>
      <WorkspaceHeader {...header} level={1}>
        {headerControls}
      </WorkspaceHeader>
      <div data-workspace-page-body className={bodyClassName}>
        {children}
      </div>
    </section>
  );
}
