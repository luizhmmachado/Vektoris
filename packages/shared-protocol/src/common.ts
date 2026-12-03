import { z } from 'zod';

/**
 * All timestamps crossing a process/transport boundary use ISO-8601 UTC strings.
 * Internal engines convert to epoch milliseconds at their edges.
 */
export const isoDateTimeSchema = z.string().datetime({ offset: true });

export const nonEmptyStringSchema = z.string().trim().min(1);

export const idSchema = nonEmptyStringSchema;

export const positiveIntegerSchema = z.number().int().positive();

export const nonNegativeIntegerSchema = z.number().int().nonnegative();

export const uniqueStringArraySchema = z
  .array(nonEmptyStringSchema)
  .refine((values) => new Set(values).size === values.length, {
    message: 'Array must not contain duplicate values',
  });

export type IsoDateTime = z.infer<typeof isoDateTimeSchema>;
