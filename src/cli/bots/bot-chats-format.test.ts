import { describe, expect, it } from 'vitest'
import type { BotChatRow } from '../../shared/bots/bot-chat-row'
import { formatBotChats } from './bot-chats-format'

function chat(id: string, lastActivityAt: number, pending?: number): BotChatRow {
  return {
    id,
    title: id,
    lastActivityAt,
    lastAsked: null,
    lastSaid: null,
    home: false,
    self: false,
    closed: false,
    ...(pending === undefined ? {} : { pending })
  }
}

describe('orca bot chats', () => {
  it('shows queued mail and lists those chats first', () => {
    const text = formatBotChats(
      {
        bot: 'Docs',
        chats: [chat('busy', 300), chat('waiting', 200, 2), chat('idle', 100)]
      },
      Date.now()
    )

    expect(text).toContain('pending=2')
    expect(text.indexOf('chat:waiting')).toBeLessThan(text.indexOf('chat:busy'))
    expect(text.indexOf('chat:waiting')).toBeLessThan(text.indexOf('chat:idle'))
    expect(text).not.toContain('pending=0')
  })
})
