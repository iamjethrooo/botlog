export class UserFacingError extends Error {}
export function commandError(error: unknown, command?: string): string;
export function externalError(error: unknown, service: string): UserFacingError;
export function dashboardError(error: unknown, action: string, mutation?: boolean): string;
