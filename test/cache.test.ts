import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCascade, createMemoryStore, found, notFound, type Answer, type CacheStore } from '../src/index.js'
import { answer, fail, scripted } from './helpers.js'

beforeEach(() => {
    vi.useFakeTimers()
})

afterEach(() => {
    vi.useRealTimers()
})

const ttlMs = {
    found: 60_000,
    notFound: 10_000,
}

describe('cache', () => {
    it('serves a found answer from the cache until it expires', async () => {
        const source = scripted<string, number>('source', [answer(found(1)), answer(found(2))])
        const cascade = createCascade([source.source], {
            cache: {
                key: (query) => query,
                ttlMs,
            },
        })

        await cascade.run('q')
        const cached = await cascade.run('q')
        vi.advanceTimersByTime(60_000)
        const fresh = await cascade.run('q')

        expect(cached).toEqual({
            status: 'found',
            value: 1,
            source: 'source',
            cached: true,
            answers: [
                {
                    source: 'source',
                    status: 'found',
                    value: 1,
                },
            ],
            attempts: [],
        })
        expect(fresh).toMatchObject({
            value: 2,
            cached: false,
        })
        expect(source.calls).toHaveLength(2)
    })

    it('uses a separate lifetime for negative answers', async () => {
        const source = scripted<string, number>('source', [answer(notFound()), answer(found(1))])
        const cascade = createCascade([source.source], {
            cache: {
                key: (query) => query,
                ttlMs,
            },
        })

        await cascade.run('q')
        expect((await cascade.run('q')).cached).toBe(true)
        vi.advanceTimersByTime(10_000)

        expect(await cascade.run('q')).toMatchObject({
            status: 'found',
            cached: false,
        })
    })

    it('does not cache negative answers without a lifetime', async () => {
        const source = scripted<string, number>('source', [answer(notFound()), answer(notFound())])
        const cascade = createCascade([source.source], {
            cache: {
                key: (query) => query,
                ttlMs: {
                    found: 60_000,
                },
            },
        })

        await cascade.run('q')
        await cascade.run('q')

        expect(source.calls).toHaveLength(2)
    })

    it('never caches an outage', async () => {
        const source = scripted<string, number>('source', [fail(new Error('down')), answer(found(1))])
        const cascade = createCascade([source.source], {
            cache: {
                key: (query) => query,
                ttlMs,
            },
        })

        expect((await cascade.run('q')).status).toBe('unavailable')
        expect((await cascade.run('q')).status).toBe('found')
    })

    it('bypasses the cache for a fresh run and stores the new answer', async () => {
        const source = scripted<string, number>('source', [answer(found(1)), answer(found(2))])
        const cascade = createCascade([source.source], {
            cache: {
                key: (query) => query,
                ttlMs,
            },
        })

        await cascade.run('q')
        const fresh = await cascade.run('q', {
            fresh: true,
        })
        const cached = await cascade.run('q')

        expect(fresh).toMatchObject({
            value: 2,
            cached: false,
        })
        expect(cached).toMatchObject({
            value: 2,
            cached: true,
        })
    })

    it('works with an asynchronous custom store', async () => {
        const saved = new Map<string, Answer<number>>()
        const store: CacheStore<number> = {
            get: (key) => Promise.resolve(saved.get(key)),
            set: (key, item) => {
                saved.set(key, item)

                return Promise.resolve()
            },
        }
        const source = scripted<{
            id: number
        }, number>('source', [answer(found(1))])
        const cascade = createCascade([source.source], {
            cache: {
                key: (query) => `id:${query.id}`,
                ttlMs,
                store,
            },
        })

        await cascade.run({
            id: 5,
        })
        const cached = await cascade.run({
            id: 5,
        })

        expect(saved.has('id:5')).toBe(true)
        expect(cached.cached).toBe(true)
    })
})

describe('memory store', () => {
    it('evicts the oldest entries above the limit', () => {
        const store = createMemoryStore<number>({
            maxEntries: 2,
        })
        const entry = (value: number): Answer<number> => ({
            source: 'source',
            status: 'found',
            value,
        })

        store.set('a', entry(1), 1000)
        store.set('b', entry(2), 1000)
        store.set('a', entry(3), 1000)
        store.set('c', entry(4), 1000)

        expect(store.get('b')).toBeUndefined()
        expect(store.get('a')).toEqual(entry(3))
        expect(store.get('c')).toEqual(entry(4))
    })
})
