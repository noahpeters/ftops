import { Outlet } from "react-router";
import stylex from "~/lib/stylex";
import { color, space as spacing } from "@from-trees/ui/tokens.stylex";

const styles = stylex.create({
  shell: {
    minHeight: "100vh",
    backgroundColor: color.canvas,
    color: color.ink,
  },
  container: {
    width: "100%",
    boxSizing: "border-box",
    maxWidth: "760px",
    margin: "0 auto",
    padding: `${spacing.xl} ${spacing.lg}`,
  },
});

export default function LegalLayout(): JSX.Element {
  return (
    <main className={stylex(styles.shell)}>
      <div className={stylex(styles.container)}>
        <Outlet />
      </div>
    </main>
  );
}
