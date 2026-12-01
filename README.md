# source-cascade

Ask several unreliable sources for the same information, in order. When one is down, fall back to the next.
Every result says **which source answered** and **what happened with every other source**.

Useful wherever the same data is available from more than one flaky service: business registries, VAT
numbers, exchange rates, geocoding, parcel tracking.

- Three outcomes per source: **found**, **not found** (a real, negative answer) and **unavailable** (outage,
  timeout, error). An outage is never reported as "not found".
- Per-source timeout, retry with backoff and `Retry-After`, circuit breaker and concurrency limit.
- Overall deadline and cancellation through `AbortSignal`.
- Sequential or parallel (priority-ordered) querying.
- Optional cache of definitive answers; outages are never cached.
- A full attempt log on every result, ready to be stored as an audit trail.
- No runtime dependencies. ESM only, written in TypeScript. Node.js 22+, Deno, Bun and browsers.

## Install

The package is not published to npm yet. Install it from the Git repository; it builds itself through its
`prepare` script.

With npm:

```sh
npm install git+https://gitlab.com/porque-cartmans-git/source-cascade.git#v0.2.0
```

pnpm 11 runs build scripts of Git dependencies only when they are allowed, and the allowance is tied to the
exact commit. Pin the commit of the release:

```sh
pnpm add git+https://gitlab.com/porque-cartmans-git/source-cascade.git#251ebf3c375accafd6f9e5385d19a7c6432ea891
```

and allow its archive in `pnpm-workspace.yaml` (pnpm prints the exact key when it is missing):

```yaml
allowBuilds:
    source-cascade@https://gitlab.com/porque-cartmans-git/source-cascade/-/archive/251ebf3c375accafd6f9e5385d19a7c6432ea891/source-cascade-251ebf3c375accafd6f9e5385d19a7c6432ea891.tar.gz: true
```

When the library is a dependency of a workspace package, `pnpm deploy` treats it as an exotic subdependency
and refuses it. Pass `--config.block-exotic-subdeps=false` to that command only.

## Quick start

```ts
import { createCascade, defineSource, found, notFound, SourceUnavailable } from 'source-cascade'

interface RateQuery {
    base: string
    quote: string
}

function rateSource(name: string, url: string) {
    return defineSource<RateQuery, number>({
        name,
        timeoutMs: 3000,
        retry: {
            attempts: 2,
            delayMs: 500,
        },
        async fetch(query, { signal }) {
            const response = await fetch(`${url}/${query.base}/${query.quote}`, {
                signal,
            })

            if (response.status === 404) {
                return notFound()
            }

            if (! response.ok) {
                throw new SourceUnavailable(`HTTP ${response.status}`, {
                    code: 'HTTP_ERROR',
                    retryable: response.status >= 500,
                })
            }

            return found(Number(await response.text()))
        },
    })
}

const rates = createCascade(
    [rateSource('primary', 'https://rates.example.com'), rateSource('backup', 'https://backup.example.org')],
    {
        deadlineMs: 8000,
    },
)

const result = await rates.run({
    base: 'EUR',
    quote: 'CZK',
})

if (result.status === 'found') {
    console.log(`${result.value} (from ${result.source})`)
}
```

## Defining a source

A source is a name plus an async `fetch(query, context)` function:

- return `found(value, meta?)` when the source has the data,
- return `notFound(value?, meta?)` when the source answered that the data does not exist. The optional value
  keeps whatever the source said about the missing record, for example the name of a deregistered company,
- throw anything when the source could not answer. Throw `SourceUnavailable` to control the error code,
  whether it is worth retrying and how long to wait. It takes a message and options, or options only:
  `new SourceUnavailable({ code: 'MAINTENANCE' })` uses the code as the message.

The `context` argument carries:

- `signal` – aborted on timeout, at the cascade deadline and when the caller cancels; pass it to `fetch`,
- `attempt` – the attempt number, starting at 1,
- `setMeta(meta)` – records metadata for the attempt before waiting for the answer, so that an attempt that
  times out or is aborted still carries it (for example the request that was sent). Metadata passed to
  `found`, `notFound` or `SourceUnavailable` takes precedence.

```ts
import { defineSource, found, notFound, SourceUnavailable } from 'source-cascade'

interface Exchange {
    url: string
    status: number | null
}

interface Company {
    id: string
    name: string
}

const registry = defineSource<string, Company, Exchange>({
    name: 'registry',
    timeoutMs: 4000,
    maxConcurrent: 4,
    retry: {
        attempts: 3,
        delayMs: 250,
        factor: 2,
        maxDelayMs: 2000,
        jitter: true,
    },
    circuitBreaker: {
        failureThreshold: 5,
        cooldownMs: 30_000,
    },
    isRetryable: (error) => ! (error instanceof SyntaxError),
    async fetch(id, { signal, setMeta }) {
        const url = `https://registry.example.com/companies/${encodeURIComponent(id)}`
        setMeta({
            url,
            status: null,
        })
        const response = await fetch(url, {
            signal,
        })
        const exchange = {
            url,
            status: response.status,
        }

        if (response.status === 404) {
            return notFound(null, exchange)
        }

        if (response.status === 429 || response.status >= 500) {
            throw new SourceUnavailable(`HTTP ${response.status}`, {
                code: 'HTTP_ERROR',
                retryAfterMs: Number(response.headers.get('retry-after') ?? 0) * 1000 || null,
                meta: exchange,
            })
        }

        return found((await response.json()) as Company, exchange)
    },
})
```

| Option | Default | Meaning |
|---|---|---|
| `timeoutMs` | none | Abort one attempt after this time. Also applies to sources that ignore the signal. |
| `retry.attempts` | `1` | Total attempts, including the first one. |
| `retry.delayMs` | `0` | Pause before the first retry. |
| `retry.factor` | `2` | Multiplier of the pause for every further retry. |
| `retry.maxDelayMs` | none | Upper limit of the pause, including `retryAfterMs`. |
| `retry.jitter` | `true` | Randomise the pause between 50 % and 100 % of its value. |
| `retry.onTimeout` | `true` | Whether a timed-out attempt is retried. |
| `circuitBreaker.failureThreshold` | `5` | Consecutive failures that open the breaker. |
| `circuitBreaker.cooldownMs` | `30000` | How long an open breaker skips the source before letting one probe through. |
| `maxConcurrent` | unlimited | Concurrent calls to the source; the rest wait in a queue. |
| `isRetryable(error)` | always `true` | Decides about errors that are not `SourceUnavailable`. |
| `now` | `Date.now` | Clock for attempt timestamps, durations and the breaker cooldown. Waiting still uses `setTimeout`. |

Only failures are retried: a timeout (unless `retry.onTimeout` is `false`), a thrown error or a
`SourceUnavailable` with `retryable: true` (the default). `found` and `notFound` are answers and are never retried. A retry is skipped when its pause would
end after the cascade deadline.

The circuit breaker counts consecutive failures; a `notFound` answer resets the count like `found` does. The
breaker is off unless `circuitBreaker` is set. Its state lives in the source object, so every cascade using the
same source shares it:

```ts
registry.circuit()
// { state: 'closed' | 'open' | 'half_open', failures: 0, openedAt: null }
```

A source can also be used on its own, with its retry, timeout and breaker:

```ts
const run = await registry.run('12345678')
// { source: 'registry', answer: { kind: 'found', value: { ... }, meta: { ... } } | null, attempts: [...] }
```

## Composing a cascade

```ts
import { createCascade } from 'source-cascade'

const companies = createCascade([registry, mirror, archive], {
    mode: 'sequential',
    settle: 'first',
    deadlineMs: 10_000,
    onNotFound: 'stop',
    onAttempt: (attempt) => console.debug(attempt),
})

const controller = new AbortController()
const result = await companies.run('12345678', {
    signal: controller.signal,
})
```

All sources of one cascade share the query type, the value type and the metadata type. Adapt different APIs
inside each source's `fetch`.

| Option | Default | Meaning |
|---|---|---|
| `mode` | `'sequential'` | `'sequential'` asks one source after another. `'parallel'` asks all at once and prefers the earliest source in the list that gives an answer; once that answer is known, the remaining calls are cancelled. |
| `settle` | `'first'` | `'all'` asks every source and collects every answer, for example to detect disagreement between sources. |
| `deadlineMs` | none | Time limit for the whole run. When it passes, the running attempt is aborted, the remaining sources are skipped and the result is `unavailable` unless an answer was found already. |
| `onNotFound` | `'stop'` | `'stop'` treats a negative answer as final. `'continue'` keeps asking: another source may know the answer. |
| `cache` | none | See [Cache](#cache). |
| `onAttempt` | none | Called with every attempt as soon as it ends. |
| `now` | `Date.now` | Clock for the deadline, skipped attempts and the default cache store. |

`run(query, options)` accepts:

- `signal` – cancels the run. By default the promise rejects with `signal.reason`, the same as `fetch`.
- `onAbort: 'result'` – on cancellation, resolve with the result so far instead: the running attempt is
  `aborted`, the remaining sources are `skipped`, both with code `ABORTED`.
- `deadlineMs` or `deadlineAt` (a timestamp in milliseconds) – a deadline for this run, for example the rest of
  a larger time budget. When the cascade has a `deadlineMs` too, the earlier one applies. A deadline that has
  already passed skips every source.
- `fresh` – skips the cache lookup; the new answer is still stored.

## The result

```ts
type CascadeResult<T, M> =
    | {
        status: 'found'
        value: T
        source: string
        cached: boolean
        answers: Answer<T>[]
        attempts: Attempt<M>[]
    }
    | {
        status: 'not_found'
        value: T | null
        source: string
        cached: boolean
        answers: Answer<T>[]
        attempts: Attempt<M>[]
    }
    | {
        status: 'unavailable'
        source: null
        cached: false
        answers: []
        attempts: Attempt<M>[]
    }
```

- `source` – the source the answer comes from.
- `answers` – every answer that was received, in source order: `{ source, status: 'found', value }` or
  `{ source, status: 'not_found', value }`.
- `attempts` – every attempt, in source order, including retries and skipped sources:

```ts
interface Attempt<M> {
    source: string
    attempt: number
    outcome: 'found' | 'not_found' | 'error' | 'timeout' | 'skipped' | 'aborted'
    code: string | null
    message: string | null
    error: unknown
    meta: M | null
    startedAt: Date
    durationMs: number
}
```

Codes set by the library: `TIMEOUT` (attempt timed out), `DEADLINE` (cascade deadline), `CIRCUIT_OPEN`
(breaker open), `CANCELLED` (another source already answered in parallel mode), `ABORTED` (cancelled by the
caller) and `ERROR` (an error other than `SourceUnavailable`). `SourceUnavailable` without a code gets
`UNAVAILABLE`.

An example of a fallback after an outage:

```js
{
    status: 'found',
    value: 25.21,
    source: 'backup',
    cached: false,
    answers: [{ source: 'backup', status: 'found', value: 25.21 }],
    attempts: [
        { source: 'primary', attempt: 1, outcome: 'timeout', code: 'TIMEOUT', durationMs: 3000, ... },
        { source: 'primary', attempt: 2, outcome: 'error', code: 'HTTP_ERROR', message: 'HTTP 503', ... },
        { source: 'backup', attempt: 1, outcome: 'found', code: null, durationMs: 120, ... },
    ],
}
```

If you prefer exceptions, `unwrap` returns the value of a found result and throws `CascadeError` otherwise.
The error carries the whole result:

```ts
import { CascadeError, unwrap } from 'source-cascade'

try {
    const company = unwrap(await companies.run('12345678'))
    console.log(company.name)
} catch (error) {
    if (error instanceof CascadeError) {
        console.log(error.result.status, error.result.attempts)
    }
}
```

## Cache

```ts
import { createCascade, createMemoryStore } from 'source-cascade'

const cachedCompanies = createCascade([registry, mirror], {
    cache: {
        key: (id) => id,
        ttlMs: {
            found: 60 * 60_000,
            notFound: 5 * 60_000,
        },
        store: createMemoryStore({
            maxEntries: 5000,
        }),
    },
})
```

- Only answers are cached; `unavailable` results never are.
- `ttlMs.notFound` defaults to `0`, which means negative answers are not cached.
- A cached result has `cached: true`, the original `source` and an empty `attempts` list.
- The default store keeps up to 1000 entries in memory and drops the oldest. Any object with
  `get(key)` and `set(key, answer, ttlMs)` works as a store; both may return promises (Redis, a database).

## Testing code that uses a cascade

The library only uses `setTimeout` and `Date.now()`, so fake timers work as expected:

```ts
import { expect, it, vi } from 'vitest'
import { createCascade, defineSource, found } from 'source-cascade'

it('falls back when the primary source hangs', async () => {
    vi.useFakeTimers()
    const primary = defineSource<string, number>({
        name: 'primary',
        timeoutMs: 1000,
        fetch: () => new Promise(() => undefined),
    })
    const backup = defineSource<string, number>({
        name: 'backup',
        fetch: async () => found(42),
    })

    const pending = createCascade([primary, backup]).run('query')
    await vi.advanceTimersByTimeAsync(1000)

    expect(await pending).toMatchObject({
        status: 'found',
        source: 'backup',
    })
})
```

## Compared with other libraries

- [cockatiel](https://github.com/connor4312/cockatiel) offers retry, circuit breaker, timeout, bulkhead and
  fallback policies that compose well. If you need resilience around a single call, use it. Its fallback is a
  single value or function, though, and it has no notion of "not found" versus "unavailable" or of where a
  result came from.
- [opossum](https://github.com/nodeshift/opossum) is a circuit breaker around one function, built on Node.js
  events.
- [p-retry](https://github.com/sindresorhus/p-retry) retries one function.
- `Promise.any` returns the first success of parallel promises, without priority, timeouts or provenance.

The building blocks here are not new; a cascade can be built from cockatiel and a loop. What this library adds
is the assembled behaviour with a result shaped around provenance: the three outcomes, the answer of every
source and a complete attempt log.

## Development

Everything runs in Docker:

```sh
docker compose run --rm dev pnpm install
docker compose run --rm dev pnpm check
```

`pnpm check` runs ESLint, the TypeScript check, the Vitest suite and the build.

## License

MIT
