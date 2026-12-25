import { createRequestHandler } from "@react-router/cloudflare";
import type { ExecutionContext, IncomingRequestCfProperties } from "@cloudflare/workers-types";
import type { ServerBuild } from "react-router";
import type { AuthScreen } from "../types/authScreen";
import { signIn, staffIdentity } from "./signIn";
import { handleApiProxyRequest } from "./apiProxy";

type Env = {
  ASSETS: { fetch: typeof fetch };
  API?: { fetch: typeof fetch };
  STAFF_API?: { fetch: typeof fetch };
  FTOPS_AUTH?: string;
  FTOPS_REQUIRE_AUTH?: string;
};

export function createWorker(build: ServerBuild) {
  const handler = createRequestHandler({
    build,
    getLoadContext({ request, context }) {
      const cf = (request as Request & { cf?: IncomingRequestCfProperties }).cf ?? {};
      return {
        cloudflare: {
          ...context.cloudflare,
          cf,
          authScreen: (context.cloudflare as { authScreen?: AuthScreen }).authScreen,
        },
      };
    },
  });

  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext) {
      try {
        const url = new URL(request.url);
        const handlerFn = handler as unknown as (context: {
          request: Request;
          env: Env;
          authScreen?: AuthScreen;
          params: Record<string, string>;
          waitUntil: ExecutionContext["waitUntil"];
          passThroughOnException: ExecutionContext["passThroughOnException"];
          next: () => Promise<Response>;
        }) => Promise<Response>;
        const renderDocument = (request: Request, authScreen?: AuthScreen) =>
          handlerFn({
            request,
            env,
            authScreen,
            params: {},
            waitUntil: ctx.waitUntil.bind(ctx),
            passThroughOnException:
              "passThroughOnException" in ctx
                ? (ctx.passThroughOnException as () => void).bind(ctx)
                : () => {},
            next() {
              return Promise.resolve(new Response("Not Found", { status: 404 }));
            },
          });
        const isApi = url.pathname.startsWith("/api/");
        const legal = ["/legal/privacy", "/legal/eula"].includes(url.pathname);
        if (!legal && env.FTOPS_REQUIRE_AUTH === "true" && !env.FTOPS_AUTH) {
          return noStore(new Response("Sign-in unavailable", { status: 503 }));
        }
        if (env.FTOPS_AUTH) {
          if (url.origin !== "https://ops.from-trees.com")
            return noStore(new Response(null, { status: 404 }));
          if (url.pathname.startsWith("/auth/")) {
            const page = await signIn(request, env.FTOPS_AUTH, env.STAFF_API);
            if (page instanceof Response) return noStore(page);

            // Render the document through the regular UI build without replaying the form POST.
            const document = await renderDocument(
              new Request(new URL("/auth/screen", url)),
              page.screen
            );
            const headers = new Headers(document.headers);
            headers.set(
              "Content-Security-Policy",
              "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
            );
            headers.set(
              "Referrer-Policy",
              page.screen.kind === "handoff" ? "no-referrer" : "same-origin"
            );
            for (const cookie of page.cookies ?? []) headers.append("Set-Cookie", cookie);
            return noStore(
              new Response(document.body, { status: page.status ?? document.status, headers })
            );
          }
          if (!legal) {
            const identity = await staffIdentity(request, env.FTOPS_AUTH, env.STAFF_API);
            if (!identity) {
              if (isApi) return noStore(Response.json({ error: "unauthorized" }, { status: 401 }));
              return noStore(
                new Response(null, {
                  status: 303,
                  headers: {
                    Location:
                      "/auth/sign-in?" + new URLSearchParams({ next: url.pathname + url.search }),
                  },
                })
              );
            }
            if (isApi) return noStore(await handleApiProxyRequest(request, env, identity));
          }
        }
        if (isApi) return noStore(await handleApiProxyRequest(request, env));
        const page = noStore(await renderDocument(request));
        if (url.searchParams.has("authorize")) {
          page.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
          page.headers.set("Referrer-Policy", "no-referrer");
        }
        return page;
      } catch (error) {
        console.error(error);
        return noStore(new Response("Internal Server Error", { status: 500 }));
      }
    },
  };
}

function noStore(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
  headers.set("Pragma", "no-cache");
  headers.set("Expires", "0");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
