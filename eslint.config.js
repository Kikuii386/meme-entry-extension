// ESLint (flat config). Besides the usual rules it enforces the SPEC's hard constraints:
//  - no eval / new Function / string timers, no HTML injection (innerHTML & co.)
//  - network access only from src/background/http.ts (nothing else can send data anywhere)
//  - promises must be awaited or explicitly voided (MV3 handlers silently die otherwise)
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const nodeGlobals = { process: 'readonly', console: 'readonly', URL: 'readonly', fetch: 'readonly', setTimeout: 'readonly', Buffer: 'readonly' };

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'reference/**', 'releases/**', 'docs/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts', 'tests/**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { arguments: false, attributes: false } }],
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-syntax': ['error',
        { selector: "MemberExpression[property.name=/^(innerHTML|outerHTML)$/]", message: 'ห้ามใส่ HTML — ใช้ h() / textContent (SPEC: escape ทุก string จาก API)' },
        { selector: "CallExpression[callee.property.name='insertAdjacentHTML']", message: 'ห้ามใส่ HTML — ใช้ h()' },
        { selector: "CallExpression[callee.object.name='document'][callee.property.name=/^(write|writeln)$/]", message: 'ห้ามใช้ document.write' },
      ],
    },
  },
  {
    // only the HTTP layer may talk to the network
    files: ['src/**/*.ts'],
    ignores: ['src/background/http.ts'],
    rules: {
      'no-restricted-globals': ['error',
        { name: 'fetch', message: 'เรียกเครือข่ายผ่าน src/background/http.ts เท่านั้น' },
        { name: 'XMLHttpRequest', message: 'เรียกเครือข่ายผ่าน src/background/http.ts เท่านั้น' },
        { name: 'WebSocket', message: 'ห้ามเปิดการเชื่อมต่อออกนอกเครื่อง' },
        { name: 'EventSource', message: 'ห้ามเปิดการเชื่อมต่อออกนอกเครื่อง' },
      ],
      'no-restricted-properties': ['error',
        { object: 'navigator', property: 'sendBeacon', message: 'ห้ามส่งข้อมูลออกนอกเครื่อง' },
        { object: 'globalThis', property: 'fetch', message: 'เรียกเครือข่ายผ่าน src/background/http.ts เท่านั้น' },
      ],
    },
  },
  {
    files: ['tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  {
    files: ['scripts/**/*.mjs', '*.js', '*.config.ts'],
    languageOptions: { globals: nodeGlobals },
  },
);
