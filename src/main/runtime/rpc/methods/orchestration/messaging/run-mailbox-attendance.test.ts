import { describe, expect, it } from 'vitest'
import { runMailboxUnattended, type RunMailboxAttendance } from './run-mailbox-attendance'

const attendance = (input: Partial<RunMailboxAttendance>): RunMailboxAttendance => ({
  chat: null,
  unknown: false,
  waking: false,
  ...input
})

describe('a Run mailbox nobody will read now', () => {
  it('is unattended only when no attached chat reads it and no wake is coming', () => {
    expect(runMailboxUnattended(attendance({}))).toBe(true)
    expect(runMailboxUnattended(attendance({ chat: { attached: false, fenced: false } }))).toBe(
      true
    )
    expect(runMailboxUnattended(attendance({ chat: { attached: true, fenced: false } }))).toBe(true)
    expect(runMailboxUnattended(attendance({ chat: { attached: true, fenced: true } }))).toBe(false)
    expect(runMailboxUnattended(attendance({ waking: true }))).toBe(false)
    expect(runMailboxUnattended(attendance({ unknown: true }))).toBe(false)
  })
})
