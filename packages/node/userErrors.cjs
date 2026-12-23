'use strict';

// Only deliberately authored messages may cross the exception/UI boundary.
class UserFacingError extends Error {}

function commandError(error, command) {
  if (error instanceof UserFacingError) return error.message;
  const code = error?.code ?? error?.cause?.code;
  if (code === 50013 || code === 50001) return 'Botlog lacks permission to complete this action. Ask an administrator to check its channel permissions and, for role changes, Manage Roles and its role position.';
  if (code === 10062 || code === 10015) return 'This control has expired. Run the command again to get fresh controls.';
  if ([10003, 10007, 10008, 10011].includes(code)) return 'The channel, member, message, or role is no longer available. Refresh or select another.';
  if (error?.status === 429) return 'Discord is temporarily limiting requests. Wait a moment before trying again.';
  if (error?.data?.code === 'UNAUTHORIZED') return 'Botlog could not authenticate with its application service. An administrator needs to check the service configuration.';
  if (error?.name === 'TRPCClientError' && ['BAD_REQUEST', 'NOT_FOUND', 'FORBIDDEN', 'CONFLICT', 'PRECONDITION_FAILED'].includes(error?.data?.code) && typeof error.message === 'string') return error.message;
  if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'].includes(code)) return 'Botlog could not reach a service needed for this action. Check the current result before trying again shortly.';
  if (!command) return 'Botlog could not complete this action. Check whether the change took effect before trying again.';
  const name = /^[a-z0-9_-]{1,32}$/.test(command) ? command : 'command';
  return `Botlog could not complete \`${name}\` because of an unexpected error. Check any results already posted and any affected balance or history before retrying. If it continues, contact an administrator.`;
}

function externalError(error, service) {
  if (typeof error?.name === 'string' && error.name.startsWith('DiscordAPIError')) return new UserFacingError(commandError(error));
  const code = error?.code ?? error?.cause?.code;
  if (['ECONNABORTED', 'ETIMEDOUT', 'ESOCKETTIMEDOUT'].includes(code) || ['AbortError', 'TimeoutError'].includes(error?.name) || error?.type === 'request-timeout') {
    return new UserFacingError(`The ${service} service took too long to respond. Try again shortly.`);
  }
  if ((error?.response?.status ?? error?.status) === 429) return new UserFacingError(`The ${service} service is temporarily limiting requests. Wait a moment before trying again.`);
  if (error?.response?.status || error?.status) return new UserFacingError(`The ${service} service returned an error. Try again later.`);
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET'].includes(code) || error?.type === 'system') return new UserFacingError(`Botlog could not connect to the ${service} service. Try again later.`);
  return new UserFacingError(`Botlog could not retrieve a result from the ${service} service. Try again later. If it continues, contact an administrator.`);
}

function dashboardError(error, action, mutation = false) {
  // tRPC messages are sanitized by the API formatter. Transport exceptions are not.
  if (error?.data?.code && typeof error.message === 'string') return error.message;
  return mutation
    ? `Could not confirm the ${action.toLowerCase()} action. Refresh and check the current state and any affected history before submitting again.`
    : `Could not load ${action}. Refresh the page. If this continues, contact an administrator.`;
}

module.exports = { UserFacingError, commandError, externalError, dashboardError };
