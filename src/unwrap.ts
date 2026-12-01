import type { CascadeResult, NotFoundResult, UnavailableResult } from './types.js'

export class CascadeError<T = unknown, M = unknown> extends Error {
    override readonly name = 'CascadeError'
    readonly result: NotFoundResult<T, M> | UnavailableResult<T, M>

    constructor(result: NotFoundResult<T, M> | UnavailableResult<T, M>) {
        super(
            result.status === 'not_found'
                ? `Not found (answered by ${result.source})`
                : `No source answered (${result.attempts.length} attempts)`,
        )
        this.result = result
    }
}

export function unwrap<T, M>(result: CascadeResult<T, M>): T {
    if (result.status === 'found') {
        return result.value
    }

    throw new CascadeError(result)
}
