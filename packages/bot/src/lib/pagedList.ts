import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder, type ChatInputCommandInteraction, type ButtonInteraction, type Message } from 'discord.js';
import { trackCollector, isStopping } from './lifecycle';

type Page = { lines: string[]; hasMore: boolean; footer?: string };
export async function pagedList(source: ChatInputCommandInteraction | ButtonInteraction | Message, title: string, fetchPage: (page: number) => Promise<Page>) {
  const interaction = 'deferReply' in source ? source : null;
  if (interaction && !interaction.deferred && !interaction.replied) await interaction.deferReply();
  let page = 0, busy = false;
  let data = await fetchPage(page);
  const payload = () => ({
    embeds: [new EmbedBuilder().setTitle(title).setColor('#9096e6').setDescription(data.lines.join('\n').slice(0, 4096) || 'Nothing to show yet.')
      .setFooter({ text: 'Page ' + (page + 1) + (data.footer ? ' · ' + data.footer : '') })],
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(source.id + ':previous').setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
      new ButtonBuilder().setCustomId(source.id + ':next').setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(!data.hasMore))],
    allowedMentions: { parse: [] as [] },
  });
  const message = interaction ? await interaction.editReply(payload()) : await (source as Message).reply(payload());
  const userId = interaction ? interaction.user.id : (source as Message).author.id;
  const collector = trackCollector(message.createMessageComponentCollector({ componentType: ComponentType.Button, time: 120000 }));
  collector.on('collect', async button => {
    if (isStopping()) return;
    if (button.user.id !== userId) { await button.reply({ content: 'Run the command yourself to browse this list.', ephemeral: true }); return; }
    if (busy) { await button.deferUpdate(); return; }
    busy = true;
    try {
      await button.deferUpdate();
      const next = button.customId.endsWith(':next') ? page + 1 : Math.max(0, page - 1);
      const loaded = await fetchPage(next);
      page = next; data = loaded;
      await button.editReply(payload());
    } catch {
      await button.followUp({ content: 'Botlog could not load this page. Try the page control again shortly, or rerun the command.', ephemeral: true }).catch(() => {});
    } finally { busy = false; }
  });
  collector.on('end', () => { void message.edit({ components: [] }).catch(() => {}); });
}
