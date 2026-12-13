import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const vscodeRestriction = {
    paths: [
        {
            name: 'vscode',
            message: 'The language core must stay independent from VS Code. Import vscode only in src/extension.ts and src/providers/**.'
        }
    ]
};

export default tseslint.config(
    {
        ignores: ['dist/**', 'node_modules/**', '*.vsix', '**/*.js', '**/*.mjs']
    },
    js.configs.recommended,
    ...tseslint.configs.strictTypeChecked,
    {
        languageOptions: {
            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname
            }
        },
        rules: {
            '@typescript-eslint/no-explicit-any': 'error',
            '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
            '@typescript-eslint/consistent-type-imports': 'error',
            'no-restricted-imports': ['error', vscodeRestriction]
        }
    },
    {
        files: ['src/extension.ts', 'src/providers/**/*.ts'],
        rules: {
            'no-restricted-imports': 'off'
        }
    },
    {
        files: ['test/**/*.ts'],
        rules: {
            '@typescript-eslint/no-non-null-assertion': 'off'
        }
    }
);
