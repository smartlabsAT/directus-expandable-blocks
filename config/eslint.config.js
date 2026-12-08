import js from '@eslint/js';
import typescript from '@typescript-eslint/eslint-plugin';
import typescriptParser from '@typescript-eslint/parser';
import vue from 'eslint-plugin-vue';
import vueParser from 'vue-eslint-parser';

/** Template literals that put dynamic values into request or admin paths without encodedPath. */
const UNENCODED_PATH_RULE = {
  selector: 'TemplateLiteral[expressions.length>0][quasis.0.value.raw=/^\\/(items|fields|collections|presets|expandable-blocks-api|admin)\\//]:not(TaggedTemplateExpression > TemplateLiteral)',
  message: 'Build request and admin paths with the encodedPath tag (or getAdminItemUrl) from src/utils/url-safety.ts so every segment is encoded.'
};

export default [
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs,ts,vue}'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        parser: typescriptParser,
        ecmaVersion: 2021,
        sourceType: 'module'
      },
      globals: {
        // Vue 3 Compiler Macros (auto-imported)
        defineProps: 'readonly',
        defineEmits: 'readonly',
        defineExpose: 'readonly',
        defineOptions: 'readonly',
        defineSlots: 'readonly',
        defineModel: 'readonly',
        withDefaults: 'readonly',
        
        // Node.js globals
        process: 'readonly',
        console: 'readonly',
        NodeJS: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        
        // Timer functions
        setInterval: 'readonly',
        clearInterval: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        
        // Browser globals
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        location: 'readonly',
        localStorage: 'readonly',
        sessionStorage: 'readonly',
        fetch: 'readonly',
        
        // Browser types
        Document: 'readonly',
        HTMLElement: 'readonly',
        HTMLAnchorElement: 'readonly',
        HTMLImageElement: 'readonly',
        HTMLInputElement: 'readonly',
        HTMLTextAreaElement: 'readonly',
        HTMLDivElement: 'readonly',
        Element: 'readonly',
        Node: 'readonly',
        NodeList: 'readonly',
        Event: 'readonly',
        KeyboardEvent: 'readonly',
        MouseEvent: 'readonly',
        DragEvent: 'readonly',
        CustomEvent: 'readonly',
        
        // Other browser APIs
        DOMParser: 'readonly',
        FileReader: 'readonly',
        Blob: 'readonly',
        File: 'readonly',
        FormData: 'readonly',
        Headers: 'readonly',
        Request: 'readonly',
        Response: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        
        // Web APIs
        IntersectionObserver: 'readonly',
        MutationObserver: 'readonly',
        ResizeObserver: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        AbortController: 'readonly',
        AbortSignal: 'readonly',
        ClipboardEvent: 'readonly',
        
        // Test globals
        global: 'readonly',
        vi: 'readonly',
        expect: 'readonly',
        describe: 'readonly',
        it: 'readonly',
        beforeEach: 'readonly',
        afterEach: 'readonly',
        beforeAll: 'readonly',
        afterAll: 'readonly',
        test: 'readonly'
      }
    },
    plugins: {
      '@typescript-eslint': typescript,
      vue
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { 
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_'
      }],
      'vue/multi-word-component-names': 'off',
      'vue/no-v-html': 'off',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'no-unused-vars': 'off' // Use TypeScript's version instead
    }
  },
  // Dynamic request and admin paths must encode every segment (src/utils/url-safety.ts)
  {
    files: ['src/**/*.{js,ts,vue}'],
    rules: {
      'no-restricted-syntax': ['error', UNENCODED_PATH_RULE],
      'vue/no-restricted-syntax': ['error', UNENCODED_PATH_RULE]
    }
  },
  // Special rules for test files
  {
    files: ['test/**/*.{js,ts}', '**/*.spec.{js,ts}', '**/*.test.{js,ts}'],
    rules: {
      'no-console': 'off' // Allow all console methods in test files
    }
  },
  // Special rules for logger files
  {
    files: ['**/logger.ts', '**/logger-wrapper.ts'],
    rules: {
      'no-console': 'off' // Logger files need console access
    }
  },
  {
    ignores: [
      'dist/',
      'package/',
      'node_modules/',
      'coverage/',
      'test-output/',
      '*.min.js',
      'test-cache-fix.js',
      'wiki/',
      '.qodana/',
      'scripts/',
      '**/*.d.ts'
    ]
  }
];