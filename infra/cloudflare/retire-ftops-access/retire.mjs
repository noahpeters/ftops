import { execFileSync } from "node:child_process";

const {
  CLOUDFLARE_ACCOUNT_ID: account,
  CLOUDFLARE_API_TOKEN: token,
  FTOPS_LEGACY_ACCESS_ID: id,
} = process.env;
if (
  process.env.GITHUB_EVENT_NAME !== "push" ||
  process.env.GITHUB_REF !== "refs/heads/main" ||
  !/^[a-f0-9]{32}$/.test(account ?? "") ||
  !/^[a-f0-9-]{36}$/.test(id ?? "") ||
  !token
) {
  throw Error(
    "Expected the reviewed production workflow and exact legacy FTOPS application ID",
  );
}

const domain = "ops.from-trees.com/*";
const address = "cloudflare_zero_trust_access_application.ops";
function owned(app) {
  return (
    app?.name === "ftops-ui" &&
    app.id === id &&
    app.domain === domain &&
    app.type === "self_hosted" &&
    (app.destinations ?? []).every(
      (item) => item.type === "public" && item.uri === domain,
    ) &&
    (app.self_hosted_domains ?? []).every((item) => item === domain)
  );
}
const response = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${account}/access/apps/${id}`,
  {
    headers: { Authorization: "Bearer " + token },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  },
);
if (response.status !== 404) {
  const body = await response.json();
  if (!response.ok || !body.success || !owned(body.result))
    throw Error("Legacy FTOPS Access application does not match");
  function terraform(...args) {
    return execFileSync(
      "terraform",
      ["-chdir=infra/cloudflare/retire-ftops-access", ...args],
      {
        encoding: "utf8",
        env: { ...process.env, TF_VAR_account_id: account },
      },
    );
  }
  terraform("init", "-input=false");
  terraform("import", "-input=false", address, account + "/" + id);
  terraform("plan", "-destroy", "-input=false", "-out=retire.tfplan");
  const { resource_changes: changes } = JSON.parse(
    terraform("show", "-json", "retire.tfplan"),
  );
  const change = changes?.[0];
  if (
    changes?.length !== 1 ||
    change.address !== address ||
    JSON.stringify(change.change.actions) !== '["delete"]' ||
    change.change.before.account_id !== account ||
    !owned(change.change.before)
  ) {
    throw Error("Unexpected FTOPS Access retirement plan");
  }
  terraform("apply", "-input=false", "retire.tfplan");
}
