import * as fs from 'fs';
import { DiscordAPIError, type TextChannel } from 'discord.js';
import { topicFile } from './topicState';

type Delivery = { nextAt: number; phase?: 'sending' | 'sent'; nonce?: string; topic?: string; source?: string; remaining?: string };

export async function sendScheduledTopic(channel: TextChannel, now = Date.now()) {
  const file = topicFile();
  const journal = file + '.delivery.json';
  const write = (target: string, text: string) => {
    fs.writeFileSync(target + '.tmp', text, 'utf8');
    fs.renameSync(target + '.tmp', target);
  };
  const save = (state: Delivery) => write(journal, JSON.stringify(state));
  let state: Delivery = fs.existsSync(journal) ? JSON.parse(fs.readFileSync(journal, 'utf8')) : { nextAt: 0 };
  if (!Number.isFinite(state.nextAt)) throw Error('Invalid topic delivery state.');
  if (now < state.nextAt && !state.phase) return state.nextAt;
  if (!state.phase) {
    if (!fs.existsSync(file)) return now + 3 * 60 * 60 * 1000;
    const source = fs.readFileSync(file, 'utf8');
    const topics = source.split(/\r?\n/).filter(line => line.trim());
    if (!topics.length) {
      state = { nextAt: now + 3 * 60 * 60 * 1000 }; save(state); return state.nextAt;
    }
    const index = Math.floor(Math.random() * topics.length);
    const [topic] = topics.splice(index, 1);
    state = { nextAt: now + 3 * 60 * 60 * 1000, phase: 'sending', nonce: String(now), topic, source, remaining: topics.join('\n') };
    save(state);
    try {
      await channel.send({ content: state.topic!, nonce: state.nonce, enforceNonce: true, allowedMentions: { parse: [] } });
    } catch (error) {
      if (error instanceof DiscordAPIError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        save({ nextAt: now + 30000 });
      }
      throw error;
    }
    state.phase = 'sent'; save(state);
  } else if (state.phase === 'sending') {
    const recent = await channel.messages.fetch({ limit: 100 });
    if (!recent.some(message => message.author.id === channel.client.user.id && String(message.nonce) === state.nonce)) {
      throw Error('Topic delivery is uncertain. Inspect the channel and delivery journal before retrying.');
    }
    state.phase = 'sent'; save(state);
  }
  // Recovery repeats the same queue write, rather than removing another matching topic.
  const current = fs.readFileSync(file, 'utf8');
  if (current === state.source) write(file, state.remaining!);
  else if (current !== state.remaining) throw Error('The topic queue changed during delivery; operator review is required.');
  save({ nextAt: state.nextAt });
  return state.nextAt;
}
