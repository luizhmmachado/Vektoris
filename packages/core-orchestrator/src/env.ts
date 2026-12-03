export type EnvRecord = Record<string, string | undefined>;

export function resolveEnvValue(
  names: readonly string[],
  env: EnvRecord = process.env,
): string | undefined {
  for (const name of names) {
    const value = env[name];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}
