export class Interruption extends Error {
    readonly code: string

    constructor(code: string, message: string) {
        super(message)
        this.code = code
    }
}

export function interruptionCode(reason: unknown): string {
    return reason instanceof Interruption ? reason.code : 'ABORTED'
}

export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(signal.reason)

            return
        }

        const onAbort = () => {
            clearTimeout(timer)
            reject(signal.reason)
        }

        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort)
            resolve()
        }, ms)
        signal.addEventListener('abort', onAbort, {
            once: true,
        })
    })
}

export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(signal.reason)

        if (signal.aborted) {
            promise.catch(() => undefined)
            onAbort()

            return
        }

        signal.addEventListener('abort', onAbort, {
            once: true,
        })
        promise.then(
            (value) => {
                signal.removeEventListener('abort', onAbort)
                resolve(value)
            },
            (error: unknown) => {
                signal.removeEventListener('abort', onAbort)
                reject(error)
            },
        )
    })
}
