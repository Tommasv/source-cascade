import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import {
    CascadeError,
    createCascade,
    defineSource,
    found,
    notFound,
    SourceUnavailable,
    unwrap,
    type Attempt,
} from '../src/index.js'
import { after, answer, deaf, fail, hang, scripted } from './helpers.js'

describe('sequential cascade', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('returns the first answer and does not ask the remaining sources', async () => {
        const first = scripted<string, number>('first', [answer(found(1))])
        const second = scripted<string, number>('second', [])

        const result = await createCascade([first.source, second.source]).run('q')

        expect(result).toMatchObject({
            status: 'found',
            value: 1,
            source: 'first',
            cached: false,
            answers: [
                {
                    source: 'first',
                    status: 'found',
                    value: 1,
                },
            ],
        })
        expect(result.attempts).toHaveLength(1)
        expect(first.calls).toEqual(['q'])
        expect(second.calls).toEqual([])
    })

    it('falls back to the next source when one is down and records why', async () => {
        const first = scripted<string, number>('first', [
            fail(
                new SourceUnavailable('Maintenance', {
                    code: 'MAINTENANCE',
                    retryable: false,
                }),
            ),
        ])
        const second = scripted<string, number>('second', [fail(new TypeError('fetch failed'))])
        const third = scripted<string, number>('third', [answer(found(3))])

        const result = await createCascade([first.source, second.source, third.source]).run('q')

        expect(result.status).toBe('found')
        expect(result.source).toBe('third')
        expect(result.attempts.map((attempt) => [attempt.source, attempt.outcome, attempt.code, attempt.message]))
            .toEqual([
                ['first', 'error', 'MAINTENANCE', 'Maintenance'],
                ['second', 'error', 'ERROR', 'fetch failed'],
                ['third', 'found', null, null],
            ])
        expect(result.attempts[1]?.error).toBeInstanceOf(TypeError)
    })

    it('treats a synchronous throw as an outage', async () => {
        const broken = defineSource<string, number>({
            name: 'broken',
            fetch() {
                throw new Error('boom')
            },
        })
        const backup = scripted<string, number>('backup', [answer(found(2))])

        const result = await createCascade([broken, backup.source]).run('q')

        expect(result.source).toBe('backup')
        expect(result.attempts[0]).toMatchObject({
            outcome: 'error',
            message: 'boom',
        })
    })

    it('stops at a negative answer by default', async () => {
        const first = scripted<string, number>('first', [answer(notFound())])
        const second = scripted<string, number>('second', [])

        const result = await createCascade([first.source, second.source]).run('q')

        expect(result).toMatchObject({
            status: 'not_found',
            source: 'first',
        })
        expect(second.calls).toEqual([])
    })

    it('keeps asking after a negative answer when configured to continue', async () => {
        const first = scripted<string, number>('first', [answer(notFound())])
        const second = scripted<string, number>('second', [fail(new Error('down'))])
        const third = scripted<string, number>('third', [answer(found(3))])

        const result = await createCascade([first.source, second.source, third.source], {
            onNotFound: 'continue',
        }).run('q')

        expect(result).toMatchObject({
            status: 'found',
            value: 3,
            source: 'third',
            answers: [
                {
                    source: 'first',
                    status: 'not_found',
                },
                {
                    source: 'third',
                    status: 'found',
                    value: 3,
                },
            ],
        })
    })

    it('reports not found when no source knows the answer and some are down', async () => {
        const first = scripted<string, number>('first', [fail(new Error('down'))])
        const second = scripted<string, number>('second', [answer(notFound())])
        const third = scripted<string, number>('third', [answer(notFound())])

        const result = await createCascade([first.source, second.source, third.source], {
            onNotFound: 'continue',
        }).run('q')

        expect(result).toMatchObject({
            status: 'not_found',
            source: 'second',
        })
        expect(result.answers).toHaveLength(2)
    })

    it('never turns an outage into a negative answer', async () => {
        const first = scripted<string, number>('first', [fail(new Error('down'))])
        const second = scripted<string, number>('second', [fail(new Error('down too'))])

        const result = await createCascade([first.source, second.source]).run('q')

        expect(result).toMatchObject({
            status: 'unavailable',
            source: null,
            cached: false,
            answers: [],
        })
        expect(result.attempts).toHaveLength(2)
    })

    it('keeps the metadata of answers and failures', async () => {
        const first = scripted<string, number>('first', [
            fail(
                new SourceUnavailable('HTTP 503', {
                    code: 'HTTP_ERROR',
                    meta: {
                        status: 503,
                    },
                }),
            ),
        ])
        const second = scripted<string, number>('second', [
            answer(
                found(2, {
                    status: 200,
                }),
            ),
        ])

        const result = await createCascade([first.source, second.source]).run('q')

        expect(result.attempts.map((attempt) => attempt.meta)).toEqual([
            {
                status: 503,
            },
            {
                status: 200,
            },
        ])
    })

    it('times out a slow source and moves on', async () => {
        const slow = scripted<string, number>('slow', [hang()], {
            timeoutMs: 1000,
        })
        const fast = scripted<string, number>('fast', [answer(found(2))])

        const pending = createCascade([slow.source, fast.source]).run('q')
        await vi.advanceTimersByTimeAsync(1000)
        const result = await pending

        expect(result.source).toBe('fast')
        expect(result.attempts[0]).toMatchObject({
            outcome: 'timeout',
            code: 'TIMEOUT',
            message: 'No answer within 1000 ms',
            durationMs: 1000,
        })
    })

    it('times out a source that ignores the abort signal', async () => {
        const ignoring = scripted<string, number>('ignoring', [deaf()], {
            timeoutMs: 500,
        })
        const backup = scripted<string, number>('backup', [answer(found(2))])

        const pending = createCascade([ignoring.source, backup.source]).run('q')
        await vi.advanceTimersByTimeAsync(500)

        expect((await pending).source).toBe('backup')
    })

    it('stops at the deadline and marks the remaining sources as skipped', async () => {
        const first = scripted<string, number>('first', [fail(new Error('down'))])
        const second = scripted<string, number>('second', [hang()])
        const third = scripted<string, number>('third', [])

        const pending = createCascade([first.source, second.source, third.source], {
            deadlineMs: 2000,
        }).run('q')
        await vi.advanceTimersByTimeAsync(2000)
        const result = await pending

        expect(result.status).toBe('unavailable')
        expect(result.attempts.map((attempt) => [attempt.source, attempt.outcome, attempt.code])).toEqual([
            ['first', 'error', 'ERROR'],
            ['second', 'aborted', 'DEADLINE'],
            ['third', 'skipped', 'DEADLINE'],
        ])
        expect(third.calls).toEqual([])
    })

    it('rejects with the reason when the caller aborts', async () => {
        const first = scripted<string, number>('first', [hang()])
        const controller = new AbortController()
        const reason = new Error('client went away')

        const pending = createCascade([first.source]).run('q', {
            signal: controller.signal,
        })
        controller.abort(reason)

        await expect(pending).rejects.toBe(reason)
    })

    it('does not ask any source when the signal is already aborted', async () => {
        const first = scripted<string, number>('first', [])
        const controller = new AbortController()
        controller.abort()

        await expect(
            createCascade([first.source]).run('q', {
                signal: controller.signal,
            }),
        ).rejects.toThrow()
        expect(first.calls).toEqual([])
    })

    it('reports every attempt to the hook as it happens', async () => {
        const seen: Attempt[] = []
        const first = scripted<string, number>('first', [after(100, fail(new Error('down')))])
        const second = scripted<string, number>('second', [answer(found(2))])

        const pending = createCascade([first.source, second.source], {
            onAttempt: (attempt) => seen.push(attempt),
        }).run('q')
        await vi.advanceTimersByTimeAsync(100)
        await pending

        expect(seen.map((attempt) => attempt.source)).toEqual(['first', 'second'])
        expect(seen[0]?.durationMs).toBe(100)
    })

    it('refuses an empty list of sources', () => {
        expect(() => createCascade([])).toThrow('A cascade needs at least one source')
    })
})

describe('unwrap', () => {
    it('returns the value of a found result', async () => {
        const first = scripted<string, number>('first', [answer(found(7))])

        expect(unwrap(await createCascade([first.source]).run('q'))).toBe(7)
    })

    it('throws a cascade error carrying the result otherwise', async () => {
        const first = scripted<string, number>('first', [answer(notFound())])
        const result = await createCascade([first.source]).run('q')

        expect(() => unwrap(result)).toThrow(CascadeError)
        expect(() => unwrap(result)).toThrow('Not found (answered by first)')

        try {
            unwrap(result)
        } catch (error) {
            expect((error as CascadeError).result).toBe(result)
        }
    })
})

describe('types', () => {
    it('narrows the result by status', async () => {
        const first = scripted<string, number>('first', [answer(found(1))])
        const result = await createCascade([first.source]).run('q')

        if (result.status === 'found') {
            expectTypeOf(result.value).toEqualTypeOf<number>()
            expectTypeOf(result.source).toEqualTypeOf<string>()
        }

        if (result.status === 'unavailable') {
            expectTypeOf(result.source).toEqualTypeOf<null>()
        }
    })
})
