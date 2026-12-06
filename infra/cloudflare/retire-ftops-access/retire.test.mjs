import assert from "node:assert/strict";
import test from "node:test";
import { validateLiveApp, validateRetirementPlan } from "./retire.mjs";

const account = "account";
const id = "legacy-id";
const domain = "ops.from-trees.com/*";
const app = {
  name: "ftops-ui",
  id,
  type: "self_hosted",
  domain,
  destinations: [{ type: "public", uri: domain }],
};

const plan = (before, actions = ["delete"]) => [
  {
    address: "cloudflare_zero_trust_access_application.ops",
    change: { actions, before },
  },
];

test("requires the exact domain and destinations in the live API result", () => {
  assert.doesNotThrow(() => validateLiveApp(app, id));
  assert.throws(() => validateLiveApp({ ...app, domain: null }, id));
  assert.throws(() =>
    validateLiveApp(
      {
        ...app,
        destinations: [
          ...app.destinations,
          { type: "public", uri: "*.from-trees.com" },
        ],
      },
      id,
    ),
  );
});

test("accepts the provider v4 import representation only for the isolated deletion", () => {
  const before = {
    ...app,
    account_id: account,
    domain: null,
    destinations: [],
  };
  assert.doesNotThrow(() => validateRetirementPlan(plan(before), account, id));
  for (const mutation of [
    { account_id: "other-account" },
    { name: "other app" },
    { id: "other-id" },
    { domain: "unrelated.from-trees.com/*" },
    { destinations: [{ type: "public", uri: "*.from-trees.com" }] },
  ])
    assert.throws(() =>
      validateRetirementPlan(plan({ ...before, ...mutation }), account, id),
    );
  assert.throws(() =>
    validateRetirementPlan(plan(before, ["update"]), account, id),
  );
  assert.throws(() =>
    validateRetirementPlan([...plan(before), ...plan(before)], account, id),
  );
});
