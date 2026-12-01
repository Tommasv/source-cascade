import { SourceUnavailable, type SourceAnswer } from './answer.js'
import { createCircuit, type CircuitBreakerOptions, type CircuitState } from './circuit.js'
import { errorMessage, Interruption, interruptionCode, raceAbort, sleep } from './internal.js'
import { createLimiter } from './limiter.js'
import type { Attempt } from './types.js'

export interface RetryOptions {
    attempts: number
    delayMs?: number
    factor?: number
    maxDelayMs?: number
    jitter?: boolean
    onTimeout?: boolean
}

export interface SourceContext<M = unknown> {
    signal: AbortSignal
    attempt: number
    setMeta(meta: M): void
}

export interface SourceDefinition<Q, T, M = unknown> {
    name: string
    fetch(query: Q, context: SourceContext<M>): Promise<SourceAnswer<T, M>>
    timeoutMs?: number
    retry?: RetryOptions
    circuitBreaker?: CircuitBreakerOptions
    maxConcurrent?: number
    isRetryable?(error: unknown): boolean
    now?: () => number
}

export interface SourceRunOptions<M = unknown> {
    signal?: AbortSignal
    deadlineAt?: number
    onAttempt?: (attempt: Attempt<M>) => void
}

export interface SourceRun<T, M = unknown> {
    source: string
    answer: SourceAnswer<T, M> | null
    attempts: Attempt<M>[]
}

export interface Source<Q, T, M = unknown> {
    readonly name: string
    run(query: Q, options?: SourceRunOptions<M>): Promise<SourceRun<T, M>>
    circuit(): CircuitState
}

interface Failure {
    retryable: boolean
    retryAfterMs: number | null
}

interface AttemptResult<T, M> {
    attempt: Attempt<M>
    answer: SourceAnswer<T, M> | null
    failure: Failure | null
}

export function defineSource<Q, T, M = unknown>(definition: SourceDefinition<Q, T, M>): Source<Q, T, M> {
    const name = definition.name
    const now = definition.now ?? (() => Date.now())
    const circuit = createCircuit(definition.circuitBreaker, now)
    const limiter = createLimiter(definition.maxConcurrent)
    const maxAttempts = Math.max(1, definition.retry?.attempts ?? 1)
    const idle = new AbortController().signal

    const record = (
        attempt: number,
        startedAt: number,
        fields: Pick<Attempt<M>, 'outcome' | 'code' | 'message' | 'error' | 'meta'>,
    ): Attempt<M> => ({
        source: name,
        attempt,
        ...fields,
        startedAt: new Date(startedAt),
        durationMs: now() - startedAt,
    })

    const retryDelay = (attempt: number, retryAfterMs: number | null): number => {
        const retry = definition.retry
        const maxDelayMs = retry?.maxDelayMs ?? Infinity

        if (retryAfterMs !== null) {
            return Math.min(retryAfterMs, maxDelayMs)
        }

        const base = Math.min((retry?.delayMs ?? 0) * (retry?.factor ?? 2) ** (attempt - 1), maxDelayMs)

        return retry?.jitter === false ? base : base / 2 + (Math.random() * base) / 2
    }

    const attemptOnce = async (query: Q, attempt: number, signal: AbortSignal): Promise<AttemptResult<T, M>> => {
        const queuedAt = now()
        const release = await limiter.acquire(signal).catch(() => null)

        if (release === null || signal.aborted) {
            release?.()
            circuit.leave()

            return {
                attempt: record(attempt, queuedAt, {
                    outcome: 'aborted',
                    code: interruptionCode(signal.reason),
                    message: errorMessage(signal.reason),
                    error: null,
                    meta: null,
                }),
                answer: null,
                failure: null,
            }
        }

        const startedAt = now()
        let contextMeta: M | null = null
        const controller = new AbortController()
        const forward = () => controller.abort(signal.reason)
        let timedOut = false
        const timer =
            definition.timeoutMs === undefined
                ? null
                : setTimeout(() => {
                    timedOut = true
                    controller.abort(new Interruption('TIMEOUT', `No answer within ${definition.timeoutMs} ms`))
                }, definition.timeoutMs)
        signal.addEventListener('abort', forward, {
            once: true,
        })

        try {
            const pending = new Promise<SourceAnswer<T, M>>((resolve) => {
                resolve(
                    definition.fetch(query, {
                        signal: controller.signal,
                        attempt,
                        setMeta: (meta) => {
                            contextMeta = meta
                        },
                    }),
                )
            })
            const answer = await raceAbort(pending, controller.signal)
            circuit.success()

            return {
                attempt: record(attempt, startedAt, {
                    outcome: answer.kind,
                    code: null,
                    message: null,
                    error: null,
                    meta: answer.meta ?? contextMeta,
                }),
                answer,
                failure: null,
            }
        } catch (error) {
            if (timedOut) {
                circuit.failure()

                return {
                    attempt: record(attempt, startedAt, {
                        outcome: 'timeout',
                        code: 'TIMEOUT',
                        message: errorMessage(controller.signal.reason),
                        error: null,
                        meta: contextMeta,
                    }),
                    answer: null,
                    failure: {
                        retryable: definition.retry?.onTimeout ?? true,
                        retryAfterMs: null,
                    },
                }
            }

            if (signal.aborted) {
                circuit.leave()

                return {
                    attempt: record(attempt, startedAt, {
                        outcome: 'aborted',
                        code: interruptionCode(signal.reason),
                        message: errorMessage(signal.reason),
                        error: null,
                        meta: contextMeta,
                    }),
                    answer: null,
                    failure: null,
                }
            }

            circuit.failure()
            const unavailable = error instanceof SourceUnavailable ? error : null

            return {
                attempt: record(attempt, startedAt, {
                    outcome: 'error',
                    code: unavailable?.code ?? 'ERROR',
                    message: errorMessage(error),
                    error,
                    meta: (unavailable?.meta ?? contextMeta) as M | null,
                }),
                answer: null,
                failure: {
                    retryable: unavailable ? unavailable.retryable : (definition.isRetryable?.(error) ?? true),
                    retryAfterMs: unavailable?.retryAfterMs ?? null,
                },
            }
        } finally {
            if (timer !== null) {
                clearTimeout(timer)
            }

            signal.removeEventListener('abort', forward)
            release()
        }
    }

    return {
        name,
        circuit: () => circuit.snapshot(),
        async run(query, options = {}) {
            const signal = options.signal ?? idle
            const attempts: Attempt<M>[] = []
            const push = (attempt: Attempt<M>) => {
                attempts.push(attempt)
                options.onAttempt?.(attempt)
            }

            for (let attempt = 1; attempt <= maxAttempts && ! signal.aborted; attempt++) {
                if (! circuit.tryEnter()) {
                    push(
                        record(attempt, now(), {
                            outcome: 'skipped',
                            code: 'CIRCUIT_OPEN',
                            message: 'Circuit breaker is open',
                            error: null,
                            meta: null,
                        }),
                    )
                    break
                }

                const result = await attemptOnce(query, attempt, signal)
                push(result.attempt)

                if (result.answer) {
                    return {
                        source: name,
                        answer: result.answer,
                        attempts,
                    }
                }

                if (! result.failure?.retryable || attempt === maxAttempts) {
                    break
                }

                const delay = retryDelay(attempt, result.failure.retryAfterMs)

                if (options.deadlineAt !== undefined && now() + delay >= options.deadlineAt) {
                    break
                }

                if (delay > 0) {
                    try {
                        await sleep(delay, signal)
                    } catch {
                        break
                    }
                }
            }

            return {
                source: name,
                answer: null,
                attempts,
            }
        },
    }
}
