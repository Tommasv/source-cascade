export type Release = () => void

export interface Limiter {
    acquire(signal: AbortSignal): Promise<Release>
}

export function createLimiter(maxConcurrent: number | undefined): Limiter {
    if (maxConcurrent === undefined) {
        return {
            acquire: (signal) => (signal.aborted ? Promise.reject(signal.reason) : Promise.resolve(() => undefined)),
        }
    }

    let active = 0
    const queue: (() => void)[] = []
    const release: Release = () => {
        const next = queue.shift()

        if (next) {
            next()

            return
        }

        active--
    }

    return {
        acquire(signal) {
            if (signal.aborted) {
                return Promise.reject(signal.reason)
            }

            if (active < maxConcurrent) {
                active++

                return Promise.resolve(release)
            }

            return new Promise((resolve, reject) => {
                const grant = () => {
                    signal.removeEventListener('abort', onAbort)
                    resolve(release)
                }

                const onAbort = () => {
                    queue.splice(queue.indexOf(grant), 1)
                    reject(signal.reason)
                }

                queue.push(grant)
                signal.addEventListener('abort', onAbort, {
                    once: true,
                })
            })
        },
    }
}
