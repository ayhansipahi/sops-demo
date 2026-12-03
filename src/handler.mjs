// Returns its config and its secrets, so the demo can show where each one comes from.
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';

const secretsManager = new SecretsManagerClient();
const mask = (value) => `${String(value).slice(0, 3)}***`;

export const handler = async () => {
  // config: plain Lambda environment variables, set by infra.mjs
  const config = Object.fromEntries(
    process.env.CONFIG_KEYS.split(',').map((k) => [k, process.env[k]]),
  );

  // secrets: fetched from Secrets Manager while the app runs
  // ponytail: fetched on every invoke so the demo shows changes at once; cache with a TTL in a real app
  const { SecretString } = await secretsManager.send(
    new GetSecretValueCommand({ SecretId: process.env.SECRET_ID }),
  );
  const secrets = Object.fromEntries(
    Object.entries(JSON.parse(SecretString)).map(([k, v]) => [k, mask(v)]),
  );
  return { config, secrets };
};
