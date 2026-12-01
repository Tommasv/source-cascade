import { defineSource, type SourceAnswer, type SourceContext, type SourceDefinition } from '../src/index.js'

export type Step<T> = (context: SourceContext) => Promise<SourceAnswer<T>>

export function answer<T>(value: SourceAnswer<T>): Step<T> {
    return () => Promise.resolve(value)
}

export function fail<T>(error: unknown): Step<T> {
    return () => Promise.reject(error)
}

export function after<T>(ms: number, step: Step<T>): Step<T> {
    return (context) =>
        new Promise((resolve, reject) => {
            const timer = setTimeout(() => step(context).then(resolve, reject), ms)
            context.signal.addEventListener('abort', () => {
                clearTimeout(timer)
                reject(context.signal.reason)
            })
        })
}

export function hang<T>(): Step<T> {
    return (context) =>
        new Promise((_resolve, reject) => {
            context.signal.addEventListener('abort', () => reject(context.signal.reason))
        })
}

export function deaf<T>(): Step<T> {
    return () => new Promise(() => undefined)
}

export function scripted<Q, T>(
    name: string,
    steps: Step<T>[],
    options: Omit<SourceDefinition<Q, T>, 'name' | 'fetch'> = {},
) {
    const queue = [...steps]
    const calls: Q[] = []
    const source = defineSource<Q, T>({
        ...options,
        name,
        fetch(query, context) {
            calls.push(query)
            const step = queue.shift()

            if (! step) {
                throw new Error(`No scripted step left for ${name}`)
            }

            return step(context)
        },
    })

    return {
        source,
        calls,
    }
}
