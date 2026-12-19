import fs from 'node:fs';
import path from 'node:path';
import type tsType from 'typescript';
import type { ActiveFileContext } from '../shared/types';
import { estimateTokens } from './codebaseIndex';

let cachedTs: typeof tsType | null | undefined;
function loadTypeScript(): typeof tsType | null {
  if (cachedTs !== undefined) return cachedTs;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedTs = require('typescript') as typeof tsType;
  } catch {
    cachedTs = null;
  }
  return cachedTs;
}

interface AstSymbolSummary {
  name: string;
  kind: string;
  line: number;
  signature: string;
}

function fallbackParseTsSummary(content: string): {
  exports: AstSymbolSummary[];
  localImports: { specifier: string; names: string[] }[];
} {
  const exportsList: AstSymbolSummary[] = [];
  const localImports: { specifier: string; names: string[] }[] = [];
  const lines = content.split(/\r?\n/);

  const impRe = /import\s+(?:type\s+)?(?:\{([^}]+)\}|([A-Za-z0-9_$]+))\s+from\s+['"](\.[^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = impRe.exec(content)) !== null) {
    const names = m[1]
      ? m[1]
          .split(',')
          .map((s) => s.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim())
          .filter(Boolean)
      : m[2]
        ? [m[2]]
        : [];
    localImports.push({ specifier: m[3], names });
  }

  const declRe =
    /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(interface|type|function|class)\s+([A-Za-z0-9_$]+)/;
  lines.forEach((ln, idx) => {
    const dm = ln.match(declRe);
    if (dm) {
      exportsList.push({
        name: dm[2],
        kind: dm[1],
        line: idx + 1,
        signature: ln.trim().slice(0, 180),
      });
    }
  });
  return { exports: exportsList, localImports };
}

/**
 * Extracts exact TypeScript / JavaScript AST declarations & local relative imports using
 * the real `typescript` compiler parser when installed (with a zero-dep fallback for slim builds).
 */
export function parseTsAstSummary(filePath: string, content: string): {
  exports: AstSymbolSummary[];
  localImports: { specifier: string; names: string[] }[];
} {
  const ts = loadTypeScript();
  if (!ts) return fallbackParseTsSummary(content);
  const ext = path.extname(filePath).toLowerCase();
  const scriptKind =
    ext === '.tsx'
      ? ts.ScriptKind.TSX
      : ext === '.jsx'
        ? ts.ScriptKind.JSX
        : ext === '.js' || ext === '.mjs' || ext === '.cjs'
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;

  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind);
  const exportsList: AstSymbolSummary[] = [];
  const localImports: { specifier: string; names: string[] }[] = [];

  const getLine = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const hasExport = (node: tsType.Node) =>
    ts.canHaveModifiers(node) &&
    Boolean(ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));

  const visit = (node: tsType.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (spec.startsWith('.')) {
        const names: string[] = [];
        const clause = node.importClause;
        if (clause?.name) names.push(clause.name.text);
        if (clause?.namedBindings) {
          if (ts.isNamedImports(clause.namedBindings)) {
            for (const el of clause.namedBindings.elements) {
              names.push((el.propertyName || el.name).text);
            }
          } else if (ts.isNamespaceImport(clause.namedBindings)) {
            names.push(clause.namedBindings.name.text);
          }
        }
        localImports.push({ specifier: spec, names });
      }
    } else if (ts.isInterfaceDeclaration(node)) {
      const members = node.members
        .slice(0, 10)
        .map((m) => m.getText(sf).replace(/\s+/g, ' ').trim())
        .join('; ');
      exportsList.push({
        name: node.name.text,
        kind: 'interface',
        line: getLine(node.getStart(sf)),
        signature: `interface ${node.name.text} { ${members}${node.members.length > 10 ? '; ...' : ''} }`.slice(0, 220),
      });
    } else if (ts.isTypeAliasDeclaration(node)) {
      exportsList.push({
        name: node.name.text,
        kind: 'type',
        line: getLine(node.getStart(sf)),
        signature: node.getText(sf).replace(/\s+/g, ' ').trim().slice(0, 180),
      });
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      const params = node.parameters.map((p) => p.getText(sf).replace(/\s+/g, ' ')).join(', ');
      const ret = node.type ? `: ${node.type.getText(sf).replace(/\s+/g, ' ')}` : '';
      exportsList.push({
        name: node.name.text,
        kind: hasExport(node) ? 'export fn' : 'fn',
        line: getLine(node.getStart(sf)),
        signature: `function ${node.name.text}(${params})${ret}`.slice(0, 180),
      });
    } else if (ts.isClassDeclaration(node) && node.name) {
      const methods = node.members
        .filter((m): m is tsType.MethodDeclaration => ts.isMethodDeclaration(m) && Boolean(m.name))
        .slice(0, 8)
        .map((m) => {
          const mName = m.name.getText(sf);
          const mParams = m.parameters.map((p) => p.name.getText(sf)).join(', ');
          return `${mName}(${mParams})`;
        })
        .join(', ');
      exportsList.push({
        name: node.name.text,
        kind: 'class',
        line: getLine(node.getStart(sf)),
        signature: `class ${node.name.text} { ${methods} }`.slice(0, 200),
      });
    } else if (ts.isVariableStatement(node) && hasExport(node)) {
      // `export const useThing = (a: A): B => ...` — very common for React/TS modules
      for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        let sig = `const ${decl.name.text}`;
        if (decl.type) {
          sig += `: ${decl.type.getText(sf).replace(/\s+/g, ' ')}`;
        } else if (
          decl.initializer &&
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
        ) {
          const fnInit = decl.initializer;
          const params = fnInit.parameters.map((p) => p.getText(sf).replace(/\s+/g, ' ')).join(', ');
          const ret = fnInit.type ? `: ${fnInit.type.getText(sf).replace(/\s+/g, ' ')}` : '';
          sig += ` = (${params})${ret} => …`;
        }
        exportsList.push({
          name: decl.name.text,
          kind: 'const',
          line: getLine(decl.getStart(sf)),
          signature: sig.slice(0, 180),
        });
      }
    } else if (ts.isModuleDeclaration(node) && node.body) {
      // Descend into `namespace X {}` / `declare module 'x' {}` blocks only
      ts.forEachChild(node, visit);
    } else if (ts.isModuleBlock(node)) {
      ts.forEachChild(node, visit);
    }
    // NOTE: deliberately do NOT descend into function/class bodies. Walking every nested node
    // re-parsed whole 200KB files per turn on the main thread and surfaced nested local helpers
    // as if they were module exports.
  };

  for (const stmt of sf.statements) visit(stmt);
  return { exports: exportsList, localImports };
}

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.js`,
    `${base}.jsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
    path.join(base, 'index.js'),
  ];
  // ESM / NodeNext style: `import { x } from './foo.js'` refers to `foo.ts` on disk
  const jsExt = /\.(m|c)?jsx?$/i.exec(base);
  if (jsExt) {
    const stem = base.slice(0, -jsExt[0].length);
    const mod = (jsExt[1] || '').toLowerCase();
    candidates.push(`${stem}.${mod}ts`, `${stem}.tsx`, `${stem}.ts`);
  }
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      // candidate does not exist
    }
  }
  return null;
}

/**
 * Deterministic AST Type & Call-Graph Prefetcher:
 * Before an 8B model even starts step 0, resolves local imports from the active file and
 * injects the exact imported TypeScript interfaces/types/function signatures so the model
 * NEVER hallucinates field names or wastes 3 turns calling read_file on shared types!
 */
export function buildAstPrefetchBlock(params: {
  workspacePath: string;
  activeFile?: ActiveFileContext;
  userPrompt: string;
  tokenBudget?: number;
  coEditedFiles?: string[];
}): { text: string; tokens: number; prefetchedFiles: string[] } {
  const { workspacePath, activeFile, userPrompt, tokenBudget = 480, coEditedFiles = [] } = params;
  if (!activeFile) return { text: '', tokens: 0, prefetchedFiles: [] };

  const ext = path.extname(activeFile.path).toLowerCase();
  if (!['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs'].includes(ext)) {
    return { text: '', tokens: 0, prefetchedFiles: [] };
  }

  try {
    const parsed = parseTsAstSummary(activeFile.path, activeFile.content);
    if (parsed.localImports.length === 0 && coEditedFiles.length === 0) {
      return { text: '', tokens: 0, prefetchedFiles: [] };
    }

    const focusText = `${userPrompt} ${activeFile.selection?.text || ''}`.toLowerCase();
    const lines = ['[AST TYPE & IMPORT CONTRACT PREFETCH — Exact Signatures Used By Active File]'];
    let usedTokens = estimateTokens(lines[0]);
    let count = 0;
    const prefetchedFiles: string[] = [];
    const seenResolved = new Set<string>();

    // Prioritize imported modules whose symbols appear in the prompt or active selection
    const rankedImports = [...parsed.localImports].sort((a, b) => {
      const aHit = a.names.filter((n) => focusText.includes(n.toLowerCase())).length;
      const bHit = b.names.filter((n) => focusText.includes(n.toLowerCase())).length;
      return bHit - aHit;
    });

    for (const imp of rankedImports.slice(0, 6)) {
      const resolved = resolveLocalModule(activeFile.path, imp.specifier);
      if (!resolved || seenResolved.has(resolved)) continue;
      seenResolved.add(resolved);
      let raw = '';
      try {
        if (fs.statSync(resolved).size > 260_000) continue;
        raw = fs.readFileSync(resolved, 'utf8');
      } catch {
        continue;
      }
      const targetAst = parseTsAstSummary(resolved, raw);
      const wantedSet = new Set(imp.names.map((n) => n.toLowerCase()));
      const matching = targetAst.exports.filter(
        (sym) => wantedSet.size === 0 || wantedSet.has(sym.name.toLowerCase())
      );
      if (matching.length === 0) continue;

      const rel = path.relative(workspacePath, resolved).replace(/\\/g, '/');
      const block = [
        `• ${rel}:`,
        ...matching.slice(0, 6).map((s) => `  L${s.line}: ${s.signature}`),
      ].join('\n');
      const tok = estimateTokens(block);
      if (usedTokens + tok > tokenBudget && count > 0) break;
      lines.push(block);
      usedTokens += tok;
      count++;
      prefetchedFiles.push(rel);
    }

    // Also prefetch top RSI-learned co-edited sibling files (even if not directly imported!)
    for (const coRel of coEditedFiles.slice(0, 3)) {
      const resolved = path.isAbsolute(coRel) ? coRel : path.resolve(workspacePath, coRel);
      if (seenResolved.has(resolved) || !fs.existsSync(resolved)) continue;
      const cExt = path.extname(resolved).toLowerCase();
      if (!['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs'].includes(cExt)) continue;
      seenResolved.add(resolved);
      try {
        if (fs.statSync(resolved).size > 220_000) continue;
        const raw = fs.readFileSync(resolved, 'utf8');
        const targetAst = parseTsAstSummary(resolved, raw);
        if (targetAst.exports.length === 0) continue;
        const rel = path.relative(workspacePath, resolved).replace(/\\/g, '/');
        const block = [
          `• ${rel} (co-edited sibling):`,
          ...targetAst.exports.slice(0, 4).map((s) => `  L${s.line}: ${s.signature}`),
        ].join('\n');
        const tok = estimateTokens(block);
        if (usedTokens + tok > tokenBudget && count > 0) break;
        lines.push(block);
        usedTokens += tok;
        count++;
        prefetchedFiles.push(rel);
      } catch {
        continue;
      }
    }

    if (count === 0) return { text: '', tokens: 0, prefetchedFiles: [] };
    const text = lines.join('\n');
    return { text, tokens: estimateTokens(text), prefetchedFiles };
  } catch {
    return { text: '', tokens: 0, prefetchedFiles: [] };
  }
}
