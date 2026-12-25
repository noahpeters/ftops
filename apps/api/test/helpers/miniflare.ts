import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import type { D1Database, ExecutionContext } from "@cloudflare/workers-types";
import type { Env } from "../../src/lib/types";
import { route } from "../../src/lib/router";

const migrationsDir = join(process.cwd(), "migrations");

export async function createTestEnv(options?: {
  env?: Record<string, unknown>;
  script?: string;
  eventQueue?: boolean;
}) {
  const canListen = await canListenOnLocalhost();
  if (!canListen) {
    return null;
  }
  try {
    const mf = new Miniflare({
      script: options?.script ?? "export default { fetch() { return new Response('ok'); } }",
      modules: true,
      ...(options?.eventQueue
        ? {
            compatibilityFlags: ["nodejs_compat"],
            queueProducers: { EVENT_QUEUE: "test-events" },
            queueConsumers: { "test-events": { maxBatchSize: 1, maxBatchTimeout: 1 } },
          }
        : {}),
      // Tests use local bindings and do not need live request.cf metadata.
      cf: false,
      d1Databases: { DB: "test-db" },
      r2Buckets: {
        R2_TASK_FILES_BUCKET: "test-task-files",
        R2_CUSTOMER_EMAILS_BUCKET: "test-customer-emails",
      },
      compatibilityDate: "2026-01-01",
    });

    const db = await mf.getD1Database("DB");
    const taskFilesBucket = await mf.getR2Bucket("R2_TASK_FILES_BUCKET");
    const customerEmailsBucket = await mf.getR2Bucket("R2_CUSTOMER_EMAILS_BUCKET");
    await runMigrations(db);

    const env = {
      DB: db,
      R2_TASK_FILES_BUCKET: taskFilesBucket,
      R2_CUSTOMER_EMAILS_BUCKET: customerEmailsBucket,
      EVENT_QUEUE: { send: async () => undefined },
      ...(options?.env ?? {}),
    } as unknown as Env;

    return { mf, db, env };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error ?? "");
    if (message.includes("listen EPERM") || message.includes("EACCES")) {
      return null;
    }
    throw error;
  }
}

export async function dispatchRequest(url: string, env: Env) {
  const request = new Request(url);
  return route(request, env, {} as ExecutionContext);
}

async function runMigrations(db: D1Database) {
  const files = readdirSync(migrationsDir)
    .filter((file: string) => file.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    await execSql(db, sql);
  }
}

async function canListenOnLocalhost() {
  return new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(0, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}

async function execSql(db: D1Database, sql: string) {
  const cleaned = sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");

  // Keep trigger bodies intact when applying the shared migrations.
  const statements = (cleaned.match(/\s*CREATE\s+TRIGGER\b[\s\S]*?END\s*;|[^;]+;/gi) ?? [])
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);

  // Keep statement order while avoiding a separate runtime round trip for each
  // statement in every test's fresh database.
  if (statements.length) await db.batch(statements.map((statement) => db.prepare(statement)));
}
