import createOxlintConfig, { FilenameStyle } from "@alexgorbatchev/typescript-ai-policy/oxlint-config";

export default createOxlintConfig({
  filenameStyle: FilenameStyle.PascalCase,
  ignorePatterns: ["coverage/**", "node_modules/**", ".tmp/**", ".cache/**", "bunfig.toml", "README.md"],
});
