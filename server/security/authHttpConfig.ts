// Explicitly local-only HTTP pilot. Production and reverse proxies are not supported here.
export interface LocalAuthHttpOptions {
  readonly origin: string;
  readonly throttleKey: Buffer;
}
export function loadLocalAuthHttpOptions(
  env: Record<string, string | undefined>, host: string, port: number,
  nodeEnv: string, databaseConfigured: boolean
): LocalAuthHttpOptions | undefined {
  if (env.AUTH_HTTP_ENABLED === undefined || env.AUTH_HTTP_ENABLED === 'false') return undefined;
  if (env.AUTH_HTTP_ENABLED !== 'true' || nodeEnv !== 'development'
      || (env.NODE_ENV !== undefined && env.NODE_ENV !== 'development')
      || host !== '127.0.0.1' || !Number.isInteger(port) || port < 1 || port > 65535
      || !databaseConfigured) throw new Error('Auth HTTP requires explicit local development configuration');
  const key = env.AUTH_THROTTLE_KEY;
  if (typeof key !== 'string' || !/^[0-9a-fA-F]{64}$/.test(key) || key.length !== 64)
    throw new Error('Auth HTTP requires a stable 32-byte hex throttle key');
  return { origin: new URL(`http://127.0.0.1:${port}`).origin, throttleKey: Buffer.from(key, 'hex') };
}
