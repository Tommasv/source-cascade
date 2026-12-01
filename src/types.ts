export type AttemptOutcome = 'found' | 'not_found' | 'error' | 'timeout' | 'skipped' | 'aborted'

export interface Attempt<M = unknown> {
    source: string
    attempt: number
    outcome: AttemptOutcome
    code: string | null
    message: string | null
    error: unknown
    meta: M | null
    startedAt: Date
    durationMs: number
}

export type Answer<T> =
    | {
        source: string
        status: 'found'
        value: T
    }
    | {
        source: string
        status: 'not_found'
        value: T | null
    }

interface ResultBase<T, M> {
    answers: Answer<T>[]
    attempts: Attempt<M>[]
}

export interface FoundResult<T, M = unknown> extends ResultBase<T, M> {
    status: 'found'
    value: T
    source: string
    cached: boolean
}

export interface NotFoundResult<T, M = unknown> extends ResultBase<T, M> {
    status: 'not_found'
    value: T | null
    source: string
    cached: boolean
}

export interface UnavailableResult<T, M = unknown> extends ResultBase<T, M> {
    status: 'unavailable'
    source: null
    cached: false
}

export type CascadeResult<T, M = unknown> = FoundResult<T, M> | NotFoundResult<T, M> | UnavailableResult<T, M>
