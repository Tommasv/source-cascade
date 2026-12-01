import type { Answer } from './types.js'

export interface CacheStore<T> {
    get(key: string): Answer<T> | undefined | Promise<Answer<T> | undefined>
    set(key: string, answer: Answer<T>, ttlMs: number): void | Promise<void>
}

export interface CacheOptions<Q, T> {
    key: (query: Q) => string
    ttlMs: {
        found: number
        notFound?: number
    }
    store?: CacheStore<T>
}

export interface MemoryStoreOptions {
    maxEntries?: number
    now?: () => number
}

export function createMemoryStore<T>(options: MemoryStoreOptions = {}): CacheStore<T> {
    const maxEntries = options.maxEntries ?? 1000
    const now = options.now ?? (() => Date.now())
    const entries = new Map<string, {
        answer: Answer<T>
        expiresAt: number
    }>()

    return {
        get(key) {
            const entry = entries.get(key)

            if (entry === undefined) {
                return undefined
            }

            if (entry.expiresAt <= now()) {
                entries.delete(key)

                return undefined
            }

            return entry.answer
        },
        set(key, answer, ttlMs) {
            entries.delete(key)
            entries.set(key, {
                answer,
                expiresAt: now() + ttlMs,
            })

            for (const oldest of entries.keys()) {
                if (entries.size <= maxEntries) {
                    break
                }

                entries.delete(oldest)
            }
        },
    }
}
