import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCascade, defineSource, found, notFound, SourceUnavailable } from '../src/index.js'
import { after, answer, fail, hang, scripted } from './helpers.js'

beforeEach(() => {
    vi.useFakeTimers()
})

afterEach(() => {
    vi.useRealTimers()
})

describe('negative answers with data', () => {
    it('carries the value of a negative answer to the result', async () => {
        const registry = scripted<string, string>('registry', [answer(notFound('struck off'))])

        const result = await createCascade([registry.source]).run('q')

        expect(result).toMatchObject({
            status: 'not_found',
            value: 'struck off',
            answers: [
                {
                    source: 'registry',
                    status: 'not_found',
                    value: 'struck off',
                },
            ],
        })
    })

    it('uses null when a negative answer has no value', async () => {
        const registry = scripted<string, string>('registry', [answer(notFound())])

        const result = await createCascade([registry.source]).run('q')

        expect(result.status === 'not_found' && result.value).toBeNull()
    })

    it('keeps the value of a cached negative answer', async () => {
        const registry = scripted<string, string>('registry', [answer(notFound('struck off'))])
        const cascade = createCascade([registry.source], {
            cache: {
                key: (query) => query,
                ttlMs: {
                    found: 1000,
                    notFound: 1000,
                },
            },
        })

        await cascade.run('q')

        expect(await cascade.run('q')).toMatchObject({
            status: 'not_found',
            value: 'struck off',
            cached: true,
        })
    })
})

describe('source unavailable', () => {
    it('can be created from options only', () => {
        const error = new SourceUnavailable({
            code: 'MS_UNAVAILABLE',
            retryable: false,
        })

        expect(error.message).toBe('MS_UNAVAILABLE')
        expect(error.code).toBe('MS_UNAVAILABLE')
        expect(error.retryable).toBe(false)
    })

    it('falls back to a generic code', () => {
        const error = new SourceUnavailable(undefined, {
            code: null,
        })

        expect(error.message).toBe('UNAVAILABLE')
        expect(error.code).toBe('UNAVAILABLE')
    })
})

describe('timeouts', () => {
    it('does not retry a timeout when told not to', async () => {
        const slow = scripted<string, number>('slow', [hang()], {
            timeoutMs: 100,
            retry: {
                attempts: 3,
                onTimeout: false,
            },
        })

        const pending = slow.source.run('q')
        await vi.advanceTimersByTimeAsync(100)
        const run = await pending

        expect(run.attempts.map((attempt) => attempt.outcome)).toEqual(['timeout'])
        expect(slow.calls).toHaveLength(1)
    })
})

describe('metadata set by the source', () => {
    it('is attached to an attempt that timed out', async () => {
        const slow = scripted<string, number>(
            'slow',
            [
                (context) => {
                    context.setMeta({
                        url: 'https://example.test/q',
                    })

                    return hang<number>()(context)
                },
            ],
            {
                timeoutMs: 100,
            },
        )

        const pending = slow.source.run('q')
        await vi.advanceTimersByTimeAsync(100)

        expect((await pending).attempts[0]).toMatchObject({
            outcome: 'timeout',
            meta: {
                url: 'https://example.test/q',
            },
        })
    })

    it('is attached to an attempt aborted at the deadline', async () => {
        const slow = scripted<string, number>('slow', [
            (context) => {
                context.setMeta('request')

                return hang<number>()(context)
            },
        ])

        const pending = createCascade([slow.source], {
            deadlineMs: 100,
        }).run('q')
        await vi.advanceTimersByTimeAsync(100)

        expect((await pending).attempts[0]).toMatchObject({
            outcome: 'aborted',
            code: 'DEADLINE',
            meta: 'request',
        })
    })

    it('is used for a failure without its own metadata and replaced by an answer with metadata', async () => {
        const source = scripted<string, number>(
            'source',
            [
                (context) => {
                    context.setMeta('request')

                    return Promise.reject(new Error('down'))
                },
                (context) => {
                    context.setMeta('request')

                    return Promise.resolve(found(1, 'response'))
                },
            ],
            {
                retry: {
                    attempts: 2,
                },
            },
        )

        const run = await source.source.run('q')

        expect(run.attempts.map((attempt) => attempt.meta)).toEqual(['request', 'response'])
    })
})

describe('injected clock', () => {
    it('stamps attempts and drives the breaker with the given clock', async () => {
        let clock = Date.UTC(2026, 0, 1)
        const source = defineSource<string, number>({
            name: 'clocked',
            now: () => clock,
            circuitBreaker: {
                failureThreshold: 1,
                cooldownMs: 1000,
            },
            fetch: () => {
                clock += 250

                return Promise.reject(new Error('down'))
            },
        })

        const run = await source.run('q')

        expect(run.attempts[0]).toMatchObject({
            startedAt: new Date(Date.UTC(2026, 0, 1)),
            durationMs: 250,
        })
        expect(source.circuit().state).toBe('open')
        clock += 1000
        expect(source.circuit().state).toBe('half_open')
    })
})

describe('deadline per run', () => {
    it('uses the earlier of the cascade and the run deadline', async () => {
        const slow = scripted<string, number>('slow', [hang()])

        const pending = createCascade([slow.source], {
            deadlineMs: 5000,
        }).run('q', {
            deadlineMs: 300,
        })
        await vi.advanceTimersByTimeAsync(300)

        expect((await pending).attempts[0]).toMatchObject({
            code: 'DEADLINE',
            durationMs: 300,
        })
    })

    it('accepts an absolute deadline', async () => {
        const slow = scripted<string, number>('slow', [hang()])

        const pending = createCascade([slow.source]).run('q', {
            deadlineAt: Date.now() + 200,
        })
        await vi.advanceTimersByTimeAsync(200)

        expect((await pending).status).toBe('unavailable')
    })

    it('skips every source when the deadline has already passed', async () => {
        const first = scripted<string, number>('first', [])
        const second = scripted<string, number>('second', [])

        const result = await createCascade([first.source, second.source]).run('q', {
            deadlineAt: Date.now() - 1,
        })

        expect(result.attempts.map((attempt) => [attempt.source, attempt.outcome, attempt.code])).toEqual([
            ['first', 'skipped', 'DEADLINE'],
            ['second', 'skipped', 'DEADLINE'],
        ])
        expect(first.calls).toEqual([])
    })
})

describe('abort returning a result', () => {
    it('returns the attempts made so far instead of rejecting', async () => {
        const first = scripted<string, number>('first', [after(100, fail(new Error('down')))])
        const second = scripted<string, number>('second', [hang()])
        const third = scripted<string, number>('third', [])
        const controller = new AbortController()

        const pending = createCascade([first.source, second.source, third.source]).run('q', {
            signal: controller.signal,
            onAbort: 'result',
        })
        await vi.advanceTimersByTimeAsync(150)
        controller.abort(new Error('client went away'))
        const result = await pending

        expect(result.status).toBe('unavailable')
        expect(result.attempts.map((attempt) => [attempt.source, attempt.outcome, attempt.code, attempt.message]))
            .toEqual([
                ['first', 'error', 'ERROR', 'down'],
                ['second', 'aborted', 'ABORTED', 'client went away'],
                ['third', 'skipped', 'ABORTED', 'client went away'],
            ])
    })

    it('records skipped sources when the signal is already aborted', async () => {
        const first = scripted<string, number>('first', [])
        const second = scripted<string, number>('second', [])
        const controller = new AbortController()
        controller.abort()

        const result = await createCascade([first.source, second.source], {
            mode: 'parallel',
        }).run('q', {
            signal: controller.signal,
            onAbort: 'result',
        })

        expect(result.attempts.map((attempt) => attempt.outcome)).toEqual(['skipped', 'skipped'])
        expect(first.calls).toEqual([])
    })

    it('still rejects by default', async () => {
        const first = scripted<string, number>('first', [hang()])
        const controller = new AbortController()

        const pending = createCascade([first.source]).run('q', {
            signal: controller.signal,
        })
        controller.abort(new Error('stop'))

        await expect(pending).rejects.toThrow('stop')
    })
})
