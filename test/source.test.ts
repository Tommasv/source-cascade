import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCascade, found, notFound, SourceUnavailable } from '../src/index.js'
import { after, answer, fail, hang, scripted } from './helpers.js'

beforeEach(() => {
    vi.useFakeTimers()
})

afterEach(() => {
    vi.useRealTimers()
})

describe('retry', () => {
    it('retries a transient failure with exponential backoff', async () => {
        const flaky = scripted<string, number>(
            'flaky',
            [fail(new Error('reset')), fail(new Error('reset')), answer(found(1))],
            {
                retry: {
                    attempts: 3,
                    delayMs: 100,
                    jitter: false,
                },
            },
        )

        const pending = flaky.source.run('q')
        await vi.advanceTimersByTimeAsync(99)
        expect(flaky.calls).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(1)
        expect(flaky.calls).toHaveLength(2)
        await vi.advanceTimersByTimeAsync(199)
        expect(flaky.calls).toHaveLength(2)
        await vi.advanceTimersByTimeAsync(1)
        const run = await pending

        expect(run.answer).toEqual(found(1))
        expect(run.attempts.map((attempt) => [attempt.attempt, attempt.outcome])).toEqual([
            [1, 'error'],
            [2, 'error'],
            [3, 'found'],
        ])
    })

    it('passes the attempt number to the source', async () => {
        const seen: number[] = []
        const { source } = scripted<string, number>(
            'counting',
            [
                (context) => {
                    seen.push(context.attempt)

                    return Promise.reject(new Error('reset'))
                },
                (context) => {
                    seen.push(context.attempt)

                    return Promise.resolve(found(1))
                },
            ],
            {
                retry: {
                    attempts: 2,
                    jitter: false,
                },
            },
        )

        await source.run('q')

        expect(seen).toEqual([1, 2])
    })

    it('does not retry a failure marked as permanent', async () => {
        const source = scripted<string, number>(
            'strict',
            [
                fail(
                    new SourceUnavailable('Bad credentials', {
                        retryable: false,
                    }),
                ),
            ],
            {
                retry: {
                    attempts: 3,
                },
            },
        )

        const run = await source.source.run('q')

        expect(run.attempts).toHaveLength(1)
        expect(run.attempts[0]?.code).toBe('UNAVAILABLE')
    })

    it('lets the source decide which plain errors are retryable', async () => {
        const source = scripted<string, number>('picky', [fail(new RangeError('bad input'))], {
            retry: {
                attempts: 3,
            },
            isRetryable: (error) => ! (error instanceof RangeError),
        })

        const run = await source.source.run('q')

        expect(run.attempts).toHaveLength(1)
    })

    it('retries a timeout', async () => {
        const source = scripted<string, number>('slow', [hang(), answer(found(1))], {
            timeoutMs: 100,
            retry: {
                attempts: 2,
                delayMs: 50,
                jitter: false,
            },
        })

        const pending = source.source.run('q')
        await vi.advanceTimersByTimeAsync(150)

        expect((await pending).answer).toEqual(found(1))
    })

    it('waits as long as the source asks and caps the wait', async () => {
        const polite = scripted<string, number>(
            'polite',
            [
                fail(
                    new SourceUnavailable('Too many requests', {
                        retryAfterMs: 5000,
                    }),
                ),
                answer(found(1)),
            ],
            {
                retry: {
                    attempts: 2,
                    delayMs: 10,
                    maxDelayMs: 1000,
                },
            },
        )

        const pending = polite.source.run('q')
        await vi.advanceTimersByTimeAsync(999)
        expect(polite.calls).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(1)

        expect((await pending).answer).toEqual(found(1))
    })

    it('keeps the delay within the jitter range', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(0)
        const jittery = scripted<string, number>('jittery', [fail(new Error('reset')), answer(found(1))], {
            retry: {
                attempts: 2,
                delayMs: 400,
            },
        })

        const pending = jittery.source.run('q')
        await vi.advanceTimersByTimeAsync(199)
        expect(jittery.calls).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(1)

        expect((await pending).answer).toEqual(found(1))
        vi.restoreAllMocks()
    })

    it('does not retry when the pause would run past the cascade deadline', async () => {
        const flaky = scripted<string, number>('flaky', [after(900, fail(new Error('reset')))], {
            retry: {
                attempts: 2,
                delayMs: 200,
                jitter: false,
            },
        })
        const backup = scripted<string, number>('backup', [answer(found(2))])

        const pending = createCascade([flaky.source, backup.source], {
            deadlineMs: 1000,
        }).run('q')
        await vi.advanceTimersByTimeAsync(900)
        const result = await pending

        expect(flaky.calls).toHaveLength(1)
        expect(result.source).toBe('backup')
    })
})

describe('circuit breaker', () => {
    const breaker = {
        failureThreshold: 2,
        cooldownMs: 10_000,
    }

    it('opens after consecutive failures and skips the source', async () => {
        const fragile = scripted<string, number>('fragile', [fail(new Error('down')), fail(new Error('down'))], {
            circuitBreaker: breaker,
        })
        const backup = scripted<string, number>('backup', [answer(found(1)), answer(found(1)), answer(found(1))])
        const cascade = createCascade([fragile.source, backup.source])

        await cascade.run('a')
        await cascade.run('b')
        const third = await cascade.run('c')

        expect(fragile.calls).toEqual(['a', 'b'])
        expect(third.attempts[0]).toMatchObject({
            source: 'fragile',
            outcome: 'skipped',
            code: 'CIRCUIT_OPEN',
        })
        expect(third.source).toBe('backup')
        expect(fragile.source.circuit()).toEqual({
            state: 'open',
            failures: 2,
            openedAt: new Date(),
        })
    })

    it('lets one probe through after the cooldown and closes on success', async () => {
        const fragile = scripted<string, number>(
            'fragile',
            [fail(new Error('down')), fail(new Error('down')), answer(found(1))],
            {
                circuitBreaker: breaker,
            },
        )

        await fragile.source.run('a')
        await fragile.source.run('b')
        vi.advanceTimersByTime(10_000)
        expect(fragile.source.circuit().state).toBe('half_open')

        const probe = await fragile.source.run('c')

        expect(probe.answer).toEqual(found(1))
        expect(fragile.source.circuit()).toEqual({
            state: 'closed',
            failures: 0,
            openedAt: null,
        })
    })

    it('reopens when the probe fails and allows only one probe at a time', async () => {
        const fragile = scripted<string, number>(
            'fragile',
            [fail(new Error('down')), fail(new Error('down')), after(100, fail(new Error('still down')))],
            {
                circuitBreaker: breaker,
            },
        )

        await fragile.source.run('a')
        await fragile.source.run('b')
        vi.advanceTimersByTime(10_000)
        const probe = fragile.source.run('c')
        const concurrent = await fragile.source.run('d')
        await vi.advanceTimersByTimeAsync(100)
        await probe

        expect(concurrent.attempts[0]?.code).toBe('CIRCUIT_OPEN')
        expect(fragile.calls).toEqual(['a', 'b', 'c'])
        expect(fragile.source.circuit().state).toBe('open')
    })

    it('does not count a negative answer as a failure', async () => {
        const honest = scripted<string, number>(
            'honest',
            [fail(new Error('down')), answer(notFound()), fail(new Error('down'))],
            {
                circuitBreaker: breaker,
            },
        )

        await honest.source.run('a')
        await honest.source.run('b')
        await honest.source.run('c')

        expect(honest.source.circuit()).toMatchObject({
            state: 'closed',
            failures: 1,
        })
    })

    it('stops retrying once the breaker opens', async () => {
        const fragile = scripted<string, number>('fragile', [fail(new Error('down')), fail(new Error('down'))], {
            circuitBreaker: breaker,
            retry: {
                attempts: 3,
                jitter: false,
            },
        })

        const run = await fragile.source.run('a')

        expect(run.attempts.map((attempt) => attempt.outcome)).toEqual(['error', 'error', 'skipped'])
    })
})

describe('concurrency limit', () => {
    it('queues calls above the limit', async () => {
        const limited = scripted<string, number>(
            'limited',
            [after(100, answer(found(1))), after(100, answer(found(2))), after(100, answer(found(3)))],
            {
                maxConcurrent: 2,
            },
        )

        const runs = Promise.all([limited.source.run('a'), limited.source.run('b'), limited.source.run('c')])
        await vi.advanceTimersByTimeAsync(0)
        expect(limited.calls).toEqual(['a', 'b'])
        await vi.advanceTimersByTimeAsync(100)
        expect(limited.calls).toEqual(['a', 'b', 'c'])
        await vi.advanceTimersByTimeAsync(100)

        expect((await runs).map((run) => run.answer)).toEqual([found(1), found(2), found(3)])
    })

    it('gives up waiting in the queue at the deadline', async () => {
        const limited = scripted<string, number>('limited', [after(1000, answer(found(1)))], {
            maxConcurrent: 1,
        })

        const first = createCascade([limited.source]).run('a')
        const second = createCascade([limited.source], {
            deadlineMs: 500,
        }).run('b')
        await vi.advanceTimersByTimeAsync(500)

        expect((await second).attempts[0]).toMatchObject({
            outcome: 'aborted',
            code: 'DEADLINE',
            durationMs: 500,
        })
        await vi.advanceTimersByTimeAsync(500)
        expect((await first).status).toBe('found')
        expect(limited.calls).toEqual(['a'])
    })
})
