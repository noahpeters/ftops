import { color } from "@from-trees/ui/tokens.stylex";
import stylex from "~/lib/stylex";
import { Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";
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
  return (
    <html lang="en">
      <head suppressHydrationWarning>
        <meta charSet="utf-8" />
        <title>FTOPS</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no" />
        {import.meta.env.DEV && (
          <link rel="stylesheet" href="/virtual:stylex.css" suppressHydrationWarning />
        )}
        <Meta />
        <Links />
      </head>
      <body className={stylex(styles.body)}>
        <Outlet />
        <ScrollRestoration getKey={(_location, matches) => matches[matches.length - 1]?.id ?? ""} />
        <Scripts />
      </body>
    </html>
  );
}
