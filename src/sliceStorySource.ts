import {
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isExportAssignment,
  isExportDeclaration,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  isImportDeclaration,
  isMethodDeclaration,
  isNamedImports,
  isNamespaceImport,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAssignment,
  isSatisfiesExpression,
  isStringLiteral,
  isVariableStatement,
  ModifierFlags,
  SyntaxKind,
  type Expression,
  type ImportDeclaration,
  type Node,
  type SourceFile,
  type Statement,
} from "typescript/ast";
import { hasFlag, isReference, isTypeDeclaration } from "./syntaxUtils";

function literalValue(value: Expression): boolean {
  if (isAsExpression(value) || isSatisfiesExpression(value) || isParenthesizedExpression(value)) {
    return literalValue(value.expression);
  }
  if (isArrayLiteralExpression(value)) {
    return value.elements.every(literalValue);
  }
  if (isObjectLiteralExpression(value)) {
    return value.properties.every((property) => {
      if (isPropertyAssignment(property)) {
        return property.name.kind !== SyntaxKind.ComputedPropertyName && literalValue(property.initializer);
      }
      return isMethodDeclaration(property) && property.name.kind !== SyntaxKind.ComputedPropertyName;
    });
  }
  return (
    isArrowFunction(value) ||
    isFunctionExpression(value) ||
    value.kind === SyntaxKind.StringLiteral ||
    value.kind === SyntaxKind.NumericLiteral ||
    value.kind === SyntaxKind.NoSubstitutionTemplateLiteral ||
    value.kind === SyntaxKind.TrueKeyword ||
    value.kind === SyntaxKind.FalseKeyword ||
    value.kind === SyntaxKind.NullKeyword
  );
}

export function isQuietModule(file: SourceFile): boolean {
  return file.statements.every(
    (statement) =>
      isFunctionDeclaration(statement) ||
      isTypeDeclaration(statement) ||
      (isExportAssignment(statement) && literalValue(statement.expression)) ||
      (isVariableStatement(statement) &&
        statement.declarationList.declarations.every(({ initializer }) => !initializer || literalValue(initializer))),
  );
}

function importBindings(statement: ImportDeclaration): string[] {
  const clause = statement.importClause;
  if (!clause) return [];
  const bindings = clause.namedBindings;
  return [
    ...(clause.name ? [clause.name.text] : []),
    ...(bindings && isNamedImports(bindings) ? bindings.elements.map(({ name }) => name.text) : []),
    ...(bindings && isNamespaceImport(bindings) ? [bindings.name.text] : []),
  ];
}

function references(nodes: Iterable<Node>): Set<string> {
  const found = new Set<string>();
  const visit = (node: Node): void => {
    if (isIdentifier(node) && isReference(node)) found.add(node.text);
    node.forEachChild(visit);
  };
  for (const node of nodes) visit(node);
  return found;
}

export interface IStorySlice {
  source: string;
  omitted: string[];
}

export function sliceStorySource(
  tree: SourceFile,
  source: string,
  exportName: string,
  storyExports: ReadonlySet<string>,
): IStorySlice | undefined {
  const others = new Map<string, Statement>();
  const kept = new Set<Statement>();
  let hasStory = false;
  for (const statement of tree.statements) {
    if (isImportDeclaration(statement)) continue;
    if (isVariableStatement(statement) && hasFlag(statement, ModifierFlags.Export)) {
      const [declaration] = statement.declarationList.declarations;
      if (!declaration || statement.declarationList.declarations.length !== 1 || !isIdentifier(declaration.name)) {
        return undefined;
      }
      const name = declaration.name.text;
      if (name === exportName) {
        hasStory = true;
      } else if (storyExports.has(name)) {
        if (!declaration.initializer || !literalValue(declaration.initializer)) return undefined;
        others.set(name, statement);
        continue;
      }
    }
    if (
      isExportDeclaration(statement) ||
      (isFunctionDeclaration(statement) && hasFlag(statement, ModifierFlags.Export))
    ) {
      return undefined;
    }
    kept.add(statement);
  }
  if (!hasStory || !others.size) return undefined;
  const used = references(kept);
  for (const name of used) {
    const dependency = others.get(name);
    if (dependency && !kept.has(dependency)) {
      kept.add(dependency);
      for (const reference of references([dependency])) used.add(reference);
    }
  }
  const omitted: string[] = [];
  const first = tree.statements[0];
  const preamble = first ? source.slice(0, first.getStart(tree)) : "";
  const selected: string[] = [preamble];
  for (const statement of tree.statements) {
    const text = source.slice(statement === first ? statement.getStart(tree) : statement.pos, statement.end);
    if (isImportDeclaration(statement)) {
      const names = importBindings(statement);
      if (names.length && !names.some((name) => used.has(name))) {
        if (!isStringLiteral(statement.moduleSpecifier)) return undefined;
        omitted.push(statement.moduleSpecifier.text);
        continue;
      }
      selected.push(text);
    } else if (kept.has(statement)) {
      selected.push(text);
    }
  }
  return { source: selected.join("\n"), omitted };
}
