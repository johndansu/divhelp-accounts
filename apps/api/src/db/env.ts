/** Reads a required setting, with a message that says where to set it. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`Set ${name} in .env (see .env.example).`);
  }
  return value;
}
