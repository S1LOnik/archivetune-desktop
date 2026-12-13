const typescript = require('@typescript-eslint/parser');

module.exports = [{
  files: ['src/**/*.{ts,tsx}'],
  languageOptions: {
    parser: typescript,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
  rules: {
    'no-debugger': 'error',
    'no-dupe-else-if': 'error',
    'no-duplicate-case': 'error',
    'no-invalid-regexp': 'error',
    'no-unreachable': 'error',
    'no-unsafe-finally': 'error',
  },
}];
