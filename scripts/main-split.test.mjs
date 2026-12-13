import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import ts from 'typescript';

// The pieces cut out of main.ts (docs/main-ts-split.md) are made by factories that main() calls exactly where their
// code stood, so nothing is made, and nothing starts listening, earlier or later than before. That holds only while
// importing one of them runs nothing: no listener added, no storage read, no stylesheet pulled in. So each
// src/main-*.ts may hold at its top level only imports that bring names, types, functions and constant values; and
// none imports another of them (they depend on main.ts's state, handed over by main(), not on each other), except
// for main-context.ts's types.
const source = new URL('../src/', import.meta.url);
const pieces = readdirSync(source).filter(name => /^main-.+\.ts$/.test(name)).sort();

/** Whether an expression is a value fixed when written: a literal, a list or record of them, or a function (which
 * runs nothing until called). */
function constantValue(node) {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) return constantValue(node.expression);
  if (ts.isStringLiteral(node) || ts.isNumericLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isRegularExpressionLiteral(node)
    || ts.isBigIntLiteral(node)) return true;
  if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)) return true;
  if (ts.isPrefixUnaryExpression(node) && [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(node.operator)) return ts.isNumericLiteral(node.operand);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true;
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(constantValue);
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every(property => (ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name) && constantValue(property.initializer))
      || ts.isMethodDeclaration(property));
  }
  return false;
}

/** What at a file's top level would run when it is imported, each as "line: why". */
function runsWhenImported(name, text) {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.ES2022, true);
  const line = node => file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const found = [];
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      const from = statement.moduleSpecifier.text;
      if (!statement.importClause) found.push(`${line(statement)}: imports ${from} for what it does`);
      else if (/^\.\/main-/.test(from) && from !== './main-context') found.push(`${line(statement)}: imports ${from}, another piece of main.ts`);
      else if (from === './main') found.push(`${line(statement)}: imports main.ts, which starts the page`);
    } else if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      // Types only.
    } else if (ts.isFunctionDeclaration(statement)) {
      if (!statement.body) continue; // An overload's signature.
    } else if (ts.isVariableStatement(statement)) {
      if (!(statement.declarationList.flags & ts.NodeFlags.Const)) { found.push(`${line(statement)}: a top-level let or var`); continue; }
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) found.push(`${line(declaration)}: a top-level destructuring`);
        else if (!declaration.initializer || !constantValue(declaration.initializer)) found.push(`${line(declaration)}: ${declaration.name.text} is not a constant value`);
      }
    } else if (ts.isExportDeclaration(statement)) {
      if (statement.moduleSpecifier) found.push(`${line(statement)}: re-exports from another module`);
    } else {
      found.push(`${line(statement)}: ${ts.SyntaxKind[statement.kind]} runs when imported`);
    }
  }
  return found;
}

test('the guard finds what would run at a piece’s top level', () => {
  const findings = runsWhenImported('example.ts', [
    "import './style.css';",
    "import { createMakeCommands } from './main-make';",
    "import type { Edits } from './main-context';",
    "import * as THREE from 'three';",
    'export interface Deps { a: number }',
    'export type Named = string;',
    'const LIMIT = 3, NAMES = [\'a\', -1, { b: true }] as const, said = (n: number) => `${n}`;',
    'const stored = localStorage.getItem(\'x\');',
    'let count = 0;',
    "window.addEventListener('keydown', () => {});",
    'export function createThing() { window.addEventListener(\'keydown\', () => {}); }',
    'class Thing {}',
  ].join('\n'));
  assert.deepEqual(findings, [
    '1: imports ./style.css for what it does',
    '2: imports ./main-make, another piece of main.ts',
    '8: stored is not a constant value',
    '9: a top-level let or var',
    '10: ExpressionStatement runs when imported',
    '12: ClassDeclaration runs when imported',
  ]);
});

test('main.ts’s pieces run nothing when imported', () => {
  assert.ok(pieces.includes('main-context.ts'), 'main-context.ts holds the interfaces the pieces are given');
  for (const name of pieces) {
    assert.deepEqual(runsWhenImported(name, readFileSync(new URL(name, source), 'utf8')), [], `${name} must run nothing when imported`);
  }
});

test('main-context.ts holds types only', () => {
  const file = ts.createSourceFile('main-context.ts', readFileSync(new URL('main-context.ts', source), 'utf8'), ts.ScriptTarget.ES2022, true);
  for (const statement of file.statements) {
    assert.ok(ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly),
      `main-context.ts line ${file.getLineAndCharacterOfPosition(statement.getStart()).line + 1} is not a type`);
  }
});

test('only main.ts makes the pieces, and box-presses stays its first import', () => {
  const main = readFileSync(new URL('main.ts', source), 'utf8');
  const file = ts.createSourceFile('main.ts', main, ts.ScriptTarget.ES2022, true);
  const imports = file.statements.filter(ts.isImportDeclaration).map(statement => statement.moduleSpecifier.text);
  assert.equal(imports[0], './box-presses');
  for (const name of pieces.filter(name => name !== 'main-context.ts')) {
    assert.ok(imports.includes(`./${name.replace(/\.ts$/, '')}`), `main.ts makes ${name}`);
  }
  for (const other of readdirSync(source).filter(name => /\.ts$/.test(name) && name !== 'main.ts' && !/^main-/.test(name))) {
    assert.doesNotMatch(readFileSync(new URL(other, source), 'utf8'), /from ['"]\.\/main(-[a-z]+)?['"]/, `${other} must not import main.ts or its pieces`);
  }
});
