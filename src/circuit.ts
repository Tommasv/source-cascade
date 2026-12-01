export interface CircuitBreakerOptions {
    failureThreshold?: number
    cooldownMs?: number
}

export interface CircuitState {
    state: 'closed' | 'open' | 'half_open'
    failures: number
    openedAt: Date | null
}

export interface Circuit {
    tryEnter(): boolean
    success(): void
    failure(): void
    leave(): void
    snapshot(): CircuitState
}

export function createCircuit(options: CircuitBreakerOptions | undefined, now: () => number): Circuit {
    const threshold = options ? (options.failureThreshold ?? 5) : Infinity
    const cooldownMs = options?.cooldownMs ?? 30_000
    let failures = 0
    let openedAt: number | null = null
    let probing = false
    const state = (): CircuitState['state'] => {
        if (openedAt === null) {
            return 'closed'
        }

        return now() - openedAt >= cooldownMs ? 'half_open' : 'open'
    }

    return {
        tryEnter() {
            const current = state()

            if (current === 'closed') {
                return true
            }

            if (current === 'open' || probing) {
                return false
            }

            probing = true

            return true
        },
        success() {
            failures = 0
            openedAt = null
            probing = false
        },
        failure() {
            failures++

            if (probing || failures >= threshold) {
                openedAt = now()
            }

            probing = false
        },
        leave() {
            probing = false
        },
        snapshot() {
            return {
                state: state(),
                failures,
                openedAt: openedAt === null ? null : new Date(openedAt),
            }
        },
    }
}
