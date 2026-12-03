import createOxfmtConfig from "@alexgorbatchev/typescript-ai-policy/oxfmt-config";

export default createOxfmtConfig(() => ({
  ignorePatterns: ["coverage/**", "node_modules/**", ".tmp/**", ".cache/**", "bunfig.toml", "README.md"],
}));
