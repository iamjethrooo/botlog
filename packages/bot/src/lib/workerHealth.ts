import { trpcNode } from '../trpc';

type Worker = 'schedules' | 'giveaways' | 'recovery' | 'rooms' | 'color_roles';
export async function runWorker<T>(name: Worker, work: () => Promise<T>): Promise<T> {
  const report = async (phase: 'start' | 'success' | 'failure') => {
    try { await trpcNode.operations.heartbeat.mutate({ guildId: process.env.GUILD_ID!, name, phase }); }
    catch { /* Monitoring cannot prevent recovery work during an API outage. */ }
  };
  await report('start');
  try {
    const result = await work();
    await report('success');
    return result;
  } catch (error) {
    await report('failure');
    throw error;
  }
}
