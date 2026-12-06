import { createRequestHandler } from "@react-router/cloudflare";
import type { ExecutionContext, IncomingRequestCfProperties } from "@cloudflare/workers-types";
import type { ServerBuild } from "react-router";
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
        },
      };
    },
  });

  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext) {
      try {
        const url = new URL(request.url);
        const isApi = url.pathname.startsWith("/api/");
        const legal = ["/legal/privacy", "/legal/eula"].includes(url.pathname);
        if (!legal && env.FTOPS_REQUIRE_AUTH === "true" && !env.FTOPS_AUTH) {
          return noStore(new Response("Sign-in unavailable", { status: 503 }));
        }
        if (env.FTOPS_AUTH) {
          if (url.origin !== "https://ops.from-trees.com")
            return noStore(new Response(null, { status: 404 }));
          if (url.pathname.startsWith("/auth/"))
            return noStore(await signIn(request, env.FTOPS_AUTH, env.STAFF_API));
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
        const handlerFn = handler as unknown as (context: {
          request: Request;
          env: Env;
          params: Record<string, string>;
          waitUntil: ExecutionContext["waitUntil"];
          passThroughOnException: ExecutionContext["passThroughOnException"];
          next: () => Promise<Response>;
        }) => Promise<Response>;
        return noStore(
          await handlerFn({
            request,
            env,
            params: {},
            waitUntil: ctx.waitUntil.bind(ctx),
            passThroughOnException:
              "passThroughOnException" in ctx
                ? (ctx.passThroughOnException as () => void).bind(ctx)
                : () => {},
            next() {
              return Promise.resolve(new Response("Not Found", { status: 404 }));
            },
          })
        );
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
