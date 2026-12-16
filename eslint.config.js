// ESLint 只管一条：React hook 的调用规则（rules-of-hooks）。hook 写在提前 return 之后、条件或循环里，
// 渲染时 hook 个数一变就整页出错（React #310，2026-10-08 选预设后整页「这一页出了问题」）。
// 其余风格与界面规范由 prettier、tsc、scripts/lint-ui.mjs 管，这里不另加规则
import tsParser from "@typescript-eslint/parser";
import reactHooks from "eslint-plugin-react-hooks";

export default [
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { "react-hooks": reactHooks },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: { "react-hooks/rules-of-hooks": "error" },
  },
];
