import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCascade, found, notFound } from '../src/index.js'
import { after, answer, fail, hang, scripted } from './helpers.js'

beforeEach(() => {
    vi.useFakeTimers()
})

afterEach(() => {
    vi.useRealTimers()
})

describe('parallel cascade', () => {
    it('starts every source at once and prefers the first one in order', async () => {
        const primary = scripted<string, number>('primary', [after(300, answer(found(1)))])
        const secondary = scripted<string, number>('secondary', [after(100, answer(found(2)))])

        const pending = createCascade([primary.source, secondary.source], {
            mode: 'parallel',
        }).run('q')
        await vi.advanceTimersByTimeAsync(0)
        expect(secondary.calls).toEqual(['q'])
        await vi.advanceTimersByTimeAsync(300)
        const result = await pending

        expect(result).toMatchObject({
            status: 'found',
            value: 1,
            source: 'primary',
        })
        expect(result.answers.map((item) => item.source)).toEqual(['primary', 'secondary'])
    })

    it('cancels lower-priority sources once the winner is known', async () => {
        const primary = scripted<string, number>('primary', [after(100, answer(found(1)))])
        const secondary = scripted<string, number>('secondary', [hang()])

        const pending = createCascade([primary.source, secondary.source], {
            mode: 'parallel',
        }).run('q')
        await vi.advanceTimersByTimeAsync(100)
        const result = await pending

        expect(result.source).toBe('primary')
        expect(result.attempts[1]).toMatchObject({
            source: 'secondary',
            outcome: 'aborted',
            code: 'CANCELLED',
        })
    })

    it('falls back to a lower-priority answer when the primary is down', async () => {
        const primary = scripted<string, number>('primary', [after(200, fail(new Error('down')))])
        const secondary = scripted<string, number>('secondary', [after(50, answer(found(2)))])

        const pending = createCascade([primary.source, secondary.source], {
            mode: 'parallel',
        }).run('q')
        await vi.advanceTimersByTimeAsync(200)
        const result = await pending

        expect(result).toMatchObject({
            status: 'found',
            value: 2,
            source: 'secondary',
        })
    })

    it('waits for every source when asked to settle all', async () => {
        const primary = scripted<string, number>('primary', [after(50, answer(found(1)))])
        const secondary = scripted<string, number>('secondary', [after(200, answer(notFound()))])

        const pending = createCascade([primary.source, secondary.source], {
            mode: 'parallel',
            settle: 'all',
        }).run('q')
        await vi.advanceTimersByTimeAsync(200)
        const result = await pending

        expect(result.source).toBe('primary')
        expect(result.answers).toEqual([
            {
                source: 'primary',
                status: 'found',
                value: 1,
            },
            {
                source: 'secondary',
                status: 'not_found',
                value: null,
            },
        ])
    })

    it('prefers a found answer over an earlier negative one when continuing', async () => {
        const primary = scripted<string, number>('primary', [answer(notFound())])
        const secondary = scripted<string, number>('secondary', [after(100, answer(found(2)))])

        const pending = createCascade([primary.source, secondary.source], {
            mode: 'parallel',
            onNotFound: 'continue',
        }).run('q')
        await vi.advanceTimersByTimeAsync(100)

        expect((await pending).source).toBe('secondary')
    })

    it('returns unavailable at the deadline', async () => {
        const primary = scripted<string, number>('primary', [hang()])
        const secondary = scripted<string, number>('secondary', [hang()])

        const pending = createCascade([primary.source, secondary.source], {
            mode: 'parallel',
            deadlineMs: 1000,
        }).run('q')
        await vi.advanceTimersByTimeAsync(1000)
        const result = await pending

        expect(result.status).toBe('unavailable')
        expect(result.attempts.map((attempt) => attempt.code)).toEqual(['DEADLINE', 'DEADLINE'])
    })
})

describe('sequential cascade settling all', () => {
    it('asks every source in order', async () => {
        const first = scripted<string, number>('first', [answer(found(1))])
        const second = scripted<string, number>('second', [answer(found(2))])

        const result = await createCascade([first.source, second.source], {
            settle: 'all',
        }).run('q')

        expect(result.source).toBe('first')
        expect(result.answers).toHaveLength(2)
    })
})
