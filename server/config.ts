export interface Config {
  port: number;
  databaseUrl: string;
  adminUsername: string;
  adminPassword: string;
}

const MIN_ADMIN_PASSWORD_LENGTH = 12;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT is not a valid port: ${env.PORT}`);
  const adminPassword = required(env, 'ADMIN_PASSWORD');
  if (adminPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
    throw new Error(`ADMIN_PASSWORD needs at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`);
  }
  return {
    port,
    databaseUrl: required(env, 'DATABASE_URL'),
    adminUsername: required(env, 'ADMIN_USERNAME'),
    adminPassword,
  };
}

export function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
