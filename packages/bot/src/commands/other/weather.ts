import { ApplyOptions } from '@sapphire/decorators';
import { Command, type ApplicationCommandRegistry, type Args, type CommandOptions } from '@sapphire/framework';
import { ApplicationCommandOptionType, EmbedBuilder, type ChatInputCommandInteraction, type Message } from 'discord.js';
import fetch from 'node-fetch';

async function weather(city: string) {
  if (!process.env.WEATHER_API) return { content: 'Weather is not configured. Ask the bot operator to add the weather API key.' };
  const url = new URL('https://api.openweathermap.org/data/2.5/weather');
  url.search = new URLSearchParams({ q: city + ',ph', units: 'metric', appid: process.env.WEATHER_API }).toString();
  try {
    const response = await fetch(url, { ...({ timeout: 8000 }), timeout: 8000, size: 2000000 });
    if (response.status === 404) return { content: 'That location could not be found. Try a nearby city.' };
    if (!response.ok) return { content: 'The weather service is unavailable. Try again later.' };
    const data = await response.json() as { name: string; sys: { country: string }; weather: { main: string; description: string }[];
      main: { temp: number; feels_like: number; humidity: number }; wind: { speed: number } };
    if (!data.weather?.[0] || !data.main || !data.wind || !data.sys) throw Error('Invalid weather response');
    return { embeds: [new EmbedBuilder().setTitle(data.name + ', ' + data.sys.country).setColor('#9096e6')
      .setDescription(data.weather[0].description).addFields(
        { name: 'Temperature', value: data.main.temp + ' °C', inline: true },
        { name: 'Feels like', value: data.main.feels_like + ' °C', inline: true },
        { name: 'Wind', value: Math.round(data.wind.speed * 3.6) + ' km/h', inline: true },
        { name: 'Humidity', value: data.main.humidity + '%', inline: true }).setTimestamp()] };
  } catch {
    return { content: 'The weather service did not respond. Try again later.' };
  }
}

@ApplyOptions<CommandOptions>({ name: 'weather', description: 'Check the weather in a Philippine city.' })
export class WeatherCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply();
    return interaction.editReply(await weather(interaction.options.getString('city', true)));
  }
  public override async messageRun(message: Message, args: Args) {
    const city = await args.rest('string').catch(() => '');
    return message.reply(city.trim() ? await weather(city) : { content: 'Please provide a city.' });
  }
  public override registerApplicationCommands(registry: ApplicationCommandRegistry) {
    registry.registerChatInputCommand({ name: this.name, description: this.description, options: [
      { type: ApplicationCommandOptionType.String, name: 'city', description: 'A Philippine city.', required: true },
    ] });
  }
}
