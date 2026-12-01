import stylistic from '@stylistic/eslint-plugin'

export { stylistic }

const unaryOps = [
    'error', {
        words: true,
        nonwords: false,
        overrides: {
            '!': true,
        },
    },
]

export const styleRules = {
    curly: ['error', 'all'],
    '@stylistic/space-unary-ops': unaryOps,
    '@stylistic/padding-line-between-statements': [
        'error',
        {
            blankLine: 'always',
            prev: '*',
            next: ['if', 'return', 'for', 'while', 'switch', 'try'],
        },
        {
            blankLine: 'always',
            prev: 'block-like',
            next: '*',
        },
    ],
    '@stylistic/object-curly-newline': [
        'error',
        {
            ObjectExpression: {
                minProperties: 1,
            },
            ObjectPattern: {
                consistent: true,
            },
            ImportDeclaration: {
                consistent: true,
            },
            ExportDeclaration: {
                consistent: true,
            },
            TSTypeLiteral: {
                minProperties: 1,
            },
            TSInterfaceBody: {
                minProperties: 1,
            },
        },
    ],
    '@stylistic/object-property-newline': 'error',
    '@stylistic/member-delimiter-style': [
        'error',
        {
            multiline: {
                delimiter: 'none',
            },
            singleline: {
                delimiter: 'semi',
                requireLast: false,
            },
        },
    ],
    '@stylistic/indent': [
        'error', 4, {
            SwitchCase: 1,
        },
    ],
    '@stylistic/no-trailing-spaces': 'error',
    '@stylistic/comma-dangle': ['error', 'always-multiline'],
    '@stylistic/array-bracket-newline': [
        'error', {
            multiline: true,
        },
    ],
    '@stylistic/array-element-newline': ['error', 'consistent'],
}

export const vueStyleRules = {
    'vue/space-unary-ops': unaryOps,
}
