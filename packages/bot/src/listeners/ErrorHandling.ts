import { commandError } from '@bbc-bot/node/userErrors.cjs';
import { container } from '@sapphire/framework';
import type { Interaction, ContextMenuCommandInteraction } from 'discord.js';
import Logger from '../lib/utils/logger';

function logCommandFailure(message: string, commandName: string | undefined, error: unknown) {
  const details = error as {
    name?: unknown; code?: unknown; status?: unknown;
    data?: { code?: unknown; httpStatus?: unknown };
    meta?: { response?: { status?: unknown } };
    cause?: { code?: unknown };
  } | null;
  const errorType = typeof details?.name === 'string' &&
    /^(Error|TypeError|RangeError|TRPCClientError|FetchError|AbortError|HTTPError|DiscordAPIError(?:\[\d{1,9}\])?)$/.test(details.name)
    ? details.name : 'Unknown';
  const code = details?.data?.code ?? details?.code ?? details?.cause?.code;
  const knownCodes = ['PARSE_ERROR', 'BAD_REQUEST', 'INTERNAL_SERVER_ERROR', 'NOT_IMPLEMENTED',
    'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'METHOD_NOT_SUPPORTED', 'TIMEOUT', 'CONFLICT',
    'PRECONDITION_FAILED', 'PAYLOAD_TOO_LARGE', 'UNPROCESSABLE_CONTENT', 'TOO_MANY_REQUESTS',
    'CLIENT_CLOSED_REQUEST', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'];
  let safeCode: string | number | undefined;
  if (typeof code === 'number' && Number.isSafeInteger(code) && code >= 0 && code <= 999999999) {
    safeCode = code;
  } else if (typeof code === 'string' && (knownCodes.includes(code) || /^P\d{4}$/.test(code))) {
    safeCode = code;
  }
  const status = details?.meta?.response?.status ?? details?.data?.httpStatus ?? details?.status;
  const httpStatus = typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
    ? status : undefined;
  // Error messages and stacks can contain request URLs, member IDs, and credentials.
  // Log only recognized types/codes and the registered command name.
  Logger.error(message + ' ' + JSON.stringify({
    command: commandName && /^[a-z0-9_-]{1,32}$/.test(commandName) ? commandName : 'unknown',
    errorType, code: safeCode, httpStatus,
  }));
}

async function replyFailure(interaction: Interaction | ContextMenuCommandInteraction, error: unknown, commandName?: string) {
  try {
    if (interaction.isAutocomplete()) return await interaction.respond([]);
    if (!interaction.isRepliable()) return;
    const content = commandError(error, commandName);
    if (interaction.deferred) await interaction.editReply({ content, components: [] });
    else if (!interaction.replied) await interaction.reply({ content, ephemeral: true });
    else await interaction.followUp({ content, ephemeral: true });
  } catch {
    Logger.warn('Could not deliver a command error response.');
  }
}

export function ErrorListeners() {
  const client = container.client;
  client.on('chatInputCommandError', (error, { interaction, command }) => {
    logCommandFailure('Slash command failed.', command?.name, error);
    void replyFailure(interaction, error, command?.name);
  });
  client.on('contextMenuCommandError', (error, { interaction, command }) => {
    logCommandFailure('Context menu command failed.', command?.name, error);
    void replyFailure(interaction, error, command?.name);
  });
  client.on('commandAutocompleteInteractionError', (error, { interaction, command }) => {
    logCommandFailure('Command autocomplete failed.', command?.name, error);
    void replyFailure(interaction, error, command?.name);
  });
  client.on('messageCommandError', (error, { message, command }) => {
    logCommandFailure('Text command failed.', command?.name, error);
    void message.reply(commandError(error, command?.name))
      .catch(() => Logger.warn('Could not deliver a text command error response.'));
  });
  client.on('interactionHandlerError', (error, { interaction }) => {
    Logger.error('Interaction handler failed.');
    void replyFailure(interaction, error);
  });
  client.on('interactionHandlerParseError', () => Logger.error('Interaction parsing failed.'));
  client.on('commandApplicationCommandRegistryError', () => Logger.error('Command registration failed.'));
  client.on('listenerError', () => Logger.error('Bot listener failed.'));
  client.music.on('error', () => Logger.error('Audio service unavailable.'));
}
