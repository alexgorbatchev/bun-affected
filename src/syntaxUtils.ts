import {
  ModifierFlags,
  SyntaxKind,
  isBindingElement,
  isEnumMember,
  isExportDeclaration,
  isExportSpecifier,
  isHeritageClause,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isImportSpecifier,
  isInterfaceDeclaration,
  isJsxAttribute,
  isNoSubstitutionTemplateLiteral,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isQualifiedName,
  isStringLiteral,
  isTypeAliasDeclaration,
  type Node,
} from "typescript/ast";

export function hasFlag(node: Node, flag: ModifierFlags): boolean {
  return "modifierFlags" in node && typeof node.modifierFlags === "number" && (node.modifierFlags & flag) !== 0;
}

export function isJsDoc(node: Node): boolean {
  return node.kind >= SyntaxKind.FirstJSDocNode && node.kind <= SyntaxKind.LastJSDocNode;
}

/** A type written in code: an annotation, a type argument, a `typeof` query, an `implements` clause. */
export function isTypeNode(node: Node): boolean {
  return (
    (node.kind >= SyntaxKind.FirstTypeNode && node.kind <= SyntaxKind.LastTypeNode) ||
    (isHeritageClause(node) && node.token === SyntaxKind.ImplementsKeyword)
  );
}

/** A declaration that exists only for the type checker: nothing of it runs. */
export function isTypeDeclaration(node: Node): boolean {
  if (isInterfaceDeclaration(node) || isTypeAliasDeclaration(node) || hasFlag(node, ModifierFlags.Ambient)) {
    return true;
  }
  if (isImportDeclaration(node)) {
    return node.importClause?.phaseModifier === SyntaxKind.TypeKeyword;
  }
  return (isImportEqualsDeclaration(node) || isExportDeclaration(node)) && node.isTypeOnly;
}

/** Whether an identifier names something in scope, rather than a property, a member or an attribute. */
export function isReference(node: Node): boolean {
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

/** The value of a string written without substitutions, `'…'`, `"…"` or `` `…` ``. */
export function stringValue(node: Node | undefined): string | undefined {
  return node && (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
}
