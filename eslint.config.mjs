import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["tests/**/*.ts", "scripts/load-realtime.ts", "scripts/index-review.ts", "scripts/hosted-rehearsal.ts"],
    // Tests intentionally inspect untrusted wire responses and assert their runtime shape.
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    files: ["messenger/**/*.tsx"],
    // This is a standalone iframe bundle; it has no Next image optimizer runtime.
    rules: { "@next/next/no-img-element": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Bundles built by `npm run messenger:build`, `agent:build` and `portal:build` (all
    // gitignored). Their sources are linted instead; loader.js and widget.js are hand-written.
    "public/messenger/frame.js",
    "public/messenger/survey-card.js",
    "public/messenger/builder-panel.js",
    "public/agent/**",
    "public/portal/**",
    "work/**",
    "outputs/**",
    "test-results/**",
    "playwright-report/**",
  ]),
  {
    files: ["components/ui/**/*.{ts,tsx}", "hooks/use-mobile.ts"],
    rules: {
      // These files are vendored verbatim from shadcn@4.17.0. Keep the
      // registry source intact while applying the stricter rules to Site code.
      "@typescript-eslint/no-unused-vars": "off",
      "react-hooks/purity": "off",
      "react-hooks/set-state-in-effect": "off",
    },
  },
]);

export default eslintConfig;
