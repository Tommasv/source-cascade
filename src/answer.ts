export interface Found<T, M = unknown> {
    kind: 'found'
    value: T
    meta: M | null
}

export interface NotFound<T, M = unknown> {
    kind: 'not_found'
    value: T | null
    meta: M | null
}

export type SourceAnswer<T, M = unknown> = Found<T, M> | NotFound<T, M>

export function found<T, M = unknown>(value: T, meta: M | null = null): Found<T, M> {
    return {
        kind: 'found',
        value,
        meta,
    }
}

export function notFound<T = never, M = unknown>(value: T | null = null, meta: M | null = null): NotFound<T, M> {
    return {
        kind: 'not_found',
        value,
        meta,
    }
}

export interface SourceUnavailableOptions {
    code?: string | null
    retryable?: boolean
    retryAfterMs?: number | null
    meta?: unknown
    cause?: unknown
}

export class SourceUnavailable extends Error {
    override readonly name = 'SourceUnavailable'
    readonly code: string
    readonly retryable: boolean
    readonly retryAfterMs: number | null
    readonly meta: unknown

    constructor(message?: string | SourceUnavailableOptions, options: SourceUnavailableOptions = {}) {
        const settings = typeof message === 'object' ? message : options
        const code = settings.code ?? 'UNAVAILABLE'
        super(typeof message === 'string' ? message : code, {
            cause: settings.cause,
        })
        this.code = code
        this.retryable = settings.retryable ?? true
        this.retryAfterMs = settings.retryAfterMs ?? null
        this.meta = settings.meta ?? null
    }
}
