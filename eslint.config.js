'use strict';

// ESLint 10 flat config. Replaces the former airbnb-base setup (which does not
// support ESLint 9+): the official recommended rules plus the airbnb rules this
// code base relies on; formatting is left to prettier.
const js = require('@eslint/js');
const globals = require('globals');
const prettier = require('eslint-config-prettier');

module.exports = [
  {
    ignores: ['web/assets/tinycon.min.js', 'web/assets/ansi_up.js', 'dist/'],
  },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      'no-var': 'error',
      'prefer-const': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-use-before-define': [
        'error',
        { functions: true, classes: true, variables: true },
      ],
      'no-param-reassign': 'error',
      'no-shadow': 'error',
      'prefer-arrow-callback': 'error',
      'prefer-template': 'error',
      'object-shorthand': 'error',
      'no-unused-vars': ['error', { args: 'after-used', caughtErrors: 'none' }],
    },
  },
  {
    files: ['test/**/*.js'],
    languageOptions: {
      globals: { ...globals.mocha },
    },
    rules: {
      'no-unused-expressions': 'off',
    },
  },
  {
    files: ['web/assets/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { ...globals.browser },
    },
    rules: {
      'no-var': 'off',
      'prefer-arrow-callback': 'off',
      'prefer-template': 'off',
    },
  },
  prettier,
];
