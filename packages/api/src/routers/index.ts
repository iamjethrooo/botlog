import { t } from '../trpc';

import { userRouter } from './user';
import { guildRouter } from './guild';
import { channelRouter } from './channel';
import { commandRouter } from './command';
import { hubRouter } from './hub';
import { reminderRouter } from './reminder';
import { itemRouter } from './item';
import { inventoryRouter } from './inventory';
import { starboardMessageRouter } from './starboardMessage';
import { giveawayRouter } from './giveaway';
import { settingRouter } from './setting';
import { robLogRouter } from './robLog';
import { holdupLogRouter } from './holdupLog';
import { economyGameRouter } from './economyGame';
import { economyPaymentRouter } from './economyPayment';
import { economyReportRouter } from './economyReport';
import { memberRouter } from './member';
import { setupRouter } from './setup';
import { scheduleRouter } from './schedule';
import { communityRouter } from './community';
import { recoveryRouter } from './recovery';
import { operationsRouter } from './operations';
import { colorRoleRouter } from './colorRole';
import { staffRouter } from './staff';
import { rulesRouter } from './rules';
import { eventsRouter } from './events';
import { questsRouter } from './quests';
import { attentionRouter } from './attention';

/**
 * Create your application's root router
 * If you want to use SSG, you need export this
 * @link https://trpc.io/docs/ssg
 * @link https://trpc.io/docs/router
 */

export const appRouter = t.router({
  user: userRouter,
  guild: guildRouter,
  channel: channelRouter,
  command: commandRouter,
  hub: hubRouter,
  reminder: reminderRouter,
  item: itemRouter,
  inventory: inventoryRouter,
  starboardMessage: starboardMessageRouter,
  giveaway: giveawayRouter,
  setting: settingRouter,
  robLog: robLogRouter,
  holdupLog: holdupLogRouter,
  economyGame: economyGameRouter,
  economyPayment: economyPaymentRouter,
  economyReport: economyReportRouter,
  member: memberRouter,
  setup: setupRouter,
  schedule: scheduleRouter,
  community: communityRouter,
  recovery: recoveryRouter,
  operations: operationsRouter,
  colorRole: colorRoleRouter,
  staff: staffRouter,
  rules: rulesRouter,
  events: eventsRouter,
  quests: questsRouter,
  attention: attentionRouter,
});

export type AppRouter = typeof appRouter;
