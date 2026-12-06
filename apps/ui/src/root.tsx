import { color } from "@from-trees/ui/tokens.stylex";
import stylex from "~/lib/stylex";
import { Links, Meta, Outlet, Scripts, ScrollRestoration, useRouteLoaderData } from "react-router";
import { authScreenRouteId, authScreenTitle } from "./lib/authScreen";
import type { AuthScreen } from "./types/authScreen";
import "./styles.css";

const styles = stylex.create({
  body: {
    backgroundColor: color.canvas,
    margin: { default: null, "@media (max-width: 640px)": 0 },
    color: color.ink,
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
});

export default function Root(): JSX.Element {
  const authScreen = useRouteLoaderData<AuthScreen>(authScreenRouteId);
  return (
    <html lang="en">
      <head suppressHydrationWarning>
        <meta charSet="utf-8" />
        <title>{authScreen ? authScreenTitle[authScreen.kind] + " · FTOPS" : "FTOPS"}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no" />
        {import.meta.env.DEV && (
          <link rel="stylesheet" href="/virtual:stylex.css" suppressHydrationWarning />
        )}
        {authScreen?.kind === "handoff" && (
          <meta httpEquiv="refresh" content={"0;url=" + authScreen.target} />
        )}
        <Meta />
        <Links />
      </head>
      <body className={stylex(styles.body)}>
        <Outlet />
        {!authScreen && (
          <>
            <ScrollRestoration
              getKey={(_location, matches) => matches[matches.length - 1]?.id ?? ""}
            />
            <Scripts />
          </>
        )}
      </body>
    </html>
  );
}
