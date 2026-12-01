import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import { styleRules, stylistic } from './eslint.style.js'

export default tseslint.config(
    {
        ignores: ['dist', 'coverage', '.pnpm-store'],
    },
    js.configs.recommended,
    ...tseslint.configs.strict,
    {
        plugins: {
            '@stylistic': stylistic,
        },
        rules: styleRules,
    },
)
