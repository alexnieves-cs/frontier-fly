// The TypeScript half of the API report: every export of the public entry points (src/api/), written as
// one line per declaration and one line per member, so a diff of the report shows exactly what changed
// and scripts/api/lib.mjs can tell an addition from a removal. Uses the TypeScript compiler API directly
// (no API Extractor), with the repository's own tsconfig options.
import { dirname, join, relative, sep } from 'node:path';
import ts from 'typescript';

export interface TsEntryPoint {
  /** Import specifier a caller writes: `frontier-fly` or `frontier-fly/experimental`. */
  specifier: string;
  /** Source file, relative to the repository root. */
  file: string;
  tier: 'stable' | 'experimental';
}

/** The public TypeScript entry points; package.json "exports" maps the specifiers to these files. */
export const TS_ENTRY_POINTS: readonly TsEntryPoint[] = [
  { specifier: 'frontier-fly', file: 'src/api/index.ts', tier: 'stable' },
  { specifier: 'frontier-fly/experimental', file: 'src/api/experimental.ts', tier: 'experimental' },
  { specifier: 'frontier-fly/viewer', file: 'src/api/viewer.ts', tier: 'experimental' },
  { specifier: 'frontier-fly/embed', file: 'src/api/embed.ts', tier: 'experimental' },
];

export interface TsSection {
  entry: TsEntryPoint;
  /** Report lines: an entry at column 0, its members indented by two spaces. */
  lines: string[];
}

export interface TsSurface {
  sections: TsSection[];
  /** Problems that make the contract incomplete, such as a stable export that names an unexported type. */
  errors: string[];
}

const FORMAT =
  ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType |
  ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;

function entryProgram(root: string, entries: readonly TsEntryPoint[]): ts.Program {
  const configPath = join(root, 'tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configPath));
  // Only the entry points and what they import; ambient types the pages need (vite/client) are not part of it.
  const options: ts.CompilerOptions = { ...parsed.options, types: [], noEmit: true };
  return ts.createProgram(
    entries.map((e) => join(root, e.file)),
    options,
  );
}

export function tsSurface(root: string, entries: readonly TsEntryPoint[]): TsSurface {
  const program = entryProgram(root, entries);
  const checker = program.getTypeChecker();
  const errors: string[] = [];
  const sections: TsSection[] = [];
  const isOwn = (decl: ts.Declaration): boolean => {
    const f = decl.getSourceFile().fileName;
    return !f.includes(`${sep}node_modules${sep}`) && !f.includes('/node_modules/') && !program.isSourceFileDefaultLibrary(decl.getSourceFile());
  };
  const where = (decl: ts.Node): string => relative(root, decl.getSourceFile().fileName).split(sep).join('/');

  const exported = new Map<string, Set<ts.Symbol>>();
  for (const entry of entries) {
    const sf = program.getSourceFile(join(root, entry.file));
    if (!sf) throw new Error(`${entry.file} is not in the program`);
    const moduleSymbol = checker.getSymbolAtLocation(sf);
    if (!moduleSymbol) throw new Error(`${entry.file} has no exports`);
    const symbols = checker.getExportsOfModule(moduleSymbol).sort((a, b) => cmp(a.name, b.name));
    const set = new Set<ts.Symbol>();
    for (const s of symbols) set.add(resolve(checker, s));
    exported.set(entry.specifier, set);
    const lines: string[] = [];
    for (const s of symbols) lines.push(...describe(checker, s.name, resolve(checker, s)));
    sections.push({ entry, lines });
  }

  // A stable export may only name types a caller can import from the stable entry point too: otherwise a
  // change to the hidden type would change the stable surface without showing up in the report.
  const stable = entries.filter((e) => e.tier === 'stable');
  const stableSet = new Set<ts.Symbol>();
  for (const e of stable) for (const s of exported.get(e.specifier)!) stableSet.add(s);
  for (const s of stableSet) {
    for (const decl of s.declarations ?? []) {
      if (!isOwn(decl)) continue;
      visitPublic(decl, (node) => {
        let target: ts.Node | undefined;
        if (ts.isTypeReferenceNode(node)) target = node.typeName;
        else if (ts.isExpressionWithTypeArguments(node)) target = node.expression;
        else if (ts.isTypeQueryNode(node)) target = node.exprName;
        if (!target) return;
        const ref = checker.getSymbolAtLocation(target);
        if (!ref) return;
        const r = resolve(checker, ref);
        if (r.flags & ts.SymbolFlags.TypeParameter) return;
        const d = r.declarations?.[0];
        if (!d || !isOwn(d)) return;
        if (!stableSet.has(r))
          errors.push(`${s.name} (${where(decl)}) names ${r.name} (${where(d)}), which ${stable.map((e) => e.file).join(', ')} does not export`);
      });
    }
  }
  return { sections, errors: [...new Set(errors)].sort() };
}

function resolve(checker: ts.TypeChecker, s: ts.Symbol): ts.Symbol {
  return s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Visits the type nodes of a declaration that a caller can see: not function bodies, not private members. */
function visitPublic(decl: ts.Node, visit: (node: ts.Node) => void): void {
  const walk = (node: ts.Node): void => {
    if (ts.isBlock(node)) return;
    if ((ts.isPropertyDeclaration(node) || ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) && isHidden(node)) return;
    if (ts.isVariableDeclaration(node) && node.initializer && !node.type) return;
    if (ts.isParameter(node) && node.initializer) {
      if (node.type) walk(node.type);
      return;
    }
    visit(node);
    ts.forEachChild(node, walk);
  };
  walk(decl);
}

function isHidden(node: ts.Declaration): boolean {
  const flags = ts.getCombinedModifierFlags(node);
  if (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) return true;
  const name = (node as ts.NamedDeclaration).name;
  return !!name && ts.isPrivateIdentifier(name);
}

function deprecated(s: ts.Symbol): boolean {
  return s.getJsDocTags().some((t) => t.name === 'deprecated');
}

/** Absolute import paths in type strings would make the report depend on where the checkout lives. */
function clean(text: string): string {
  return text
    .replace(/import\("[^"]*"\)\./g, '')
    .replace(/\s+/g, ' ')
    .replace(/\[ /g, '[')
    .replace(/ \]/g, ']')
    .trim();
}

function typeText(checker: ts.TypeChecker, type: ts.Type, at?: ts.Node): string {
  return clean(checker.typeToString(type, at, FORMAT));
}

/**
 * A call signature as the source writes it, so the report does not move when a TypeScript upgrade prints
 * an inferred type differently. Parts the source leaves to inference come from the checker.
 */
function sigText(checker: ts.TypeChecker, sig: ts.Signature, at?: ts.Node): string {
  const d = sig.getDeclaration() as ts.SignatureDeclaration | undefined;
  if (!d || !d.parameters) return clean(checker.signatureToString(sig, at, FORMAT));
  const params = d.parameters.map((p) => {
    const optional = p.questionToken || p.initializer ? '?' : '';
    const type = p.type ? printNode(p.type) : typeText(checker, checker.getTypeAtLocation(p), p);
    return `${p.dotDotDotToken ? '...' : ''}${printNode(p.name)}${optional}: ${type}`;
  });
  const ret = d.type ? printNode(d.type) : typeText(checker, sig.getReturnType(), d);
  return `${typeParams(d)}(${params.join(', ')}): ${ret}`;
}

function printNode(node: ts.Node): string {
  const printer = ts.createPrinter({ removeComments: true });
  return clean(printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()));
}

function typeParams(decl: ts.Node): string {
  const tps = (decl as ts.DeclarationWithTypeParameterChildren).typeParameters;
  return tps && tps.length ? `<${tps.map(printNode).join(', ')}>` : '';
}

function heritage(decl: ts.ClassDeclaration | ts.InterfaceDeclaration): string {
  return (decl.heritageClauses ?? []).map((h) => ` ${h.token === ts.SyntaxKind.ExtendsKeyword ? 'extends' : 'implements'} ${h.types.map(printNode).join(', ')}`).join('');
}

function mark(line: string, s: ts.Symbol): string {
  return deprecated(s) ? `${line} // @deprecated` : line;
}

/** Report lines for one exported symbol under the name it is exported as. */
function describe(checker: ts.TypeChecker, name: string, s: ts.Symbol): string[] {
  const decl = s.declarations?.[0];
  if (!decl) return [`unknown ${name}`];
  const out: string[] = [];
  if (s.flags & ts.SymbolFlags.Function) {
    const type = checker.getTypeOfSymbolAtLocation(s, decl);
    for (const sig of type.getCallSignatures()) out.push(mark(`function ${name}${sigText(checker, sig, decl)}`, s));
    return out;
  }
  if (s.flags & ts.SymbolFlags.Class && ts.isClassDeclaration(decl)) {
    out.push(mark(`class ${name}${typeParams(decl)}${heritage(decl)}`, s));
    out.push(...classMembers(checker, s, decl));
    return out;
  }
  if (s.flags & ts.SymbolFlags.Interface) {
    const decls = (s.declarations ?? []).filter(ts.isInterfaceDeclaration);
    out.push(mark(`interface ${name}${typeParams(decls[0]!)}${decls.map(heritage).join('')}`, s));
    out.push(...objectMembers(checker, s.members, decls[0]!));
    return out;
  }
  if (s.flags & ts.SymbolFlags.TypeAlias && ts.isTypeAliasDeclaration(decl)) {
    if (ts.isTypeLiteralNode(decl.type)) {
      out.push(mark(`type ${name}${typeParams(decl)} = {`, s));
      out.push(...objectMembers(checker, checker.getTypeAtLocation(decl.type).symbol?.members, decl));
    } else out.push(mark(`type ${name}${typeParams(decl)} = ${printNode(decl.type)}`, s));
    return out;
  }
  if (s.flags & ts.SymbolFlags.Enum) {
    out.push(mark(`enum ${name}`, s));
    for (const m of [...(s.exports?.values() ?? [])].sort((a, b) => cmp(a.name, b.name))) {
      const md = m.declarations?.[0];
      const v = md && ts.isEnumMember(md) ? checker.getConstantValue(md) : undefined;
      out.push(`  ${m.name} = ${JSON.stringify(v)}`);
    }
    return out;
  }
  if (s.flags & ts.SymbolFlags.Variable) {
    const type = checker.getTypeOfSymbolAtLocation(s, decl);
    const keyword = ts.isVariableDeclaration(decl) && decl.parent.flags & ts.NodeFlags.Const ? 'const' : 'let';
    // An object constant (OBS, GEO_ORIGINS): one line per property, so adding one is not a change.
    const props = type.getProperties();
    const plainObject = props.length > 0 && !checker.isArrayType(type) && !checker.isTupleType(type) && type.getCallSignatures().length === 0 && !!(type.flags & ts.TypeFlags.Object) && !type.aliasSymbol && !!(type.symbol?.flags & ts.SymbolFlags.ObjectLiteral);
    if (plainObject) {
      out.push(mark(`${keyword} ${name}: {`, s));
      for (const p of [...props].sort((a, b) => cmp(a.name, b.name))) out.push(`  ${memberLine(checker, p, decl)}`);
    } else out.push(mark(`${keyword} ${name}: ${typeText(checker, type, decl)}`, s));
    return out;
  }
  return [mark(`unknown ${name}`, s)];
}

function memberLine(checker: ts.TypeChecker, p: ts.Symbol, at: ts.Node): string {
  const pd = p.declarations?.[0];
  const optional = p.flags & ts.SymbolFlags.Optional ? '?' : '';
  const readonly = pd && ts.getCombinedModifierFlags(pd as ts.Declaration) & ts.ModifierFlags.Readonly ? 'readonly ' : '';
  const type = checker.getTypeOfSymbolAtLocation(p, pd ?? at);
  const key = /^[A-Za-z_$][\w$]*$/.test(p.name) ? p.name : `'${p.name}'`;
  if (p.flags & ts.SymbolFlags.Method) {
    const sigs = type.getNonNullableType().getCallSignatures();
    return sigs.map((sig) => `${key}${optional}${sigText(checker, sig, pd ?? at)}`).join(' & ');
  }
  // An optional property's type is written without the `| undefined` the checker adds for `?`.
  const written = pd && (ts.isPropertySignature(pd) || ts.isPropertyDeclaration(pd)) ? pd.type : undefined;
  const t = written ? printNode(written) : typeText(checker, optional ? checker.getNonNullableType(type) : type, pd ?? at);
  return mark(`${readonly}${key}${optional}: ${t}`, p);
}

function objectMembers(checker: ts.TypeChecker, members: ts.SymbolTable | undefined, at: ts.Node): string[] {
  if (!members) return [];
  const out: string[] = [];
  for (const [key, m] of [...members.entries()].sort((a, b) => cmp(String(a[0]), String(b[0])))) {
    const md = m.declarations?.[0];
    if (key === ts.InternalSymbolName.Call || key === ts.InternalSymbolName.New || key === ts.InternalSymbolName.Index) {
      for (const d of m.declarations ?? []) out.push(`  ${printNode(d)}`);
      continue;
    }
    if (md && isHidden(md)) continue;
    out.push(`  ${memberLine(checker, m, at)}`);
  }
  return out;
}

function classMembers(checker: ts.TypeChecker, s: ts.Symbol, decl: ts.ClassDeclaration): string[] {
  const out: string[] = [];
  const ctorType = checker.getTypeOfSymbolAtLocation(s, decl);
  for (const sig of ctorType.getConstructSignatures()) out.push(`  constructor${sigText(checker, sig, decl).replace(/: [^:]*$/, '')}`);
  for (const line of objectMembers(checker, s.members, decl)) if (!line.startsWith('  __constructor')) out.push(line);
  for (const m of [...(s.exports?.values() ?? [])].sort((a, b) => cmp(a.name, b.name))) {
    if (m.flags & ts.SymbolFlags.Prototype) continue;
    const md = m.declarations?.[0];
    if (md && isHidden(md)) continue;
    out.push(`  static ${memberLine(checker, m, decl)}`);
  }
  return out;
}

/** One export of an entry point as the docs site's API reference shows it (scripts/docs-site/apiReference.ts). */
export interface TsReferenceItem {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type' | 'enum' | 'const' | 'let' | 'unknown';
  /** The API report's lines for it: the declaration, then its members indented by two spaces. */
  lines: string[];
  /** Its doc comment, as written (Markdown). */
  doc: string;
  deprecated: string | null;
  /** Where it is declared, relative to the repository root, and the 1-based line. */
  file: string;
  line: number;
  /** Doc comments of its members, by member name. */
  memberDocs: Record<string, string>;
}

/**
 * Every export of each entry point with its doc comment and where it is declared: the API report's lines
 * plus what a reader needs to use them. Shares the report's program and printing, so the two cannot disagree.
 */
export function tsReference(root: string, entries: readonly TsEntryPoint[]): { entry: TsEntryPoint; items: TsReferenceItem[] }[] {
  const program = entryProgram(root, entries);
  const checker = program.getTypeChecker();
  const docOf = (s: ts.Symbol): string => ts.displayPartsToString(s.getDocumentationComment(checker)).trim();
  const out: { entry: TsEntryPoint; items: TsReferenceItem[] }[] = [];
  for (const entry of entries) {
    const sf = program.getSourceFile(join(root, entry.file));
    if (!sf) throw new Error(`${entry.file} is not in the program`);
    const moduleSymbol = checker.getSymbolAtLocation(sf);
    if (!moduleSymbol) throw new Error(`${entry.file} has no exports`);
    const items: TsReferenceItem[] = [];
    for (const exported of checker.getExportsOfModule(moduleSymbol).sort((a, b) => cmp(a.name, b.name))) {
      const s = resolve(checker, exported);
      const decl = s.declarations?.[0];
      const lines = describe(checker, exported.name, s);
      const kind = (lines[0]?.split(' ')[0] ?? 'unknown') as TsReferenceItem['kind'];
      const memberDocs: Record<string, string> = Object.create(null) as Record<string, string>;
      const members: ts.Symbol[] = [...(s.members?.values() ?? []), ...(s.exports?.values() ?? [])];
      if (decl && s.flags & (ts.SymbolFlags.Variable | ts.SymbolFlags.TypeAlias)) members.push(...checker.getTypeAtLocation(decl).getProperties());
      for (const m of members) {
        const d = docOf(m);
        if (d && !(m.name in memberDocs)) memberDocs[m.name] = d;
      }
      const tag = s.getJsDocTags(checker).find((t) => t.name === 'deprecated');
      const position = decl ? decl.getSourceFile().getLineAndCharacterOfPosition(decl.getStart()) : { line: 0 };
      items.push({
        name: exported.name,
        kind: ['function', 'class', 'interface', 'type', 'enum', 'const', 'let'].includes(kind) ? kind : 'unknown',
        lines,
        doc: docOf(s) || (decl ? docOf(exported) : ''),
        deprecated: tag ? ts.displayPartsToString(tag.text).trim() || 'Deprecated.' : null,
        file: decl ? relative(root, decl.getSourceFile().fileName).split(sep).join('/') : entry.file,
        line: position.line + 1,
        memberDocs,
      });
    }
    out.push({ entry, items });
  }
  return out;
}
