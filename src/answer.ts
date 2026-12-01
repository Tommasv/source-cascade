export interface Found<T, M = unknown> {
    kind: 'found'
    value: T
    meta: M | null
}

export interface NotFound<M = unknown> {
    kind: 'not_found'
    meta: M | null
}

export type SourceAnswer<T, M = unknown> = Found<T, M> | NotFound<M>

export function found<T, M = unknown>(value: T, meta: M | null = null): Found<T, M> {
    return {
        kind: 'found',
        value,
        meta,
    }
}

export function notFound<M = unknown>(meta: M | null = null): NotFound<M> {
    return {
        kind: 'not_found',
        meta,
    }
}

export interface SourceUnavailableOptions {
    code?: string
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

    constructor(message: string, options: SourceUnavailableOptions = {}) {
        super(message, {
            cause: options.cause,
        })
        this.code = options.code ?? 'UNAVAILABLE'
        this.retryable = options.retryable ?? true
        this.retryAfterMs = options.retryAfterMs ?? null
        this.meta = options.meta ?? null
    }
}
