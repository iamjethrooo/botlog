import { z } from 'zod';

// Zod's size cap rejects oversized lists early. The scalar precheck also stops
// malformed lists at their first bad entry, rather than allocating an issue
// for every entry before a procedure's authorization handler can run.
// Use synchronous element schemas without side effects here.
export function boundedArray<Schema extends z.ZodType>(element: Schema, maximum: number, minimum = 0) {
  return z.custom<z.input<Schema>[]>(value => {
    if (!Array.isArray(value) || value.length < minimum || value.length > maximum) return false;
    // for..of also visits sparse entries as undefined; Array.every skips them.
    for (const item of value) if (!element.safeParse(item).success) return false;
    return true;
  }, {
    message: `Provide between ${minimum} and ${maximum} valid list entries.`,
  }).pipe(z.array(element).min(minimum).max(maximum));
}
