import { z } from 'zod';

// Keep the boundary values in the cursor: a row can leave the active list, be
// resolved, or change its timestamp between page requests.
const boundary = z.object({ id: z.string().min(1).max(200), at: z.string().datetime() });
export const timestampCursor = z.string().max(1000).transform((value, ctx) => {
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { parsed = null; }
  const result = boundary.safeParse(parsed);
  if (!result.success) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid page cursor. Reload the list.' });
    return z.NEVER;
  }
  return { id: result.data.id, at: new Date(result.data.at) };
});

export function encodeTimestampCursor(row: { id: string }, at: Date) {
  return JSON.stringify({ id: row.id, at: at.toISOString() });
}

export function timestampBoundary(cursor: { id: string; at: Date }, field: 'createdAt' | 'updatedAt' | 'startsAt', ascending = false, idAscending = ascending) {
  return { OR: [
    { [field]: ascending ? { gt: cursor.at } : { lt: cursor.at } },
    { [field]: cursor.at, id: idAscending ? { gt: cursor.id } : { lt: cursor.id } },
  ] };
}
