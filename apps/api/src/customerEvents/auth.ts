import { decryptSecrets, encryptSecrets } from "../lib/crypto/secrets";
import type { Env } from "../lib/types";
import { nowISO } from "../lib/utils";
import { EventError, scopes, type Producer } from "./contract";

export type ProducerRow = {
  id: string;
  workspace_id: string;
  display_name: string;
  is_active: number;
  secrets_key_id: string;
  secrets_ciphertext: string;
  token_version: number;
};

type Secret = Producer & { digest: string | null };

function permissions(input: unknown) {
  if (
    !Array.isArray(input) ||
    !input.length ||
    input.length > scopes.length ||
    !input.every((value) => scopes.includes(value)) ||
    new Set(input).size !== input.length
  )
    throw new EventError("invalid_scopes", 422, "scopes");
  return [...input] as string[];
}

async function digest(token: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function credential(id: string) {
  const random = crypto.getRandomValues(new Uint8Array(32));
  return id + "." + Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function secret(env: Env, row: ProducerRow): Promise<Secret> {
  const data: Secret = JSON.parse(
    await decryptSecrets(env, row.secrets_key_id, row.secrets_ciphertext)
  );
  if (
    data.integrationId !== row.id ||
    data.workspaceId !== row.workspace_id ||
    data.producer !== row.display_name
  )
    throw new EventError("producer_configuration_error", 503);
  return data;
}

export async function authenticateProducer(request: Request, env: Env): Promise<Producer> {
  const invalid = new EventError("invalid_integration_credential", 401);
  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer ([a-f0-9-]{36}\.[a-f0-9]{64})$/i)?.[1];
  if (!token) throw invalid;
  const row = await env.DB.prepare(
    "SELECT * FROM integrations WHERE id=? AND provider='event_producer' AND is_active=1"
  )
    .bind(token.slice(0, 36))
    .first<ProducerRow>();
  if (!row) throw invalid;
  const { digest: expected, ...identity } = await secret(env, row);
  const received = await digest(token);
  if (!expected || expected.length !== received.length) throw invalid;
  let diff = 0;
  for (let i = 0; i < received.length; i++) diff |= received.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff) throw invalid;
  return identity;
}

export async function issueProducer(
  env: Env,
  workspaceId: string,
  producer: string,
  requested: readonly string[]
) {
  if (typeof producer !== "string" || !/^[a-z][a-z0-9._-]{0,63}$/.test(producer))
    throw new EventError("invalid_producer", 422, "producer");
  const id = crypto.randomUUID();
  const identity: Producer = {
    workspaceId,
    integrationId: id,
    producer,
    scopes: permissions(requested),
  };
  const token = credential(id);
  const encrypted = await encryptSecrets(
    env,
    JSON.stringify({ ...identity, digest: await digest(token) })
  );
  const now = nowISO();
  const created = await env.DB.prepare(
    `INSERT INTO integrations (id,workspace_id,provider,environment,external_account_id,display_name,
      secrets_key_id,secrets_ciphertext,is_active,created_at,updated_at)
     SELECT ?,id,'event_producer','production',?,?,?,?,1,?,? FROM workspaces WHERE id=?`
  )
    .bind(id, id, producer, encrypted.keyId, encrypted.ciphertext, now, now, workspaceId)
    .run();
  if (!created.meta.changes) throw new EventError("workspace_not_found", 404);
  return { ...identity, credential: token };
}

export async function producerSettings(env: Env, row: ProducerRow) {
  const { digest, ...identity } = await secret(env, row);
  return {
    ...identity,
    version: row.token_version,
    enabled: Boolean(row.is_active),
    revoked: !digest,
  };
}

export async function updateProducer(env: Env, row: ProducerRow, body: Record<string, unknown>) {
  const data = await secret(env, row);
  if (body.version !== row.token_version) throw new EventError("refresh_producer", 409);
  let enabled = Boolean(row.is_active);
  let token: string | undefined;
  switch (body.action) {
    case "permissions":
      data.scopes = permissions(body.scopes);
      break;
    case "rotate":
      token = credential(row.id);
      data.digest = await digest(token);
      break;
    case "revoke":
      enabled = false;
      data.digest = null;
      break;
    case "enable":
      if (!data.digest) throw new EventError("rotate_before_enabling", 409);
      enabled = true;
      break;
    case "disable":
      enabled = false;
      break;
    default:
      throw new EventError("invalid_action", 422, "action");
  }
  const encrypted = await encryptSecrets(env, JSON.stringify(data));
  const result = await env.DB.prepare(
    `UPDATE integrations SET is_active=?,secrets_key_id=?,secrets_ciphertext=?,updated_at=?,
     token_version=token_version+1 WHERE id=? AND workspace_id=? AND provider='event_producer' AND token_version=?`
  )
    .bind(
      Number(enabled),
      encrypted.keyId,
      encrypted.ciphertext,
      nowISO(),
      row.id,
      row.workspace_id,
      row.token_version
    )
    .run();
  if (!result.meta.changes) throw new EventError("refresh_producer", 409);
  return { integrationId: row.id, credential: token };
}
