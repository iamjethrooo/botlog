import { TRPCError } from "@trpc/server";

export async function discordRequest<T>(url: string, init: RequestInit, action: string): Promise<T> {
  let response: Response;
  try {
    response = await globalThis.fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(8000), redirect: 'error' });
  } catch {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `${action}: Discord could not be reached` });
  }

  if (!response.ok) {
    let discordCode: number | undefined;
    try {
      const body = await response.json() as { message?: string; code?: number };
      discordCode = typeof body.code === "number" ? body.code : undefined;
    } catch { /* Discord may return an empty or non-JSON error body. */ }
    const code = response.status === 401 ? "UNAUTHORIZED" :
      response.status === 403 ? "FORBIDDEN" :
      response.status === 404 ? "NOT_FOUND" :
      response.status === 429 ? "TOO_MANY_REQUESTS" : "INTERNAL_SERVER_ERROR";
    throw new TRPCError({ code, message: `${action}: ${response.status === 403 ? 'Botlog lacks the required Discord permissions. Ask an administrator to check channel permissions and role position.' : response.status === 404 ? 'The Discord channel, role, member, or message is no longer available. Refresh or select another.' : response.status === 429 ? 'Discord is temporarily limiting requests. Wait a moment before trying again.' : response.status === 401 ? 'Botlog could not authenticate with Discord. Ask an administrator to check the integration configuration.' : 'Discord returned an error. Check the result before trying again.'}`,
      cause: { discordCode } });
  }

  if (response.status === 204) return undefined as T;
  try {
    return await response.json() as T;
  } catch {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `${action}: Discord returned an invalid response` });
  }
}
