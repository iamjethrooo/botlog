import { ApplyOptions } from '@sapphire/decorators';
import { Command, type CommandOptions, type ApplicationCommandRegistry } from '@sapphire/framework';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder,
  escapeMarkdown, inlineCode, type ChatInputCommandInteraction, type Message,
  type MessageComponentInteraction, type MessageEditOptions,
} from 'discord.js';
import { trpcNode } from '../../trpc';
import { isStopping, trackCollector, trackWork } from '../../lib/lifecycle';

type ShopPage = Awaited<ReturnType<typeof trpcNode.item.page.query>>;
type ShopState = { page: number; data: ShopPage; selectedId?: number };
const pageSize = 4;

async function showShop(source: ChatInputCommandInteraction | Message) {
  const interaction = 'deferReply' in source ? source : null;
  if (interaction && !interaction.deferred && !interaction.replied) await interaction.deferReply();
  const prefix = process.env.PREFIX?.trim();
  const shopCommand = prefix ? `${prefix} shop` : '/shop';
  const buyCommand = prefix ? `${prefix} buy` : '/buy';
  const controls = `shop:${source.id}:`;
  const [firstPage, configuredCoin] = await Promise.all([
    trpcNode.item.page.query({ page: 0 }), trpcNode.setting.getByKey.mutate({ key: 'coinEmoji' }),
  ]);
  const coinEmoji = String(configuredCoin || '🪙').slice(0, 100);
  let state: ShopState = { page: 0, data: firstPage };
  let busy = false, closed = false;
  const number = (value: number) => value.toLocaleString('en-US');
  const price = (item: ShopPage['items'][number]) => item.percentage
    ? `${number(item.buyPrice)}% of your balance` : `${coinEmoji}${number(item.buyPrice)}`;
  const stock = (item: ShopPage['items'][number]) => item.stock < 0
    ? undefined : item.stock === 0 ? 'Sold out' : `${number(item.stock)} in stock`;

  function payload(view: ShopState) {
    const selected = view.data.items.find(item => item.id === view.selectedId);
    const embed = new EmbedBuilder().setColor('#9096e6');
    const components: (ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>)[] = [];
    if (selected) {
      const shopNumber = view.page * pageSize + view.data.items.indexOf(selected) + 1;
      const example = prefix ? `${buyCommand} ${selected.name}` : `${buyCommand} item:${selected.name}`;
      const numberedExample = prefix ? `${buyCommand} ${shopNumber}` : `${buyCommand} item:${shopNumber}`;
      embed.setTitle(`${selected.emoji ?? ''} ${escapeMarkdown(selected.name)}`.trim().slice(0, 256))
        .setDescription((selected.description || 'No description available.').slice(0, 4096))
        .addFields({ name: 'Price', value: price(selected), inline: true });
      const availability = stock(selected);
      if (availability) embed.addFields({ name: 'Stock', value: availability, inline: true });
      embed.addFields({ name: 'Purchase', value: `${inlineCode(example)} or ${inlineCode(numberedExample)}` });
      components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder()
        .setCustomId(controls + 'back').setLabel('Back to catalog').setStyle(ButtonStyle.Secondary)));
    } else {
      const lines = view.data.items.map((item, index) => {
        const availability = stock(item);
        const heading = `**${view.page * pageSize + index + 1}. ${item.emoji ?? ''} ${escapeMarkdown(item.name)}** | ${price(item)}${availability ? ` · ${availability}` : ''}`;
        // Four bounded summaries fit in one embed; details retain the full text.
        const description = item.description?.replace(/\s+/g, ' ').trim() || 'No description available.';
        const summary = description.length > 450 ? description.slice(0, 449) + '…' : description;
        return `${heading}\n${summary}`;
      });
      embed.setTitle('🛍️ Botlog Shop').setDescription(
        (lines.length ? lines.join('\n\n') : 'No items are available in the shop.') +
        `\n\nPurchase by name or shop number with ${inlineCode(buyCommand)}.`);
      // Older APIs still supply bounded pages; totals are an additive enhancement.
      const total = view.data.total;
      embed.setFooter({ text: typeof total === 'number'
        ? `Page ${view.page + 1} of ${Math.max(1, Math.ceil(total / pageSize))} · ${number(total)} ${total === 1 ? 'item' : 'items'}`
        : `Page ${view.page + 1}` });
      if (view.data.items.length) components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(controls + 'item').setPlaceholder('View an item…')
          .setMinValues(1).setMaxValues(1).addOptions(view.data.items.map((item, index) => ({
            label: `${view.page * pageSize + index + 1}. ${item.name}`.slice(0, 100), value: String(item.id),
          })))));
      if (view.data.items.length || view.page > 0) components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(controls + 'previous').setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(view.page === 0),
        new ButtonBuilder().setCustomId(controls + 'next').setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(!view.data.hasMore)));
    }
    return { embeds: [embed], components, allowedMentions: { parse: [] as [] } };
  }

  const message = interaction ? await interaction.editReply(payload(state)) : await (source as Message).reply(payload(state));
  const userId = interaction ? interaction.user.id : (source as Message).author.id;
  let edits: Promise<unknown> = Promise.resolve();
  function editMessage(value: MessageEditOptions) {
    // Expiry cleanup follows any in-flight edit so it cannot restore dead controls.
    const edit = edits.then(() => message.edit({ ...value, components: closed ? [] : value.components }));
    edits = edit.catch(() => {});
    return edit;
  }
  const collector = trackCollector(message.createMessageComponentCollector({
    time: 120000,
    filter: component => component.isStringSelectMenu()
      ? component.customId === controls + 'item'
      : component.isButton() && ['previous', 'next', 'back'].some(action => component.customId === controls + action),
  }));

  async function loadPage(page: number): Promise<ShopState> {
    let data = await trpcNode.item.page.query({ page });
    if (typeof data.total === 'number') {
      const lastPage = Math.max(0, Math.ceil(data.total / pageSize) - 1);
      if (page > lastPage) { page = lastPage; data = await trpcNode.item.page.query({ page }); }
    }
    return { page, data };
  }

  async function handleComponent(component: MessageComponentInteraction) {
    if (closed || isStopping()) return;
    if (component.user.id !== userId) {
      await component.reply({ content: `Run ${inlineCode(shopCommand)} to browse your own catalog.`, ephemeral: true });
      return;
    }
    if (busy) { await component.deferUpdate(); return; }
    busy = true;
    try {
      await component.deferUpdate();
      let next: ShopState;
      if (component.isStringSelectMenu()) {
        const id = Number(component.values[0]);
        if (state.selectedId !== undefined || !state.data.items.some(item => item.id === id)) {
          await component.followUp({ content: 'This view has changed. Use its current controls.', ephemeral: true });
          return;
        }
        next = await loadPage(state.page);
        if (!next.data.items.some(item => item.id === id)) {
          await component.followUp({ content: `That item is no longer on this page. Run ${inlineCode(shopCommand)} again to refresh the catalog.`, ephemeral: true });
          return;
        }
        next.selectedId = id;
      } else if (component.customId === controls + 'back') {
        if (state.selectedId === undefined) return;
        next = await loadPage(state.page);
      } else {
        if (state.selectedId !== undefined) return;
        const forward = component.customId === controls + 'next';
        if ((forward && !state.data.hasMore) || (!forward && state.page === 0)) return;
        next = await loadPage(state.page + (forward ? 1 : -1));
      }
      if (closed || isStopping()) return;
      await editMessage(payload(next));
      state = next;
    } catch {
      await component.followUp({ content: 'Botlog could not update the shop display. Reopen the shop to see current items and prices.', ephemeral: true }).catch(() => {});
    } finally { busy = false; }
  }
  collector.on('collect', component => trackWork(handleComponent(component)).catch(() => {
    console.error('Shop controls could not be acknowledged.');
  }));
  collector.on('end', () => {
    closed = true;
    return trackWork(editMessage({ components: [] })).catch(() => {
      console.error('Expired shop controls could not be removed.');
    });
  });
}
@ApplyOptions<CommandOptions>({ name: 'shop', description: 'Browse the shared shop.', preconditions: ['GuildOnly', 'inBotChannel'] })
export class ShopCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) { return showShop(interaction); }
  public override async messageRun(message: Message) { return showShop(message); }
  public override registerApplicationCommands(registry: ApplicationCommandRegistry) {
    registry.registerChatInputCommand({ name: this.name, description: this.description });
  }
}
