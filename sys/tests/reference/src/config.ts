import { resolve } from 'node:path';
import { z } from 'zod';

const vaultSchema = z.object({
  name: z.string().optional(),
  description: z.string().default(''),
  path: z.string().min(1),
});

const configSchema = z.object({
  server: z.object({ host: z.string().default('127.0.0.1'), port: z.number().int().min(1).max(65535).default(8300) }).default({}),
  data_dir: z.string().min(1).default('..'),
  vaults: z.record(z.string().regex(/^[a-zA-Z0-9_-]+$/).refine(id => id !== 'default', 'default is reserved'), vaultSchema).default({}),
  search: z.object({ results_per_page: z.number().int().min(1).max(100).default(20) }).default({}),
});

export type Config = z.infer<typeof configSchema>;

export function createConfig(input: unknown = {}, base = process.cwd()): Config {
  const result = configSchema.safeParse(input);
  if (!result.success) throw new Error(`Invalid configuration: ${result.error.issues.map(i => i.path.join('.') + ' ' + i.message).join('; ')}`);
  const config = result.data;
  config.data_dir = resolve(base, config.data_dir);
  for (const vault of Object.values(config.vaults)) vault.path = resolve(base, vault.path);
  return config;
}
