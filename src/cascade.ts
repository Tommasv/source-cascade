import type { SourceAnswer } from './answer.js'
import { createMemoryStore, type CacheOptions } from './cache.js'
import { errorMessage, Interruption, interruptionCode } from './internal.js'
import type { Source, SourceRun } from './source.js'
import type { Answer, Attempt, CascadeResult } from './types.js'

export interface CascadeOptions<Q, T, M = unknown> {
    mode?: 'sequential' | 'parallel'
    settle?: 'first' | 'all'
    deadlineMs?: number
    onNotFound?: 'stop' | 'continue'
    cache?: CacheOptions<Q, T>
    onAttempt?: (attempt: Attempt<M>) => void
    now?: () => number
}

export interface RunOptions {
    signal?: AbortSignal
    onAbort?: 'reject' | 'result'
    deadlineMs?: number
    deadlineAt?: number
    fresh?: boolean
}

export interface Cascade<Q, T, M = unknown> {
    run(query: Q, options?: RunOptions): Promise<CascadeResult<T, M>>
}

export function createCascade<Q, T, M = unknown>(
    sources: readonly Source<Q, T, M>[],
    options: CascadeOptions<Q, T, M> = {},
): Cascade<Q, T, M> {
    if (sources.length === 0) {
        throw new Error('A cascade needs at least one source')
    }

    const mode = options.mode ?? 'sequential'
    const settleAll = options.settle === 'all'
    const stopOnNotFound = (options.onNotFound ?? 'stop') === 'stop'
    const cache = options.cache
    const now = options.now ?? (() => Date.now())
    const store = cache?.store ?? createMemoryStore<T>({
        now,
    })

    const isDecisive = (answer: SourceAnswer<T, M> | null): boolean =>
        answer !== null && (answer.kind === 'found' || stopOnNotFound)

    const skippedRun = (source: Source<Q, T, M>, reason: unknown): SourceRun<T, M> => {
        const attempt: Attempt<M> = {
            source: source.name,
            attempt: 1,
            outcome: 'skipped',
            code: interruptionCode(reason),
            message: errorMessage(reason),
            error: null,
            meta: null,
            startedAt: new Date(now()),
            durationMs: 0,
        }
        options.onAttempt?.(attempt)

        return {
            source: source.name,
            answer: null,
            attempts: [attempt],
        }
    }

    const runSequential = async (
        query: Q,
        signal: AbortSignal,
        deadlineAt: number | undefined,
    ): Promise<SourceRun<T, M>[]> => {
        const runs: SourceRun<T, M>[] = []

        for (const source of sources) {
            if (signal.aborted) {
                runs.push(skippedRun(source, signal.reason))
                continue
            }

            const run = await source.run(query, {
                signal,
                deadlineAt,
                onAttempt: options.onAttempt,
            })
            runs.push(run)

            if (! settleAll && isDecisive(run.answer)) {
                break
            }
        }

        return runs
    }

    const runParallel = async (
        query: Q,
        controller: AbortController,
        deadlineAt: number | undefined,
    ): Promise<SourceRun<T, M>[]> => {
        const runs: (SourceRun<T, M> | undefined)[] = sources.map(() => undefined)
        const decided = (): boolean => {
            for (const run of runs) {
                if (run === undefined) {
                    return false
                }

                if (isDecisive(run.answer)) {
                    return true
                }
            }

            return true
        }

        if (controller.signal.aborted) {
            return sources.map((source) => skippedRun(source, controller.signal.reason))
        }

        await Promise.all(
            sources.map(async (source, index) => {
                runs[index] = await source.run(query, {
                    signal: controller.signal,
                    deadlineAt,
                    onAttempt: options.onAttempt,
                })

                if (! settleAll && decided()) {
                    controller.abort(new Interruption('CANCELLED', 'Another source already answered'))
                }
            }),
        )

        return runs.filter((run) => run !== undefined)
    }

    const toAnswer = (run: SourceRun<T, M>): Answer<T> | null => {
        if (run.answer === null) {
            return null
        }

        if (run.answer.kind === 'found') {
            return {
                source: run.source,
                status: 'found',
                value: run.answer.value,
            }
        }

        return {
            source: run.source,
            status: 'not_found',
            value: run.answer.value,
        }
    }

    const fromAnswer = (
        winner: Answer<T>,
        answers: Answer<T>[],
        attempts: Attempt<M>[],
        cached: boolean,
    ): CascadeResult<T, M> => {
        if (winner.status === 'found') {
            return {
                status: 'found',
                value: winner.value,
                source: winner.source,
                cached,
                answers,
                attempts,
            }
        }

        return {
            status: 'not_found',
            value: winner.value,
            source: winner.source,
            cached,
            answers,
            attempts,
        }
    }

    const remember = async (query: Q, winner: Answer<T>): Promise<void> => {
        if (! cache) {
            return
        }

        const ttlMs = winner.status === 'found' ? cache.ttlMs.found : (cache.ttlMs.notFound ?? 0)

        if (ttlMs > 0) {
            await store.set(cache.key(query), winner, ttlMs)
        }
    }

    return {
        async run(query, runOptions = {}) {
            const external = runOptions.signal
            const rejectOnAbort = (runOptions.onAbort ?? 'reject') === 'reject'

            if (rejectOnAbort) {
                external?.throwIfAborted()
            }

            if (cache && ! runOptions.fresh) {
                const hit = await store.get(cache.key(query))

                if (hit !== undefined) {
                    return fromAnswer(hit, [hit], [], true)
                }
            }

            const controller = new AbortController()
            const forward = () => controller.abort(external?.reason)
            const startedAt = now()
            const deadlines = [
                options.deadlineMs === undefined ? Infinity : startedAt + options.deadlineMs,
                runOptions.deadlineMs === undefined ? Infinity : startedAt + runOptions.deadlineMs,
                runOptions.deadlineAt ?? Infinity,
            ]
            const earliest = Math.min(...deadlines)
            const deadlineAt = earliest === Infinity ? undefined : earliest
            const expire = () => controller.abort(new Interruption('DEADLINE', 'Cascade deadline exceeded'))
            const expired = deadlineAt !== undefined && deadlineAt <= startedAt
            const timer = deadlineAt === undefined || expired ? null : setTimeout(expire, deadlineAt - startedAt)

            if (expired) {
                expire()
            }

            if (external?.aborted) {
                forward()
            }

            external?.addEventListener('abort', forward, {
                once: true,
            })

            try {
                const runs =
                    mode === 'parallel'
                        ? await runParallel(query, controller, deadlineAt)
                        : await runSequential(query, controller.signal, deadlineAt)

                if (rejectOnAbort) {
                    external?.throwIfAborted()
                }

                const attempts = runs.flatMap((run) => run.attempts)
                const answers = runs.map(toAnswer).filter((answer) => answer !== null)
                const winner = stopOnNotFound
                    ? answers[0]
                    : (answers.find((answer) => answer.status === 'found') ?? answers[0])

                if (winner === undefined) {
                    return {
                        status: 'unavailable',
                        source: null,
                        cached: false,
                        answers: [],
                        attempts,
                    }
                }

                await remember(query, winner)

                return fromAnswer(winner, answers, attempts, false)
            } finally {
                if (timer !== null) {
                    clearTimeout(timer)
                }

                external?.removeEventListener('abort', forward)
            }
        },
    }
}
