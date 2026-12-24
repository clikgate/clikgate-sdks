// The Go SDK's generated layer (package api, server/go/api/*_gen.go), written straight from the filtered
// document (filter.mjs) without OpenAPI Generator. Why: Go needs choices per schema that templates can't make
// cleanly (no float types anywhere, pointers only for optional values, `omitempty`, explicit nulls, the `anyOf:
// [X, null]` shape the backend uses everywhere), and the output must be gofmt-clean. See README.md, "Go".
//
// Pure function: goSources(spec, specSha) returns { fileName: text }. generate.mjs writes or compares them.

import { resourceName, scrubDescription } from './filter.mjs';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

// Go initialisms (https://go.dev/wiki/CodeReviewComments#initialisms): `short_url` becomes ShortURL.
const INITIALISMS = new Map(
  Object.entries({ id: 'ID', ids: 'IDs', url: 'URL', urls: 'URLs', uri: 'URI', api: 'API', apis: 'APIs', http: 'HTTP', https: 'HTTPS', ip: 'IP', json: 'JSON', sdk: 'SDK', sdks: 'SDKs', utm: 'UTM', qr: 'QR', csv: 'CSV', html: 'HTML', dns: 'DNS', tls: 'TLS', uuid: 'UUID', sms: 'SMS' }),
);

/** Words of an identifier: splits on anything not a letter or digit, and at lower-to-upper case changes. */
function words(s) {
  return String(s)
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}

/** An exported Go name: `short_url` → ShortURL, `listLinks` → ListLinks, `7d` → N7d. */
export function goName(s) {
  let out = words(s)
    .map((w) => INITIALISMS.get(w.toLowerCase()) ?? w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
  if (/^\d/.test(out)) out = `N${out}`;
  return out;
}

const GO_KEYWORDS = new Set(['break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range', 'return', 'select', 'struct', 'switch', 'type', 'var']);
// Names the generated methods use for their own variables.
const LOCALS = new Set(['ctx', 'opts', 'params', 'body', 'call', 'res', 'err', 'out', 'a', 'q']);

/** An unexported Go name for a path parameter: `link_id` → linkID. */
function goLocal(s) {
  const exported = goName(s);
  const first = words(s)[0] ?? 'v';
  const lowerFirst = INITIALISMS.has(first.toLowerCase()) ? first.toLowerCase() : first.charAt(0).toLowerCase() + first.slice(1);
  let out = lowerFirst + exported.slice(goName(first).length);
  if (GO_KEYWORDS.has(out) || LOCALS.has(out)) out = `${out}Arg`;
  return out;
}

// Doc comments ----------------------------------------------------------------------------------------------

/** Clean text for a comment: internal labels removed, one paragraph per entry, each ending with punctuation. */
function paragraphs(text) {
  if (typeof text !== 'string') return [];
  const clean = scrubDescription(text.replace(/\r/g, ''));
  return clean
    .split(/\n\s*\n/)
    .map((p) => p.replace(/^\s*```\w*\s*$/gm, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((p) => (/[.!?:)]$/.test(p) ? p : `${p}.`));
}

// A word that would make gofmt read the line as a list item or a heading if it started a line.
const LINE_START_HAZARD = /^([-*+•#]|\d+[.)]|\[.*\]:)/;

/** Wrap one paragraph into comment lines (`prefix` is "// " or "\t// "). */
function wrap(paragraph, prefix, width = 116) {
  const lines = [];
  let line = '';
  for (const word of paragraph.split(' ')) {
    if (line && prefix.length + line.length + 1 + word.length > width && !LINE_START_HAZARD.test(word)) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.map((l) => `${prefix}${l}`.replace(/\s+$/, ''));
}

/** A doc comment from paragraphs (plain text) and optional code lines (an example). */
function comment(indent, paras, code = []) {
  const prefix = `${indent}// `;
  const out = [];
  paras.forEach((p, i) => {
    if (i > 0) out.push(`${indent}//`);
    out.push(...wrap(p, prefix));
  });
  if (code.length) {
    out.push(`${indent}//`);
    for (const c of code) out.push(`${indent}//\t${c}`);
  }
  return out;
}

const quote = (s) => JSON.stringify(s);

// Schemas -> Go types ---------------------------------------------------------------------------------------

/** A `{nullable: true}` placeholder: the null member of `anyOf: [X, null]` after filter.mjs's down-conversion. */
const isNullMember = (m) =>
  m && typeof m === 'object' && m.nullable === true && !m.type && !m.$ref && !m.anyOf && !m.oneOf && !m.allOf && !m.properties && !m.items && !m.enum;

const META = ['description', 'title', 'default', 'nullable', 'readOnly', 'writeOnly', 'deprecated'];

/** Remove null members of anyOf/oneOf and single-member allOf; returns { schema, nullable }. */
function normalize(schema) {
  let s = schema ?? {};
  let nullable = s.nullable === true;
  for (let guard = 0; guard < 10; guard++) {
    const key = Array.isArray(s.anyOf) ? 'anyOf' : Array.isArray(s.oneOf) ? 'oneOf' : null;
    if (key) {
      const members = s[key].filter((m) => !isNullMember(m));
      if (members.length !== s[key].length) nullable = true;
      if (members.length === 0) {
        const { [key]: _drop, ...rest } = s;
        s = rest;
        continue;
      }
      if (members.length === 1) {
        const { [key]: _drop, ...rest } = s;
        const meta = Object.fromEntries(Object.entries(rest).filter(([k]) => META.includes(k)));
        s = { ...members[0], ...meta, description: rest.description ?? members[0].description };
        if (s.nullable) nullable = true;
        continue;
      }
      s = { ...s, [key]: members };
      break;
    }
    if (Array.isArray(s.allOf) && s.allOf.length === 1) {
      const { allOf, ...rest } = s;
      const meta = Object.fromEntries(Object.entries(rest).filter(([k]) => META.includes(k)));
      s = { ...allOf[0], ...meta, description: rest.description ?? allOf[0].description };
      if (s.nullable) nullable = true;
      continue;
    }
    break;
  }
  return { schema: s, nullable };
}

const refName = (ref) => ref.slice('#/components/schemas/'.length);
const isEmptySchema = (s) => !s.type && !s.$ref && !s.anyOf && !s.oneOf && !s.allOf && !s.properties && !s.items && !s.enum && !s.additionalProperties;
const PRIMITIVES = ['string', 'integer', 'number', 'boolean'];

// Names the hand-written files of package api declare.
const HAND_WRITTEN = ['Client', 'NewClient', 'Call', 'Result', 'Requester', 'RequestOption', 'WithIdempotencyKey', 'WithRequestTimeout', 'WithRequestMaxRetries', 'Apply', 'Ptr', 'String', 'Int64', 'Bool'];

class Model {
  constructor(spec) {
    this.schemas = spec.components?.schemas ?? {};
    /** name -> declaration, in the order first seen (written sorted by name). */
    this.decls = new Map();
    this.taken = new Set(HAND_WRITTEN);
    this.components = new Map(); // component name -> Go type name
  }

  /** Reserve a package-level name; a second use is a generator bug or a naming clash in the document. */
  claim(name, what) {
    if (this.taken.has(name)) throw new Error(`go: two declarations named ${name} (${what})`);
    this.taken.add(name);
    return name;
  }

  /** Like claim, but adds 2, 3, … for inline types whose natural name is taken. */
  claimFree(name, what) {
    let n = name;
    for (let i = 2; this.taken.has(n); i++) n = `${name}${i}`;
    return this.claim(n, what);
  }

  /** The Go type of a component schema, declaring it on first use. */
  component(name) {
    if (this.components.has(name)) return this.decls.get(this.components.get(name)).typeRef;
    const goType = this.claim(goName(name), `component ${name}`);
    this.components.set(name, goType);
    const decl = { name: goType, source: name, typeRef: null };
    this.decls.set(goType, decl);
    const { schema } = normalize(this.schemas[name] ?? {});
    const doc = [...paragraphs(schema.description)];
    if (schema.type === 'string' && Array.isArray(schema.enum)) {
      Object.assign(decl, { kind: 'enum', doc, values: schema.enum.filter((v) => typeof v === 'string') });
      decl.typeRef = { go: goType, base: 'scalar' };
    } else if (schema.properties) {
      decl.typeRef = { go: goType, base: 'struct', struct: goType };
      Object.assign(decl, { kind: 'struct', doc });
      decl.fields = this.fields(goType, schema);
    } else {
      // An alias-like component (a list, a map, a primitive): a defined type over the Go type.
      decl.typeRef = { go: goType, base: 'pending' };
      const t = this.type(schema, goType);
      Object.assign(decl, { kind: 'defined', doc, underlying: t.go, refs: t.refs ?? [] });
      decl.typeRef = { go: goType, base: t.base, refs: [goType] };
    }
    if (!decl.typeRef.refs) decl.typeRef.refs = [goType];
    return decl.typeRef;
  }

  /** The fields of an object schema. */
  fields(structName, schema) {
    const required = new Set(schema.required ?? []);
    const seen = new Set(['SendNull']);
    const out = [];
    for (const [prop, propSchema] of Object.entries(schema.properties ?? {})) {
      if (/[",`\\]/.test(prop) || prop === '' || prop === '-') throw new Error(`go: property ${quote(prop)} of ${structName} can't be a JSON tag`);
      let fieldName = goName(prop) || 'Field';
      if (seen.has(fieldName)) throw new Error(`go: two fields named ${fieldName} in ${structName}`);
      seen.add(fieldName);
      const { schema: s, nullable } = normalize(propSchema);
      const t = this.type(s, structName + fieldName, nullable);
      const isRequired = required.has(prop);
      const pointer = t.base === 'struct' || (t.base === 'scalar' && (!isRequired || nullable || t.nullable));
      const omit = pointer || !isRequired || nullable || t.nullable;
      let doc = paragraphs(s.description ?? propSchema.description);
      if (doc.length === 0) doc.push(`${fieldName} is the ${quote(prop)} field.`);
      if (t.enumValues) doc = note(doc, `One of: ${t.enumValues.map((v) => `${quote(v)}`).join(', ')}.`);
      doc = note(doc, formatNote(t.format));
      out.push({ name: fieldName, prop, go: `${pointer ? '*' : ''}${t.go}`, tag: `json:"${prop}${omit ? ',omitempty' : ''}"`, doc, refs: t.refs ?? [], clearable: !isRequired && (nullable || t.nullable) });
    }
    return out;
  }

  /**
   * The Go type of a schema: { go, base, refs, enumValues } where base is `scalar` (pointer when optional),
   * `struct` (always a pointer in fields), or `nilable` (slices, maps, any, json.RawMessage: nil means unset).
   */
  type(schema, hint, outerNullable = false) {
    const { schema: s, nullable } = normalize(schema);
    const n = nullable || outerNullable;
    if (s.$ref) return { ...this.component(refName(s.$ref)), nullable: n };
    const union = s.anyOf ?? s.oneOf;
    if (union) {
      const types = union.map((m) => normalize(m).schema).map((m) => (m.$ref ? 'ref' : m.type ?? 'any'));
      if (types.every((t) => t === 'integer' || t === 'number')) return { go: 'json.Number', base: 'scalar', nullable: n };
      if (types.every((t) => PRIMITIVES.includes(t))) return { go: 'any', base: 'nilable', nullable: n };
      return { go: 'json.RawMessage', base: 'nilable', nullable: n };
    }
    if (Array.isArray(s.allOf)) return { go: 'json.RawMessage', base: 'nilable', nullable: n };
    switch (s.type) {
      case 'string':
        return { go: 'string', base: 'scalar', nullable: n, format: s.format, enumValues: Array.isArray(s.enum) ? s.enum : undefined };
      case 'integer':
        return { go: 'int64', base: 'scalar', nullable: n };
      case 'number':
        return { go: 'json.Number', base: 'scalar', nullable: n };
      case 'boolean':
        return { go: 'bool', base: 'scalar', nullable: n };
      case 'array': {
        const item = this.type(s.items ?? {}, `${hint}Item`);
        return { go: `[]${item.go}`, base: 'nilable', nullable: n, refs: item.refs };
      }
      default:
        break;
    }
    if (s.properties && Object.keys(s.properties).length) {
      const name = this.claimFree(hint, `inline object ${hint}`);
      const decl = { name, kind: 'struct', doc: paragraphs(s.description), typeRef: { go: name, base: 'struct', refs: [name] } };
      if (decl.doc.length === 0) decl.doc.push(`${name} is an object inside another model.`);
      this.decls.set(name, decl);
      decl.fields = this.fields(name, s);
      return { ...decl.typeRef, nullable: n };
    }
    if (s.type === 'object' || s.additionalProperties !== undefined) {
      const ap = s.additionalProperties;
      if (ap && typeof ap === 'object' && !isEmptySchema(normalize(ap).schema)) {
        const v = this.type(ap, `${hint}Value`);
        const valueGo = v.base === 'struct' ? v.go : v.go;
        return { go: `map[string]${valueGo}`, base: 'nilable', nullable: n, refs: v.refs };
      }
      return { go: 'map[string]any', base: 'nilable', nullable: n };
    }
    return { go: 'any', base: 'nilable', nullable: n };
  }
}

// Writing ------------------------------------------------------------------------------------------------------

function header(specSha) {
  return [
    '// Code generated by server/codegen/generate.mjs from openapi.json. DO NOT EDIT.',
    `// Source sha256 ${specSha}.`,
    '',
    'package api',
    '',
  ];
}

function imports(text) {
  const pkgs = [];
  if (/\bcontext\.Context\b/.test(text)) pkgs.push('context');
  if (/\bjson\.(Number|RawMessage)\b/.test(text)) pkgs.push('encoding/json');
  if (/\btime\.Time\b/.test(text)) pkgs.push('time');
  if (pkgs.length === 0) return [];
  return ['import (', ...pkgs.map((p) => `\t${quote(p)}`), ')', ''];
}

function file(specSha, body) {
  const text = body.join('\n');
  return `${[...header(specSha), ...imports(text)].join('\n')}\n${text.replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '')}\n`;
}

/** Start a type's doc with its name (Go convention), unless the text already does. */
function named(name, doc) {
  if (doc[0].startsWith(`${name} `)) return doc;
  return [`${name}: ${doc[0]}`, ...doc.slice(1)];
}

function writeDecl(decl) {
  const lines = [];
  if (decl.kind === 'enum') {
    const doc = decl.doc.length ? decl.doc : [`${decl.name} is one of the values below.`];
    lines.push(...comment('', note(named(decl.name, doc), 'A value this SDK release doesn\'t know is kept as is.')));
    lines.push(`type ${decl.name} string`, '');
    if (decl.values.length) {
      lines.push(`// The ${decl.name} values.`, 'const (');
      decl.values.forEach((v, i) => {
        if (i > 0) lines.push('');
        lines.push(`\t// ${decl.constNames[i]} is ${quote(v)}.`, `\t${decl.constNames[i]} ${decl.name} = ${quote(v)}`);
      });
      lines.push(')', '');
    }
    return lines;
  }
  if (decl.kind === 'defined') {
    const doc = decl.doc.length ? named(decl.name, decl.doc) : [`${decl.name} is the ${quote(decl.source)} schema.`];
    lines.push(...comment('', doc), `type ${decl.name} ${decl.underlying}`, '');
    return lines;
  }
  // struct
  const doc = decl.doc.length ? named(decl.name, decl.doc) : [`${decl.name} is the ${quote(decl.source ?? decl.name)} object.`];
  lines.push(...comment('', doc));
  lines.push(`type ${decl.name} struct {`);
  decl.fields.forEach((f, i) => {
    if (i > 0) lines.push('');
    lines.push(...comment('\t', f.doc), `\t${f.name} ${f.go} \`${f.tag}\``);
  });
  if (decl.sendNull) {
    if (decl.fields.length) lines.push('');
    lines.push(
      ...comment('\t', [
        'SendNull lists the JSON names of fields to send as an explicit null, for example to clear a value in an update. A field left nil is otherwise not sent at all.',
      ], [`SendNull: []string{${quote(decl.sendNull)}},`]),
      '\tSendNull []string `json:"-"`',
    );
  }
  lines.push('}', '');
  if (decl.sendNull) {
    lines.push(
      `// MarshalJSON writes the fields that are set, plus an explicit null for every name in SendNull.`,
      '//',
      `//\tdata, err := json.Marshal(${decl.name}{SendNull: []string{${quote(decl.sendNull)}}})`,
      `func (v ${decl.name}) MarshalJSON() ([]byte, error) {`,
      `\ttype plain ${decl.name} // the same fields without this method, so encoding doesn't loop`,
      '\treturn marshalWithNulls(plain(v), v.SendNull)',
      '}',
      '',
    );
  }
  return lines;
}

/** Struct names reachable from a set of type references (following fields and defined types). */
function reachable(model, roots) {
  const out = new Set();
  const queue = [...roots];
  while (queue.length) {
    const n = queue.pop();
    if (out.has(n)) continue;
    const d = model.decls.get(n);
    if (!d) continue;
    out.add(n);
    if (d.kind === 'struct') d.fields.forEach((f) => queue.push(...f.refs));
    if (d.kind === 'defined') queue.push(...d.refs);
  }
  return out;
}

// Operations ----------------------------------------------------------------------------------------------

const STATUS_NAMES = { 200: 'OK', 201: 'Created', 202: 'Accepted', 203: 'NonAuthoritativeInfo', 204: 'NoContent', 206: 'PartialContent', 207: 'MultiStatus' };

/** Add a note to the last paragraph of a doc (so short notes don't become paragraphs of their own). */
function note(docs, text) {
  if (!text) return docs;
  if (docs.length === 0) return [text];
  return [...docs.slice(0, -1), `${docs[docs.length - 1]} ${text}`];
}

/** A note on the format of a text value, e.g. an RFC 3339 time. */
function formatNote(format) {
  if (format === 'date-time') return 'An RFC 3339 date and time, e.g. "2026-10-23T09:12:00Z".';
  if (format === 'date') return 'A date, e.g. "2026-01-31".';
  return '';
}

/** How a query parameter is typed and written. */
function queryField(model, param, paramsName) {
  const { schema: s, nullable } = normalize(param.schema ?? {});
  const required = param.required === true;
  const name = goName(param.name);
  const docs = paragraphs(param.description ?? s.description);
  if (docs.length === 0) docs.push(`${name} is the ${quote(param.name)} query parameter.`);
  const key = quote(param.name);
  const opt = !required || nullable;
  if (s.$ref) {
    const t = model.component(refName(s.$ref));
    if (t.base !== 'scalar') return { name, go: 'string', docs, write: `q.addString(${key}, p.${name}, ${!opt})` };
    return { name, go: t.go, docs: note(docs, opt ? 'Empty means not set.' : ''), write: `q.addString(${key}, string(p.${name}), ${!opt})`, refs: t.refs };
  }
  switch (s.type) {
    case 'integer':
      if (opt) return { name, go: '*int64', docs: note(docs, 'Nil means not set.'), write: `q.addInt(${key}, p.${name})` };
      return { name, go: 'int64', docs, write: `q.addInt(${key}, &p.${name})` };
    case 'boolean':
      if (opt) return { name, go: '*bool', docs: note(docs, 'Nil means not set; sent as true or false.'), write: `q.addBool(${key}, p.${name})` };
      return { name, go: 'bool', docs, write: `q.addBool(${key}, &p.${name})` };
    case 'number':
      return { name, go: 'json.Number', docs: note(docs, opt ? 'Empty means not set.' : ''), write: `q.addString(${key}, string(p.${name}), ${!opt})` };
    case 'array':
      return { name, go: '[]string', docs: note(docs, 'Each value is sent as its own parameter.'), write: `q.addStrings(${key}, p.${name})` };
    case 'object':
      return { name, go: 'map[string]string', docs: docs.join(' ').includes(`${param.name}[`) ? docs : note(docs, `Each entry is sent as ${param.name}[key]=value.`), write: `q.addMap(${key}, p.${name})` };
    case 'string':
      if (s.format === 'date-time') return { name, go: 'time.Time', docs: note(docs, `Sent as RFC 3339 in UTC${opt ? '; the zero time means not set' : ''}.`), write: `q.addTime(${key}, p.${name}, ${!opt})` };
      let d = s.enum ? note(docs, `One of: ${s.enum.map(quote).join(', ')}.`) : docs;
      d = note(d, formatNote(s.format));
      return { name, go: 'string', docs: note(d, opt ? 'Empty means not set.' : ''), write: `q.addString(${key}, p.${name}, ${!opt})` };
    default: {
      const union = s.anyOf ?? s.oneOf;
      if (union) return { name, go: 'string', docs: note(docs, opt ? 'Empty means not set.' : ''), write: `q.addString(${key}, p.${name}, ${!opt})` };
      throw new Error(`go: query parameter ${param.name} of ${paramsName} has an unsupported schema`);
    }
  }
}

/** The return of an operation: { go, decode } or a status switch, or null for *Result. */
function returnType(model, op, opName) {
  const entries = Object.entries(op.responses ?? {})
    .filter(([code, r]) => /^2\d\d$/.test(code) && r.content?.['application/json']?.schema)
    .map(([code, r]) => [code, r]);
  if (op['x-cg-binary'] || entries.length === 0) return null;
  const typed = entries
    .map(([code, r]) => {
      const { schema: s } = normalize(r.content['application/json'].schema);
      if (isEmptySchema(s)) return null;
      const t = model.type(s, `${opName}Response`);
      return { code, go: t.base === 'struct' ? `*${t.go}` : t.go, description: r.description };
    })
    .filter(Boolean);
  if (typed.length === 0) return null;
  if (new Set(typed.map((t) => t.go)).size === 1) return { go: typed[0].go };
  // Different bodies by status (e.g. 200 the link, 202 a change request awaiting approval): a small wrapper.
  const name = model.claimFree(`${opName}Response`, `responses of ${opName}`);
  const fields = typed.map((t) => ({ ...t, field: STATUS_NAMES[t.code] ?? `Status${t.code}` }));
  return { go: `*${name}`, wrapper: { name, opName, fields } };
}

function writeWrapper(w) {
  const lines = [...comment('', [`${w.name} is the answer to ${w.opName}: the field for the HTTP status the API answered with is set.`])];
  lines.push(`type ${w.name} struct {`, '\t// Status is the HTTP status code.', '\tStatus int', '');
  w.fields.forEach((f, i) => {
    if (i > 0) lines.push('');
    lines.push(...comment('\t', [`${f.field} is the ${f.code} answer${f.description ? `: ${f.description.replace(/[.\s]+$/, '')}` : ''}.`]), `\t${f.field} ${f.go}`);
  });
  lines.push('}', '');
  return lines;
}

/** Placeholders for the doc example, from filter.mjs's x-cg-example (`'lnk_…'`, `'<app_id>'`). */
function examplePlaceholders(op) {
  return [...String(op['x-cg-example'] ?? '').matchAll(/'([^']*)'/g)].map((m) => quote(m[1]));
}

function writeOperation(model, resourceType, resourceField, method, path, op, used) {
  const name = goName(op.operationId);
  const pathParams = op.parameters.filter((p) => p.in === 'path');
  const queryParams = op.parameters.filter((p) => p.in === 'query');
  const lines = [];
  const prelude = [];

  // Arguments
  const args = ['ctx context.Context'];
  const exampleArgs = ['ctx'];
  const placeholders = examplePlaceholders(op);
  const locals = pathParams.map((p, i) => {
    const local = goLocal(p.name);
    args.push(`${local} string`);
    exampleArgs.push(placeholders[i] ?? quote(`<${p.name}>`));
    return { param: p, local };
  });
  let paramsName = null;
  if (queryParams.length) {
    paramsName = model.taken.has(`${name}Params`) ? model.claim(`${resourceType.replace(/API$/, '')}${name}Params`, `params of ${name}`) : model.claim(`${name}Params`, `params of ${name}`);
    const fields = queryParams.map((p) => queryField(model, p, paramsName));
    const seen = new Set();
    for (const f of fields) {
      if (seen.has(f.name)) throw new Error(`go: two query parameters named ${f.name} in ${paramsName}`);
      seen.add(f.name);
    }
    prelude.push(...comment('', [`${paramsName} holds the query parameters of ${name}. Leave a field unset to leave the parameter out.`]));
    prelude.push(`type ${paramsName} struct {`);
    fields.forEach((f, i) => {
      if (i > 0) prelude.push('');
      prelude.push(...comment('\t', f.docs), `\t${f.name} ${f.go}`);
    });
    prelude.push('}', '');
    prelude.push(`// query writes the parameters that are set, in the order the API documents them.`);
    prelude.push(`func (p *${paramsName}) query() string {`, '\tvar q query');
    for (const f of fields) prelude.push(`\t${f.write}`);
    prelude.push('\treturn q.encode()', '}', '');
    args.push(`params *${paramsName}`);
    exampleArgs.push(`&api.${paramsName}{}`);
  }
  let bodyGo = null;
  if (op.requestBody) {
    const t = model.type(op.requestBody.content['application/json'].schema, `${name}Body`);
    bodyGo = t.base === 'struct' || t.base === 'scalar' ? `*${t.go}` : t.go;
    used.inputs.push(...(t.refs ?? []));
    args.push(`body ${bodyGo}`);
    const isNamedStruct = t.base === 'struct';
    exampleArgs.push(isNamedStruct ? `&api.${t.go}{}` : 'body');
  }
  args.push('opts ...RequestOption');

  // Result
  const ret = returnType(model, op, name);
  const retGo = ret ? ret.go : '*Result';
  if (ret?.wrapper) prelude.push(...writeWrapper(ret.wrapper));

  // Doc
  const summary = scrubDescription(op.summary ?? op.operationId).replace(/[.\s]+$/, '');
  const docs = [`${name} is ${quote(summary)}: ${method.toUpperCase()} ${path}.`, ...paragraphs(op.description)];
  if (!ret) docs.push('The answer is returned as is (status, headers and body), without decoding.');
  if (bodyGo && !op.requestBody.required) docs.push('The body is optional: pass nil to send none.');
  docs.push('Example:');
  lines.push(...comment('', docs, [`result, err := client.API.${resourceField}.${name}(${exampleArgs.join(', ')})`]));

  // Body
  const pathExpr = path
    .split(/(\{[^}]+\})/)
    .filter(Boolean)
    .map((part) => {
      const m = /^\{([^}]+)\}$/.exec(part);
      if (!m) return quote(part);
      const l = locals.find((x) => x.param.name === m[1]);
      if (!l) throw new Error(`go: ${method} ${path} has no path parameter ${m[1]}`);
      return `pathSegment(${l.local})`;
    })
    .join(' + ');
  // Every query parameter arrived after the method was published (filter.mjs `x-cg-late-query`): the method keeps
  // its arguments, and a second method, <Name>WithParams, takes the parameters.
  const lateQuery = Boolean(paramsName && op['x-cg-late-query']);
  const fullName = lateQuery ? `${name}WithParams` : name;
  if (lateQuery) {
    const plainArgs = args.filter((x) => !x.startsWith('params *'));
    const passed = args.map((x) => (x.startsWith('params *') ? 'nil' : x.startsWith('opts ') ? 'opts...' : x.split(' ')[0]));
    const plainExample = exampleArgs.filter((x) => x !== `&api.${paramsName}{}`);
    lines.length = 0;
    lines.push(...comment('', [...docs.slice(0, -1), `Its query parameters are taken by ${fullName}.`, 'Example:'], [`result, err := client.API.${resourceField}.${name}(${plainExample.join(', ')})`]));
    lines.push(`func (a *${resourceType}) ${name}(${plainArgs.join(', ')}) (${retGo}, error) {`, `\treturn a.${fullName}(${passed.join(', ')})`, '}', '');
    lines.push(...comment('', [`${fullName} is ${name} with its query parameters.`, 'Example:'], [`result, err := client.API.${resourceField}.${fullName}(${exampleArgs.join(', ')})`]));
  }
  lines.push(`func (a *${resourceType}) ${fullName}(${args.join(', ')}) (${retGo}, error) {`);
  lines.push(`\tcall := &Call{Method: ${quote(method.toUpperCase())}, Path: ${pathExpr}}`);
  if (paramsName) lines.push('\tif params != nil {', '\t\tcall.RawQuery = params.query()', '\t}');
  if (bodyGo) lines.push('\tif body != nil {', '\t\tcall.Body = body', '\t}');
  lines.push('\tApply(call, opts)');
  if (!ret) {
    lines.push('\treturn a.r.Do(ctx, call)', '}', '');
  } else if (ret.wrapper) {
    lines.push('\tres, err := a.r.Do(ctx, call)', '\tif err != nil {', '\t\treturn nil, err', '\t}');
    lines.push(`\tout := &${ret.wrapper.name}{Status: res.Status}`, '\tswitch res.Status {');
    const [first, ...rest] = ret.wrapper.fields;
    for (const f of rest) lines.push(`\tcase ${f.code}:`, `\t\tout.${f.field}, err = decodeAs[${f.go}](res)`);
    lines.push('\tdefault:', `\t\tout.${first.field}, err = decodeAs[${first.go}](res)`, '\t}');
    lines.push('\tif err != nil {', '\t\treturn nil, err', '\t}', '\treturn out, nil', '}', '');
  } else {
    lines.push('\tres, err := a.r.Do(ctx, call)', '\tif err != nil {', '\t\treturn nil, err', '\t}', `\treturn decodeAs[${ret.go}](res)`, '}', '');
  }
  return { prelude, lines };
}

/** The generated files of package api, keyed by file name (relative to server/go/api/). */
export function goSources(spec, specSha) {
  const model = new Model(spec);
  const byResource = new Map();
  for (const path of Object.keys(spec.paths).sort()) {
    for (const method of METHODS) {
      const op = spec.paths[path][method];
      if (!op) continue;
      const tag = op.tags?.[0] ?? 'Default';
      if (!byResource.has(tag)) byResource.set(tag, []);
      byResource.get(tag).push({ path, method, op });
    }
  }
  const tags = [...byResource.keys()].sort((x, y) => goName(resourceName(x)).localeCompare(goName(resourceName(y))));
  const resources = tags.map((tag) => {
    const field = goName(resourceName(tag));
    return { tag, field, type: model.claim(`${field}API`, `resource ${tag}`), file: `${tag.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}_gen.go` };
  });

  const used = { inputs: [] };
  const files = {};
  let operations = 0;
  for (const r of resources) {
    const body = [
      ...comment('', [`${r.type} holds the ${quote(r.tag)} operations: client.API.${r.field}.`]),
      `type ${r.type} struct {`,
      '\tr Requester',
      '}',
      '',
    ];
    for (const { path, method, op } of byResource.get(r.tag)) {
      const { prelude, lines } = writeOperation(model, r.type, r.field, method, path, op, used);
      body.push(...prelude, ...lines);
      operations++;
    }
    files[r.file] = body;
  }

  // Every component schema, also those only named inside a union (json.RawMessage), so callers can decode the
  // variant they expect.
  for (const n of Object.keys(model.schemas).sort()) model.component(n);

  // Request bodies: a struct with nullable optional fields can send explicit nulls (SendNull).
  for (const n of reachable(model, used.inputs)) {
    const d = model.decls.get(n);
    if (d.kind !== 'struct') continue;
    const clearable = d.fields.find((f) => f.clearable);
    if (clearable) d.sendNull = clearable.prop;
  }

  // Enum constant names, checked against every other name.
  for (const d of model.decls.values()) {
    if (d.kind !== 'enum') continue;
    d.constNames = d.values.map((v) => model.claimFree(`${d.name}${goName(v) || 'Empty'}`, `constant ${d.name} ${v}`));
  }

  const decls = [...model.decls.values()].sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
  const out = {};
  out['models_gen.go'] = file(specSha, decls.flatMap(writeDecl));
  for (const [name, body] of Object.entries(files)) out[name] = file(specSha, body);
  out['client_gen.go'] = file(specSha, [
    ...comment('', [
      'Client holds every generated resource: one field per tag of the OpenAPI document, one method per operation an API key may call. Every clikgate.Client has one, as client.API.',
    ]),
    'type Client struct {',
    ...resources.flatMap((r, i) => [...(i ? [''] : []), `\t// ${r.field} holds the ${quote(r.tag)} operations.`, `\t${r.field} *${r.type}`]),
    '}',
    '',
    ...comment('', ['NewClient makes the generated layer over a Requester. clikgate.New calls it for you.'], ['c := api.NewClient(requester)', 'links, err := c.Links.ListLinks(ctx, nil)']),
    'func NewClient(r Requester) *Client {',
    '\tc := &Client{}',
    ...resources.map((r) => `\tc.${r.field} = &${r.type}{r: r}`),
    '\treturn c',
    '}',
  ]);
  return { files: out, stats: { resources: resources.length, operations, types: decls.length } };
}
