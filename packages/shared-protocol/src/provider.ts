import { z } from 'zod';
import { isoDateTimeSchema, nonEmptyStringSchema, nonNegativeIntegerSchema } from './common.js';

export const providerIdSchema = nonEmptyStringSchema;

export const providerKindSchema = z.enum(['cloud', 'cli', 'local', 'custom']);
export type ProviderKind = z.infer<typeof providerKindSchema>;

/**
 * Health states tracked by the orchestrator. `unconfigured` means the provider has no
 * credentials (or CLI binary) yet; `disabled` is a user choice; `error` is a transient
 * non-quota failure that has not crossed a cooldown boundary.
 */
export const providerHealthStateSchema = z.enum([
  'healthy',
  'rate_limited',
  'quota_exhausted',
  'unconfigured',
  'error',
  'disabled',
]);
export type ProviderHealthState = z.infer<typeof providerHealthStateSchema>;

export const providerStatusSchema = z
  .object({
    providerId: providerIdSchema,
    displayName: nonEmptyStringSchema.optional(),
    kind: providerKindSchema,
    state: providerHealthStateSchema,
    model: nonEmptyStringSchema.optional(),
    retryAfter: isoDateTimeSchema.nullable().optional(),
    lastError: nonEmptyStringSchema.optional(),
    consecutiveFailures: nonNegativeIntegerSchema.default(0),
    updatedAt: isoDateTimeSchema,
  })
  .strict();

export type ProviderStatus = z.infer<typeof providerStatusSchema>;
export type ProviderStatusInput = z.input<typeof providerStatusSchema>;

export const fallbackChainConfigSchema = z
  .object({
    chain: z
      .array(providerIdSchema)
      .min(1, 'Fallback chain must contain at least one provider')
      .refine((ids) => new Set(ids).size === ids.length, {
        message: 'Fallback chain must not contain duplicate providers',
      }),
  })
  .strict();

export type FallbackChainConfig = z.infer<typeof fallbackChainConfigSchema>;
