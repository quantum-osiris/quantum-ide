import nextVitals from "eslint-config-next/core-web-vitals"
import nextTs from "eslint-config-next/typescript"

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      ".vercel/**",
      "node_modules/**",
      "out/**",
      "build/**",
      "next-env.d.ts",
      "osiris/**",
      "public/**",
      "app/archive/**",
    ],
  },
  ...nextVitals,
  ...nextTs,
  {
    // Keep core Next.js, hook-ordering (react-hooks/rules-of-hooks), and TypeScript correctness
    // checks as blocking errors; downgrade pre-existing React Compiler / stylistic advisories to
    // warnings so they surface in CI without forcing risky mass refactors of verified components.
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/static-components": "warn",
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/ban-ts-comment": "warn",
      "react/no-unescaped-entities": "warn",
      "react/jsx-no-comment-textnodes": "warn",
    },
  },
]

export default eslintConfig
