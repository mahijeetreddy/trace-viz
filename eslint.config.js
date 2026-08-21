// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'playwright-report', 'test-results'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    // The heap boundary. Delta encoding only stays invisible to the views if
    // nothing outside engine/ indexes into a frame's heap directly — everything
    // else goes through materialize()/resolve(). See CLAUDE.md.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/engine/**', 'src/types.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[property.name='heap']",
          message:
            'Do not read frame.heap outside src/engine/. Use materialize(trace, i) or resolve(trace, i, ref).',
        },
      ],
    },
  },
);
