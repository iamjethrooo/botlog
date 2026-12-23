import { UserFacingError, externalError, commandError } from '@bbc-bot/node/userErrors.cjs';
import { runGuildSlash, messageContext, type CommandContext } from '../../lib/commandContext';
import { ApplyOptions } from '@sapphire/decorators';
import {
    ApplicationCommandRegistry,
    Command,
    CommandOptions
} from '@sapphire/framework';
import { AttachmentBuilder, ChatInputCommandInteraction, Message, TextChannel } from 'discord.js';
import fetch from "node-fetch";
import sharp from "sharp";
import { parse } from "node-html-parser";

const url = "http://www.fortunecookiemessage.com";

async function getFortune(message: CommandContext) {
    try {
        const resp = await fetch(url, { timeout: 8000, size: 2000000 }).catch(error => { throw externalError(error, 'fortune website'); });
        if (!resp.ok) throw new UserFacingError('The fortune website returned an error, so Botlog could not retrieve your fortune. Try again later.');
        const html = await resp.text();
        const root = parse(html);

        const fortune = root.querySelector("#fortuneText")?.text.trim();
        if (!fortune) throw new UserFacingError('The fortune website did not contain a readable fortune. Its page format may have changed. Please report this to an administrator.');

        const hanzi = root.querySelector("#hanzi")?.text.trim() ?? "";
        const meaning = root.querySelector("#meaning")?.text.trim() ?? "";
        const numbers = root.querySelector("#numbers")?.text.trim() ?? "";


        /* Learn Chinese: Telephone = Dian-hua
        Lucky numbers (Lotto): 36-55-04-26-34-52
        Daily numbers (Pick3): 027 */

        const formatted = [
            hanzi && meaning ? `Learn Chinese: ${hanzi}: ${meaning}` : null,
            numbers ? `Lucky numbers: ${numbers}` : null,
        ].filter(Boolean).join("\n");

        const imgPng = await fortuneProcess(fortune).catch(() => { throw new UserFacingError('Botlog retrieved your fortune but could not create the cookie image. Please report this to an administrator.'); });
        const attachment = new AttachmentBuilder(imgPng, { name: `cookie_${message.author.id}.png` });
        await (message.channel as TextChannel).send({ content: "Your fortune is:", files: [attachment] });

        if (formatted) await (message.channel as TextChannel).send(formatted);
    } catch (err) {
        throw new UserFacingError(commandError(err, 'tsujiura'));
    }
}

function escapeSvg(text: string): string {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

const imagePath = 'src/images/cookie.png';

async function fortuneProcess(fortune: string): Promise<Buffer> {
    const words = fortune.split(" ");
    const line1 = words.slice(0, 5).join(" ");
    const line2 = words.slice(5, 10).join(" ");
    const line3 = words.slice(10).join(" ");

    const textSvg = `
    <svg width="400" height="80" xmlns="http://www.w3.org/2000/svg">
      <style>
        .fortune { fill: black; font-size: 15px; font-family: 'FortuneCookieNF', sans-serif; }
      </style>
      <text x="220" y="20" text-anchor="middle" class="fortune">${escapeSvg(line1)}</text>
      <text x="220" y="40" text-anchor="middle" class="fortune">${escapeSvg(line2)}</text>
      <text x="220" y="60" text-anchor="middle" class="fortune">${escapeSvg(line3)}</text>
    </svg>
  `;

    return await sharp(imagePath)
        .composite([{ input: Buffer.from(textSvg), top: 160, left: 0 }])
        .png()
        .toBuffer();
}

@ApplyOptions<CommandOptions>({
    name: 'tsujiura',
    aliases: ['senbei'],
    description: 'Retrieves a random fortune cookie.'
})
export class TsujiuraCommand extends Command {


    public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return runGuildSlash(interaction, source => this.execute(source));
  }

    public override async messageRun(message: Message) {
    return this.execute(messageContext(message));
  }

  private async execute(message: CommandContext) {
        return await getFortune(message);
    }

    public override registerApplicationCommands(
        registery: ApplicationCommandRegistry
    ): void {
        registery.registerChatInputCommand({
            name: this.name,
            description: this.description,
      options: [],});
    }
}
