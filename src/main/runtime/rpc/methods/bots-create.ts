// `bots.create`: the owner's New bot, in Orca (desktop or phone). A bot only proposes one
// (`bots.createOffer`); creating from its card records the new bot against that card.
import type { Bot } from '../../../../shared/bot-types'
import { type BotCreateParams, BotCreate } from '../../../../shared/rpc-contract/bots-params'
import { botFirstKickoff } from '../../../../shared/bots/bot-import'
import { botMadeForWorkspacesKickoff } from '../../../../shared/bots/bot-made-for-workspaces'
import { runtimeBotChats } from '../../../bots/bot-chat-session'
import { ownerOnly } from './bots-caller-gates'
import { createBotFromShare } from '../../../bots/sharing/bot-share-create'
import { botTemplateCreation, createBotFromTemplate } from '../../../bots/bot-template-create'
import { botShareCreateDeps } from './bots-share-create-deps'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

/** Makes the bot an owner asked for, then lets it speak first; `null` skips that turn (a hand-over). */
async function createOwnerBot(
  runtime: RpcContext['runtime'],
  params: BotCreateParams,
  firstTurn: (bot: Bot) => string | null
): Promise<Bot> {
  const { fromTemplate, ...rest } = params
  const bot = fromTemplate
    ? await createBotFromTemplate(botShareCreateDeps(runtime), { ...rest, fromTemplate })
    : await runtime.bots.create(rest)
  const message = firstTurn(bot)
  if (message !== null) {
    // The bot speaks first: its first-run rules turn this into a greeting. Made for workspaces, it then
    // offers to take them over. A failed greeting leaves the bot made, so it only warns.
    runtimeBotChats(runtime)
      .sendToChat(bot.id, message, 'bot-created')
      .catch((error: unknown) => console.warn('[bots] first-run kickoff failed:', error))
  }
  return bot
}

export const BOT_CREATE_METHOD = defineMethod({
  name: 'bots.create',
  permission: 'workspace',
  params: BotCreate,
  handler: async (
    { handOff, takingOver, fromOffer, fromShare, fromTemplate, ...params },
    context
  ) => {
    const { runtime } = context
    runtime.bots.assertEnabled()
    // A bot proposes new bots (`bot create --offer`); only its owner creates one, in Orca.
    ownerOnly(
      context,
      'A bot can’t create a bot. Propose one with `orca bot create --offer`; your owner creates it from the card.'
    )
    let bot
    if (fromShare) {
      bot = await createBotFromShare(botShareCreateDeps(runtime), { ...params, fromShare })
    } else if (fromOffer) {
      if (!runtime.bots.list().some((entry) => entry.id === fromOffer.botId)) {
        throw new InvalidArgumentError('The bot that proposed this bot is gone.')
      }
      // A template offer is still made once per card, its package installed in that same step.
      const template = fromTemplate
        ? botTemplateCreation(botShareCreateDeps(runtime), { ...params, fromTemplate })
        : null
      const made = await runtime.bots.createFromOffer(
        { ...(template?.params ?? params), fromOffer },
        template?.origin,
        template?.finish
      )
      if (made.existing) {
        // Already created from this card (another window, or Create and Edit at once): that bot,
        // with no second first turn.
        if (!made.bot) {
          throw new InvalidArgumentError('A bot was already created from that card, then deleted.')
        }
        return { bot: made.bot }
      }
      bot = made.bot!
    } else {
      // Made in Hand to bot: its first turn is the hand-over, once the workspace is under its home.
      const made = await createOwnerBot(
        runtime,
        fromTemplate ? { ...params, fromTemplate } : params,
        (bot) =>
          takingOver ? null : handOff ? botMadeForWorkspacesKickoff(handOff) : botFirstKickoff(bot)
      )
      return { bot: made }
    }
    // Made in Hand to bot: its first turn is the hand-over, once the workspace is under its home.
    if (takingOver) {
      return { bot }
    }
    // The bot speaks first: its first-run rules turn this into a greeting. Made for workspaces, it then
    // offers to take them over; made from another app's bot, its first turn brings that bot over; made
    // from a link, it says whose; made from a template, it says which.
    const first = runtimeBotChats(runtime).sendToChat(
      bot.id,
      handOff ? botMadeForWorkspacesKickoff(handOff) : botFirstKickoff(bot),
      'bot-created'
    )
    first.catch((error: unknown) => console.warn('[bots] first-run kickoff failed:', error))
    return { bot }
  }
})

// `bots.createOwner`: `orca bot create --confirm` from the owner's own shell. That shell's runtime
// socket is local-cli too, which `bots.create` refuses, so the owner gets this method instead.
export const BOT_CREATE_OWNER_METHOD = defineMethod({
  name: 'bots.createOwner',
  permission: 'host-admin',
  params: BotCreate,
  handler: async (input, context) => {
    const { runtime } = context
    runtime.bots.assertEnabled()
    // A bot driving a paired host's CLI is still an agent; only the owner's own shell may create one.
    if (context.caller?.kind === 'paired-device' && context.caller.agent === true) {
      throw new InvalidArgumentError(
        'A bot can’t create a bot. Propose one with `orca bot create --offer`; your owner creates it from the card.'
      )
    }
    const { handOff } = input
    const {
      fromOffer: _fromOffer,
      fromShare: _fromShare,
      takingOver: _takingOver,
      ...params
    } = input
    return {
      bot: await createOwnerBot(runtime, params, (bot) =>
        handOff ? botMadeForWorkspacesKickoff(handOff) : botFirstKickoff(bot)
      )
    }
  }
})
