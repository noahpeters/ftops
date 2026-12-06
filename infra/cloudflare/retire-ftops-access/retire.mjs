import { execFileSync } from "node:child_process";

const domain = "ops.from-trees.com/*";
const address = "cloudflare_zero_trust_access_application.ops";

function matchesApp(app, id) {
  return (
    app?.name === "ftops-ui" &&
    app.id === id &&
    app.type === "self_hosted" &&
    (app.destinations ?? []).every(
      (item) => item.type === "public" && item.uri === domain,
    ) &&
    (app.self_hosted_domains ?? []).every((item) => item === domain)
  );
}

export function validateLiveApp(app, id) {
  if (!matchesApp(app, id) || app.domain !== domain)
    throw Error("Legacy FTOPS Access application does not match");
}

export function validateRetirementPlan(changes, account, id) {
  const change = changes?.[0];
  const before = change?.change?.before;
  // Provider v4 omits domain during import when state has no prior domain value.
  // The live API must still provide the exact domain before we import and plan.
  if (
    changes?.length !== 1 ||
    change.address !== address ||
    JSON.stringify(change.change.actions) !== '["delete"]' ||
    before?.account_id !== account ||
    !matchesApp(before, id) ||
    (before.domain != null && before.domain !== "" && before.domain !== domain)
  ) {
    throw Error("Unexpected FTOPS Access retirement plan");
  }
}

async function retire(env) {
  const {
    CLOUDFLARE_ACCOUNT_ID: account,
    CLOUDFLARE_API_TOKEN: token,
    FTOPS_LEGACY_ACCESS_ID: id,
  } = env;
  if (
    env.GITHUB_EVENT_NAME !== "push" ||
    env.GITHUB_REF !== "refs/heads/main" ||
    !/^[a-f0-9]{32}$/.test(account ?? "") ||
    !/^[a-f0-9-]{36}$/.test(id ?? "") ||
    !token
  ) {
    throw Error(
      "Expected the reviewed production workflow and exact legacy FTOPS application ID",
    );
  }

  async function checkLive() {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${account}/access/apps/${id}`,
      {
        headers: { Authorization: "Bearer " + token },
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      },
    );
    if (response.status === 404) return false;
    const body = await response.json();
    if (!response.ok || !body.success)
      throw Error("Could not verify the legacy FTOPS Access application");
    validateLiveApp(body.result, id);
    return true;
  }
  if (!(await checkLive())) return;

  function terraform(...args) {
    return execFileSync(
      "terraform",
      ["-chdir=infra/cloudflare/retire-ftops-access", ...args],
      { encoding: "utf8", env: { ...env, TF_VAR_account_id: account } },
    );
  }
  terraform("init", "-input=false");
  terraform("import", "-input=false", address, account + "/" + id);
  terraform("plan", "-destroy", "-input=false", "-out=retire.tfplan");
  const { resource_changes: changes } = JSON.parse(
    terraform("show", "-json", "retire.tfplan"),
  );
  validateRetirementPlan(changes, account, id);
  if (await checkLive()) terraform("apply", "-input=false", "retire.tfplan");
}

if (import.meta.main) await retire(process.env);
