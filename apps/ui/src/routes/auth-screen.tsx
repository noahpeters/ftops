import { Button, Panel, Select, Status, TextInput, WorkspaceHeader } from "@from-trees/ui";
import { color, space } from "@from-trees/ui/tokens.stylex";
import { type LoaderFunctionArgs, useLoaderData } from "react-router";
import stylex from "~/lib/stylex";
import { authScreenTitle } from "~/lib/authScreen";
import type { AuthScreen } from "~/types/authScreen";

const styles = stylex.create({
  shell: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "480px",
    marginInline: "auto",
    paddingInline: space.lg,
    paddingBlock: {
      default: space.xl,
      "@media (min-width: 641px)": "min(12vh, 120px)",
    },
    display: "grid",
    gap: space.md,
  },
  stack: {
    display: "grid",
    gap: space.md,
  },
  link: {
    color: color.accent,
    textUnderlineOffset: 3,
  },
});

export function loader({ context }: LoaderFunctionArgs) {
  const screen = (context.cloudflare as { authScreen?: AuthScreen } | undefined)?.authScreen;
  if (!screen) throw new Response(null, { status: 404 });
  return screen;
}

function AuthForm({ screen }: { screen: AuthScreen }) {
  switch (screen.kind) {
    case "sign-in":
      return (
        <form action="/auth/sign-in" method="post" className={stylex(styles.stack)}>
          <input type="hidden" name="next" value={screen.next} />
          <TextInput
            label="Email address"
            name="email"
            type="email"
            autoComplete="email"
            required
            error={screen.invalid ? "Enter a valid email address." : undefined}
          />
          <div>
            <Button type="submit" variant="primary">
              Continue
            </Button>
          </div>
        </form>
      );
    case "choose":
      return (
        <form action="/auth/choose" method="post" className={stylex(styles.stack)}>
          <Select label="Workspace" name="workspace" required defaultValue="">
            <option value="" disabled>
              Select a workspace
            </option>
            {screen.options.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
          <div>
            <Button type="submit" variant="primary">
              Continue
            </Button>
          </div>
        </form>
      );
    case "handoff":
      return (
        <a className={stylex(styles.link)} href={screen.target}>
          Continue
        </a>
      );
    case "sign-out":
      return (
        <form action="/auth/sign-out" method="post">
          <Button type="submit" variant="primary">
            Sign out
          </Button>
        </form>
      );
    case "signed-out":
      return (
        <form action="/auth/sign-in" method="get">
          <Button type="submit" variant="primary">
            Sign in
          </Button>
        </form>
      );
    case "denied":
      return (
        <div className={stylex(styles.stack)}>
          <Status tone="danger">
            FTOPS couldn’t sign you in. Try again with your staff email.
          </Status>
          <form action="/auth/sign-in" method="get">
            <Button type="submit" variant="primary">
              Try again
            </Button>
          </form>
        </div>
      );
  }
}

export default function AuthScreenRoute() {
  const screen = useLoaderData<typeof loader>();
  return (
    <main className={stylex(styles.shell)}>
      <WorkspaceHeader title="FTOPS" label="FTOPS" level={1} />
      <Panel title={authScreenTitle[screen.kind]}>
        <AuthForm screen={screen} />
      </Panel>
    </main>
  );
}
