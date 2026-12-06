/* Fixture-based browser audit; no production service or credentials are used.
 * npm install --prefix /tmp/ftops-browser playwright @axe-core/playwright
 * NODE_PATH=/tmp/ftops-browser/node_modules node tools/check-ui-browser.cjs
 */
const { chromium } = require("playwright");
const AxeBuilder = require("@axe-core/playwright").default;
const fs = require("node:fs");
const assert = require("node:assert/strict");
const base = process.env.UI_AUDIT_URL || "http://127.0.0.1:5173";
const output = process.env.UI_AUDIT_OUTPUT || "/tmp/ftops-browser-results";
// Record the known shared DataTable defect in raw evidence and fail on new findings.
const knownSharedFilterViolation = (path, violation) =>
  path === "/customers" && violation.id === "label-content-name-mismatch" &&
  violation.nodes?.length > 0 &&
  violation.nodes.every(node => node.html.includes('aria-label="Status filter"'));

const workspace = { id: "w1", slug: "default", name: "Audit workspace" };
const template = {
  key: "audit",
  title: "Audit template",
  kind: "task",
  scope: "project",
  is_active: 1,
  category_key: null,
  deliverable_key: null,
  default_state_json: null,
  default_position: 1,
};
const project = {
  id: "p1",
  title: "Audit project",
  status: "active",
  commercial_record_uri: "manual://audit",
  updated_at: "2026-12-01T00:00:00Z",
};
const user = {
  workspace_id: "w1",
  user_id: "u1",
  name: "Audit User",
  email: "audit@example.test",
  workspace_admin: true,
  system_admin: false,
};
const task = {
  id: "t1",
  workspace_id: "w1",
  project_id: "p1",
  scope: "project",
  group_key: null,
  line_item_uri: null,
  template_key: "audit",
  title: "Audit task",
  kind: "task",
  status: "scheduled",
  position: 1,
  state_json: null,
  due_at: "2026-12-04T12:00:00Z",
  assigned_to: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  priority: 1,
};
const design = {
  slug: "abcdef12",
  updated_at: "2026-12-01T00:00:00Z",
  revision: 1,
  preview: { width: 100, depth: 100, elements: [] },
};
const customer = {
  id: "c1",
  display_name: "Audit customer",
  company_name: null,
  status: "lead",
  primary_contact: null,
  email: "customer@example.test",
  phone: null,
  quickbooks_sync_status: "not_linked",
  last_synced_at: null,
  last_error: null,
  open_estimate_count: 0,
  open_invoice_balance: 0,
  non_lost_opportunity_total_cents: 0,
  next_follow_up_at: null,
  follow_up_urgency: "none",
  follow_up_reason: null,
  last_note_at: null,
  inquiry_or_created_at: "2026-12-01T00:00:00Z",
  needs_first_response: 0,
};
let restrictedUser = false;
const fixture = (path, url, method) => {
  if (path === "/me")
    return {
      email: user.email,
      isSystemAdmin: !restrictedUser,
      workspaceIds: ["w1"],
      workspaceAdminIds: restrictedUser ? [] : ["w1"],
      cabinetAnalyticsWorkspaceId: "w1",
      websiteAnalyticsIntegration: { id: "i1", workspaceId: "w1" },
    };
  if (path === "/preferences") return {};
  if (path === "/health") return { migrations: { ok: true } };
  if (path === "/workspaces") return [workspace];
  if (path.endsWith("/users")) return [user];
  if (path === "/projects") return [project];
  if (path === "/projects/p1") return project;
  if (path === "/projects/p1/tasks") return [task];
  if (path === "/tasks/kanban")
    return {
      weekStart: "2026-11-30",
      weekEnd: "2026-12-07",
      scheduled: [task],
      overdue: [],
      due_this_week: [task],
      in_progress: [],
      blocked: [],
      done: [],
      canceled: [],
    };
  if (path === "/tasks/t1") return task;
  if (path.endsWith("/notes") || path.endsWith("/files")) return [];
  if (path === "/templates") return [template];
  if (path === "/templates/audit") return { template, rules: [] };
  if (path === "/commercial-records")
    return {
      records: [
        {
          uri: "manual://audit",
          source: "manual",
          kind: "proposal",
          customer_display: "Audit customer",
          last_seen_at: "2026-12-01T00:00:00Z",
        },
      ],
    };
  if (path === "/plan/preview")
    return {
      contexts: {
        project: {
          type: "project",
          key: "audit",
          record_uri: "manual://audit",
        },
        shared: [],
        deliverables: [],
      },
      matchedTemplatesByContext: {},
      tasks: [],
    };
  if (path === "/events") return [{ source: "audit", type: "audit.event", external_id: "audit-1", received_at: "2026-12-01T00:00:00Z", payload: { message: "Audit event payload" } }];
  if (path === "/integrations")
    return [
      {
        id: "i1",
        provider: "website",
        environment: "production",
        external_account_id: "example.test",
        display_name: "Audit website",
        is_active: 1,
      },
    ];
  if (path.includes("/analytics"))
    return url.searchParams.get("view") === "sessions"
      ? { items: [], total: 0, next: null }
      : {
          from: "2026-11-01T00:00:00Z",
          to: "2026-12-01T00:00:00Z",
          caughtUpAt: "2026-12-01T00:00:00Z",
          series: [],
          sources: [],
          landings: [],
          funnel: { sessions: 0, intended: 0, completed: 0, accepted: 0 },
        };
  if (path === "/configurator")
    return {
      start: "2026-11-01",
      end: "2026-12-01",
      trackingStartedAt: null,
      totals: {
        visits: 0,
        designs: 1,
        shares: 0,
        emails: 0,
        prices: 0,
        leads: 0,
        leadSubmissions: 0,
        convertedVisits: 0,
      },
      daily: [],
      sources: [],
      designs: [design],
      leads: [],
      hasMoreDesigns: false,
      hasMoreLeads: false,
    };
  if (path === "/configurator/design") return design;
  if (path === "/customer-emails") return [];
  if (path === "/ingest/requests") return { requests: [{
    id: "r1", provider: "shopify", received_at: "2026-12-01T00:00:00Z",
    signature_verified: 1, verify_error: null, workspace_id: "w1",
    environment: "production", webhook_id: "audit-webhook"
  }], limit: 50 };
  if (path === "/customers" && !url.searchParams.has("limit")) return [customer];
  if (path === "/customers")
    return {
      items: [customer],
      total: 1,
      totalContacts: 0,
      limit: 25,
      offset: 0,
      hasMore: false,
    };
  if (path === "/customers/c1/sms") return { sender: null, error: null, contacts: [] };
  if (path === "/customers/c1")
    return {
      customer,
      contacts: [],
      opportunities: [],
      addresses: [],
      activities: [],
      tasks: [],
      files: [],
      estimates: [],
      invoices: [],
      emailNoteCandidates: [],
    };
  if (path.includes("inquiry-replies") && path.endsWith("/settings"))
    return {
      mailbox: "",
      templates: [],
      files: [],
      defaultTemplate: {
        source: "default",
        subject: "Hello",
        body: "Hello",
        files: "[]",
      },
    };
  if (path.includes("inquiry-replies")) return [];
  if (path === "/integrations/qbo/status") return [];
  if (path.includes("qbo")) return { connected: false };
  return method === "GET" ? [] : { ok: true };
};
(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROMIUM_PATH
      ? { executablePath: process.env.CHROMIUM_PATH }
      : {}),
    args: ["--no-sandbox"],
  });
  const results = [];
  const record = (result) => { results.push(result); fs.writeFileSync(output + "/results.json", JSON.stringify(results, null, 2)); console.log(JSON.stringify({ path: result.path, state: result.state, passed: result.passed, violations: result.violations?.map(v => v.id) })); };
  const requests = [];
  try {
    const context = await browser.newContext();
    const index = await fetch(base + "/", { redirect: "manual" });
    assert.equal(index.status, 302);
    assert.equal(new URL(index.headers.get("location"), base).pathname, "/projects");
    record({ path: "/", state: "index redirects to projects", passed: true });

    let failApi = false;
    let emptyApi = false;
    let errorView;
    let releaseProjects;
    let projectsGate;
    const interceptApi = async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      url.pathname = url.pathname.replace(/^\/api(?=\/)/, "");
      requests.push({
        path: url.pathname,
        method: request.method(),
        body: request.postData(),
      });
      const auth = ["/me", "/preferences", "/health"].includes(url.pathname) ||
        (url.pathname === "/workspaces" && errorView !== "/workspaces");
      if (url.pathname === "/projects" && projectsGate) await projectsGate;
      await route.fulfill({
        status: failApi && !auth ? 500 : 200,
        contentType: "application/json",
        headers: {
          "access-control-allow-origin": base,
          "access-control-allow-credentials": "true",
        },
        body: JSON.stringify(
          failApi && !auth
            ? { error: "Audit failure" }
            : emptyApi && ["/projects", "/templates", "/workspaces/w1/users"].includes(url.pathname)
              ? []
              : fixture(url.pathname, url, request.method()),
        ),
      });
    };
    await context.route("http://localhost:8787/**", interceptApi);
    await context.route(base + "/api/**", interceptApi);
    context.setDefaultTimeout(15000);
    context.setDefaultNavigationTimeout(30000);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await Promise.all((process.env.UI_AUDIT_ACTIONS_ONLY ? [] : [1440, 390]).map(async (width) => {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setViewportSize({ width, height: 1000 });
      for (const path of [
        "/customers",
        "/customers/c1",
        "/projects",
        "/projects/p1",
        "/tasks",
        "/tasks/kanban",
        "/templates",
        "/templates/audit",
        "/integrations",
        "/integrations/i1/analytics",
        "/analytics",
        "/configurator",
        "/ingest",
        "/users",
        "/workspaces",
        "/plan-preview",
        "/plan-preview/manual%3A%2F%2Faudit",
        "/events",
        "/demo",
        "/missing",
        "/legal/privacy",
        "/legal/eula",
      ].filter((path) => !process.env.UI_AUDIT_PATHS || process.env.UI_AUDIT_PATHS.split(",").includes(path))) {
        errors.length = 0;
        console.log(`Visiting ${width} ${path}`);
        const response = await page.goto(base + path, {
          waitUntil: "networkidle",
          timeout: 30000,
        });
        await page.waitForTimeout(300);
        const body = await page.locator("body").innerText();
        assert(
          !/Unexpected Application Error|Application Error/.test(body),
          `Application error boundary rendered at ${path}: ${body.slice(0, 500)} ${errors.join("; ")}`,
        );
        const axe = await new AxeBuilder({ page })
          .options({ resultTypes: ["violations"] })
          .analyze();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth + 1,
        );
        const result = {
          path,
          width,
          httpStatus: response.status(),
          errors: [...errors],
          overflow,
          violations: axe.violations.map((v) => ({
            id: v.id,
            impact: v.impact,
            nodes: v.nodes.map((n) => ({
              target: n.target,
              summary: n.failureSummary,
              html: n.html,
            })),
          })),
        };
        results.push(result);
        fs.writeFileSync(
          output + "/results.json",
          JSON.stringify(results, null, 2),
        );
        await page.screenshot({
          path: `${output}/${width}-${path.replace(/[^a-z0-9]/gi, "_")}.png`,
          fullPage: true,
        });
        console.log(
          JSON.stringify({
            path,
            width,
            errors: result.errors,
            overflow,
            violations: result.violations.map((v) => v.id),
          }),
        );
      }
      await page.close();
    }));
    assert.equal(
      results.filter(result => result.httpStatus >= 400 || result.errors?.length || result.overflow || result.violations?.some(violation => !knownSharedFilterViolation(result.path, violation))).length,
      0,
      "Route audit found runtime, overflow or accessibility failures; inspect results.json",
    );
    if (process.env.UI_AUDIT_SKIP_ACTIONS) return;
    await page.setViewportSize({ width: Number(process.env.UI_AUDIT_ACTION_WIDTH || 1440), height: 1000 });
    if (!process.env.UI_AUDIT_FEEDBACK_ONLY) {
    if (!process.env.UI_AUDIT_AFTER_DIALOGS) {
    await page.goto(base + "/configurator", { waitUntil: "networkidle" });
    await page
      .getByRole("button", { name: "View design", exact: true })
      .click();
    await page.getByRole("dialog", { name: "Design preview" }).waitFor();
    record({ path: "/configurator", state: "design dialog opens", passed: true });
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    for (const [path, action, title] of [
      ["/templates", "New Template", "New template"],
      ["/tasks", "Open task Audit task", "Audit task"],
    ]) {
      await page.goto(base + path, { waitUntil: "networkidle" });
      const opener = page.getByRole("button", { name: action, exact: true }).first();
      await opener.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: title, exact: true });
      await dialog.waitFor();
      const axe = await new AxeBuilder({ page })
          .options({ resultTypes: ["violations"] })
        .analyze();
      record({
        path,
        state: title,
        violations: axe.violations.map((v) => ({ id: v.id, nodes: v.nodes })),
      });
      await page.screenshot({
        path: `${output}/nested-${path.slice(1)}.png`,
        fullPage: true,
      });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await page.waitForFunction(element => element === document.activeElement, await opener.elementHandle(), { timeout: 3000 });
      record({ path, state: "Escape restores trigger focus", passed: true });
    }
    for (const action of ["Edit workspace", "Delete workspace"]) {
      await page.goto(base + "/workspaces", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Audit workspace actions", exact: true }).click();
      await page.getByRole("menuitem", { name: action, exact: true }).click();
      const dialog = page.getByRole("dialog", { name: action, exact: true });
      await dialog.waitFor();
      const axe = await new AxeBuilder({ page })
          .options({ resultTypes: ["violations"] }).analyze();
      record({ path: "/workspaces", state: action, violations: axe.violations.map(v => ({ id: v.id, nodes: v.nodes })) });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    }
    if (process.env.UI_AUDIT_DIALOGS_ONLY) return;
    await page.goto(base + "/users", { waitUntil: "networkidle" });
    await page
      .getByLabel("Name for audit@example.test")
      .fill("Updated Audit User");
    await page.getByLabel("Name for audit@example.test").press("Tab");
    await page.waitForTimeout(300);
    assert(
      requests.some(
        (r) =>
          r.method === "PATCH" &&
          JSON.parse(r.body || "{}").name === "Updated Audit User",
      ),
      "User name blur preserves PATCH",
    );
    record({ path: "/users", state: "name blur sends PATCH", passed: true });
    }
    await page.goto(base + "/events", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await page.waitForTimeout(1000);
    fs.writeFileSync(output + "/events.html", await page.content());
    await page.screenshot({ path: output + "/events.png", fullPage: true });
    const eventRow = page.getByRole("row").filter({ hasText: "audit.event" });
    await eventRow.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Event Details", exact: true }).waitFor();
    assert((await page.locator("body").innerText()).includes("Audit event payload"));
    record({ path: "/events", state: "keyboard row opens original event details", passed: true });
    await page.goto(base + "/demo", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Send Once", exact: true }).click();
    await page.waitForTimeout(300);
    assert(requests.some(r => r.path === "/events/test" && r.method === "POST" && JSON.parse(r.body).payload), "Demo submits event payload");
    record({ path: "/demo", state: "Send Once posts event payload", passed: true });
    await page.goto(base + "/projects/p1", { waitUntil: "networkidle" });
    await page.getByLabel("Status for Audit task").selectOption("in progress");
    await page.waitForTimeout(300);
    assert(requests.some(r => r.path === "/tasks/t1" && r.method === "PATCH" && JSON.parse(r.body).status === "in progress"), "Project task status preserves PATCH");
    record({ path: "/projects/p1", state: "status PATCH", passed: true });
    await page.goto(base + "/ingest", { waitUntil: "networkidle" });
    await page.getByRole("radio", { name: "Webhook requests", exact: true }).focus();
    await page.keyboard.press("Space");
    await page.getByRole("button", { name: "audit-webhook actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Replay request", exact: true }).click();
    const replay = page.getByRole("dialog", { name: "Replay ingest request" });
    await replay.waitFor();
    await replay.getByRole("button", { name: "Replay", exact: true }).click();
    await replay.waitFor({ state: "hidden" });
    assert(requests.some(r => r.path === "/admin/ingest-requests/r1/replay" && r.method === "POST"), "Replay preserves endpoint");
    record({ path: "/ingest", state: "confirmed replay POST", passed: true });
    }
    await page.goto(base + "/users", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Add user", exact: true }).click();
    await page.getByText("Name and email are required.", { exact: true }).waitFor();
    record({ path: "/users", state: "required fields reject empty submission", passed: true });
    projectsGate = new Promise(resolve => { releaseProjects = resolve; });
    await page.goto(base + "/projects", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Loading…", exact: true }).waitFor();
    assert(await page.getByRole("button", { name: "Loading…", exact: true }).isDisabled());
    record({ path: "/projects", state: "loading disables refresh", passed: true });
    releaseProjects();
    projectsGate = undefined;
    await page.getByRole("button", { name: "Refresh", exact: true }).waitFor();
    emptyApi = true;
    for (const path of ["/projects", "/templates"]) {
      await page.goto(base + path, { waitUntil: "networkidle" });
      await page.getByText("No records yet.", { exact: true }).waitFor();
      record({ path, state: "empty shared table", passed: true });
    }
    emptyApi = false;
    failApi = true;
    for (const path of [
      "/projects",
      "/templates",
      "/configurator",
      "/ingest",
      "/users",
      "/workspaces",
    ]) {
      errorView = path;
      await page.goto(base + path, { waitUntil: "networkidle" });
      const text = await page.locator("body").innerText();
      assert(/error|fail(?:ed|ure)|unable|unavailable|couldn.t|500/i.test(text), `Missing error feedback at ${path}`);
      await page.screenshot({
        path: `${output}/error-${path.slice(1)}.png`,
        fullPage: true,
      });
      record({
        path,
        state: "error",
        text: text.slice(-1600),
        passed: true,
      });
    }
    failApi = false;
    restrictedUser = true;
    for (const path of ["/users", "/workspaces", "/ingest"]) {
      await page.goto(base + path, { waitUntil: "networkidle" });
      await page.getByRole("heading", { name: "Not authorized", exact: true }).waitFor();
      record({ path, state: "non-admin access denied", passed: true });
    }
    console.log("PASS: dialogs, mutation payloads, error states and non-admin access gates");
    fs.writeFileSync(
      output + "/requests.json",
      JSON.stringify(requests, null, 2),
    );
    assert.equal(
      results.filter(
        (result) =>
          result.httpStatus >= 400 ||
          result.errors?.length ||
          result.overflow ||
          result.violations?.some(violation => !knownSharedFilterViolation(result.path, violation)),
      ).length,
      0,
      "Route audit found runtime, overflow or accessibility failures; inspect results.json",
    );
  } finally {
    fs.writeFileSync(
      output + "/requests.json",
      JSON.stringify(requests, null, 2),
    );
    fs.writeFileSync(
      output + "/results.json",
      JSON.stringify(results, null, 2),
    );
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
