import { ApplyOptions } from '@sapphire/decorators';
import { Listener, ListenerOptions } from '@sapphire/framework';
import { deletePlayerEmbed } from '../lib/utils/music/buttonsCollector';
import type { Queue } from '../lib/utils/queue/Queue';
import Logger from '../lib/utils/logger';

@ApplyOptions<ListenerOptions>({
  name: 'musicFinish'
})
export class MusicFinishListener extends Listener {
  public override async run(
    queue: Queue,
    skipped: boolean = false,
    failed: boolean = false
  ): Promise<void> {
    if (skipped) return;
    if (failed) {
      try {
        const channel = await queue.getTextChannel();
        await channel?.send({ content: ':x: No playable tracks remain. Disconnecting.', allowedMentions: { parse: [] } });
      } catch {
        Logger.warn('Could not deliver the playback failure notice.');
      } finally {
        await queue.leave();
      }
      return;
    }
    await deletePlayerEmbed(queue);
  }
}
