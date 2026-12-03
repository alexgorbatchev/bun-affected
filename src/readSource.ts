import {
  ModifierFlags,
  SyntaxKind,
  isArrowFunction,
  isBindingElement,
  isClassDeclaration,
  isClassStaticBlockDeclaration,
  isDecorator,
  isEnumDeclaration,
  isEnumMember,
  isExportAssignment,
  isExportDeclaration,
  isExportSpecifier,
  isExternalModuleReference,
  isFunctionDeclaration,
  isFunctionExpression,
  isGetAccessorDeclaration,
  isIdentifier,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isImportSpecifier,
  isInterfaceDeclaration,
  isJsxAttribute,
  isMethodDeclaration,
  isModuleDeclaration,
  isNamedExports,
  isNamespaceExport,
  isNamespaceImport,
  isNumericLiteral,
  isParenthesizedExpression,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isQualifiedName,
  isSetAccessorDeclaration,
  isStringLiteral,
  isTypeAliasDeclaration,
  isVariableStatement,
  type BindingName,
  type ClassDeclaration,
  type Expression,
  type ModuleExportName,
  type Node,
  type SourceFile,
  type Statement,
  type VariableStatement,
} from "typescript/ast";
import type { IImportStatement, ILineFacts, IReadSource, LineOfOffset } from "./types";

const CLOSING_TOKENS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.CloseBraceToken,
  SyntaxKind.CloseBracketToken,
  SyntaxKind.CloseParenToken,
]);

/** Offsets at which each line starts. Only `\n` ends a line, as it does for `git diff`. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) {
    starts.push(at + 1);
  }
  return starts;
}

function createLineOf(starts: readonly number[]): LineOfOffset {
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((starts[middle] ?? 0) <= offset) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return low + 1;
  };
}

function hasFlag(node: Node, flag: ModifierFlags): boolean {
  return "modifierFlags" in node && typeof node.modifierFlags === "number" && (node.modifierFlags & flag) !== 0;
}

function isJsDoc(node: Node): boolean {
  return node.kind >= SyntaxKind.FirstJSDocNode && node.kind <= SyntaxKind.LastJSDocNode;
}

/** A declaration that exists only for the type checker: nothing of it runs. */
function isTypeDeclaration(node: Node): boolean {
  if (isInterfaceDeclaration(node) || isTypeAliasDeclaration(node) || hasFlag(node, ModifierFlags.Ambient)) {
    return true;
  }
  if (isImportDeclaration(node)) {
    return node.importClause?.phaseModifier === SyntaxKind.TypeKeyword;
  }
  return (isImportEqualsDeclaration(node) || isExportDeclaration(node)) && node.isTypeOnly;
}

/** Whether an identifier names something in scope, rather than a property, a member or an attribute. */
function isReference(node: Node): boolean {
  const parent = node.parent;
  if (isQualifiedName(parent)) {
    return parent.right !== node;
  }
  if (
    isPropertyAccessExpression(parent) ||
    isPropertyAssignment(parent) ||
    isEnumMember(parent) ||
    isJsxAttribute(parent)
  ) {
    return parent.name !== node;
  }
  if (isImportSpecifier(parent) || isExportSpecifier(parent) || isBindingElement(parent)) {
    return parent.propertyName !== node;
  }
  switch (parent.kind) {
    case SyntaxKind.PropertyDeclaration:
    case SyntaxKind.PropertySignature:
    case SyntaxKind.MethodDeclaration:
    case SyntaxKind.MethodSignature:
    case SyntaxKind.GetAccessor:
    case SyntaxKind.SetAccessor:
      return "name" in parent && parent.name !== node;
    default:
      return true;
  }
}

function moduleExportName(name: ModuleExportName): string {
  return name.text;
}

function bindingNames(name: BindingName): string[] {
  if (isIdentifier(name)) {
    return [name.text];
  }
  return name.elements.flatMap((element) =>
    isBindingElement(element) && element.name ? bindingNames(element.name) : [],
  );
}

function unwrap(expression: Expression): Expression {
  return isParenthesizedExpression(expression) ? unwrap(expression.expression) : expression;
}

function isFunctionValue(expression: Expression): boolean {
  const value = unwrap(expression);
  return isArrowFunction(value) || isFunctionExpression(value);
}

/** A value that runs nothing when it is evaluated: a literal, `undefined`, or a function not yet called. */
function isInertValue(expression: Expression): boolean {
  const value = unwrap(expression);
  switch (value.kind) {
    case SyntaxKind.NumericLiteral:
    case SyntaxKind.BigIntLiteral:
    case SyntaxKind.StringLiteral:
    case SyntaxKind.NoSubstitutionTemplateLiteral:
    case SyntaxKind.TrueKeyword:
    case SyntaxKind.FalseKeyword:
    case SyntaxKind.NullKeyword:
      return true;
    default:
      return (
        isFunctionValue(value) ||
        (isIdentifier(value) && value.text === "undefined") ||
        (isPrefixUnaryExpression(value) && value.operator === SyntaxKind.MinusToken && isNumericLiteral(value.operand))
      );
  }
}

function isDecorated(node: Node): boolean {
  const isMember =
    isClassDeclaration(node) ||
    isPropertyDeclaration(node) ||
    isMethodDeclaration(node) ||
    isGetAccessorDeclaration(node) ||
    isSetAccessorDeclaration(node);
  return isMember && (node.modifiers?.some(isDecorator) ?? false);
}

/** A class whose declaration runs nothing: no decorators, no static blocks and no static fields but inert ones. */
function isInertClass(node: ClassDeclaration): boolean {
  if (isDecorated(node)) {
    return false;
  }
  return node.members.every((member) => {
    if (isClassStaticBlockDeclaration(member) || isDecorated(member)) {
      return false;
    }
    if (!isPropertyDeclaration(member) || !hasFlag(member, ModifierFlags.Static) || !member.initializer) {
      return true;
    }
    return isInertValue(member.initializer);
  });
}

function isInertVariables(node: VariableStatement): boolean {
  return node.declarationList.declarations.every(
    (declaration) =>
      isIdentifier(declaration.name) &&
      (declaration.initializer === undefined || isInertValue(declaration.initializer)),
  );
}

/** The name of a function the statement keeps in a variable without exporting it. */
function keptFunction(node: Statement): string | undefined {
  if (!isVariableStatement(node) || hasFlag(node, ModifierFlags.Export | ModifierFlags.Ambient)) {
    return undefined;
  }
  const [declaration] = node.declarationList.declarations;
  if (!declaration || !isIdentifier(declaration.name) || !declaration.initializer) {
    return undefined;
  }
  return isFunctionValue(declaration.initializer) ? declaration.name.text : undefined;
}

/** The names a module statement exports as values. `*` stands for everything a module re-exports. */
function exportedNames(node: Statement): string[] {
  if (hasFlag(node, ModifierFlags.Ambient)) {
    return [];
  }
  if (isExportAssignment(node)) {
    return [node.isExportEquals ? "export =" : "default"];
  }
  if (isExportDeclaration(node)) {
    if (node.isTypeOnly) {
      return [];
    }
    const from = node.moduleSpecifier && isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : "";
    if (!node.exportClause) {
      return [`* from ${from}`];
    }
    if (isNamespaceExport(node.exportClause)) {
      return [moduleExportName(node.exportClause.name)];
    }
    return isNamedExports(node.exportClause)
      ? node.exportClause.elements.filter((one) => !one.isTypeOnly).map((one) => moduleExportName(one.name))
      : [];
  }
  if (!hasFlag(node, ModifierFlags.Export)) {
    return [];
  }
  if (isVariableStatement(node)) {
    return node.declarationList.declarations.flatMap((declaration) => bindingNames(declaration.name));
  }
  const isValue =
    isFunctionDeclaration(node) || isClassDeclaration(node) || isEnumDeclaration(node) || isModuleDeclaration(node);
  if (!isValue) {
    return [];
  }
  if (hasFlag(node, ModifierFlags.Default)) {
    return ["default"];
  }
  return node.name && (isIdentifier(node.name) || isStringLiteral(node.name)) ? [node.name.text] : [];
}

function readImport(node: Statement, lineOf: LineOfOffset, file: SourceFile): IImportStatement | undefined {
  const lines = { first: lineOf(node.getStart(file)), last: lineOf(node.end - 1) };
  if (isImportEqualsDeclaration(node)) {
    const reference = node.moduleReference;
    if (!isExternalModuleReference(reference) || !isStringLiteral(reference.expression)) {
      return undefined;
    }
    return {
      ...lines,
      isTypeOnly: node.isTypeOnly,
      source: reference.expression.text,
      names: new Map([[node.name.text, "*"]]),
    };
  }
  if (!isImportDeclaration(node) || !isStringLiteral(node.moduleSpecifier)) {
    return undefined;
  }
  const clause = node.importClause;
  const names = new Map<string, string>();
  if (clause?.name) {
    names.set(clause.name.text, "default");
  }
  const bindings = clause?.namedBindings;
  if (bindings && isNamespaceImport(bindings)) {
    names.set(bindings.name.text, "*");
  } else if (bindings) {
    for (const element of bindings.elements) {
      if (!element.isTypeOnly) {
        names.set(element.name.text, moduleExportName(element.propertyName ?? element.name));
      }
    }
  }
  // A statement that names only types loads nothing; one that names nothing at all loads the module for its effects.
  const isTypeOnly = clause?.phaseModifier === SyntaxKind.TypeKeyword || (clause !== undefined && names.size === 0);
  return { ...lines, isTypeOnly, source: node.moduleSpecifier.text, names };
}

/**
 * Reads a parsed source for judging: what each line holds, the import statements, the names exported as values and the
 * lines that refer to each name. A line is code when a token of the program starts or continues on it, so comments,
 * blank lines and JSDoc are not, and the lines of a multi-line string are.
 */
export function readSource(file: SourceFile): IReadSource {
  const text = file.text.split("\n");
  const lineOf = createLineOf(lineStarts(file.text));
  const lines: ILineFacts[] = text.map(() => ({
    isCode: false,
    isCloser: false,
    isType: false,
    isFunction: false,
    isQuiet: false,
  }));
  const hasRunnable = text.map(() => false);
  const uses = new Map<string, number[]>();
  const factsAt = (line: number): ILineFacts | undefined => lines[line - 1];

  const visit = (node: Node, isInType: boolean): void => {
    if (isJsDoc(node)) {
      return;
    }
    const isType = isInType || isTypeDeclaration(node);
    const children = node.getChildren(file);
    if (children.length > 0) {
      for (const child of children) {
        visit(child, isType);
      }
      return;
    }
    const start = node.getStart(file);
    const isWhitespaceText = node.kind === SyntaxKind.JsxText && file.text.slice(start, node.end).trim() === "";
    if (node.end <= start || node.kind === SyntaxKind.EndOfFile || isWhitespaceText) {
      return;
    }
    const first = lineOf(start);
    const last = lineOf(node.end - 1);
    const opening = factsAt(first);
    if (opening && !opening.isCode) {
      opening.isCloser = CLOSING_TOKENS.has(node.kind);
    }
    for (let line = first; line <= last; line++) {
      const facts = factsAt(line);
      if (facts) {
        facts.isCode = true;
        hasRunnable[line - 1] ||= !isType;
      }
    }
    if (isIdentifier(node) && isReference(node)) {
      const found = uses.get(node.text) ?? [];
      if (found.at(-1) !== first) {
        found.push(first);
      }
      uses.set(node.text, found);
    }
  };
  visit(file, false);
  lines.forEach((facts, at) => {
    facts.isType = facts.isCode && !hasRunnable[at];
  });

  const imports: IImportStatement[] = [];
  const exports = new Set<string>();
  for (const statement of file.statements) {
    const facts = factsAt(lineOf(statement.getStart(file)));
    if (facts) {
      facts.isFunction = isFunctionDeclaration(statement);
      facts.isQuiet =
        (isClassDeclaration(statement) && isInertClass(statement)) ||
        (isVariableStatement(statement) && isInertVariables(statement));
      const kept = keptFunction(statement);
      if (kept !== undefined) {
        facts.kept = kept;
      }
    }
    const found = readImport(statement, lineOf, file);
    if (found) {
      imports.push(found);
    }
    for (const name of exportedNames(statement)) {
      exports.add(name);
    }
  }
  return { text, lines, imports, exports: [...exports].sort(), uses };
}
