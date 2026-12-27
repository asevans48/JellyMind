import { Ajv, type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { loadSpec, type SpecOperation } from '@jellymind/jellyfin/spec';

type Json = Record<string, unknown>;

/** OpenAPI 3.0 `nullable` is not JSON Schema; rewrite it as a union with null. */
function toJsonSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toJsonSchema);
  if (typeof node !== 'object' || node === null) return node;
  const { nullable, ...rest } = node as Json;
  const out = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, toJsonSchema(v)]));
  return nullable === true ? { anyOf: [{ type: 'null' }, out] } : out;
}

const spec = loadSpec();
const ajv = new Ajv({ strict: false, allErrors: true });
(addFormats as unknown as (a: Ajv) => void)(ajv);
// Jellyfin writes ids without dashes, which the standard uuid format rejects.
ajv.addFormat('uuid', /^[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}$/i);
ajv.addSchema({ $id: 'spec', components: toJsonSchema(spec.components) as object });

const operations = Object.entries(spec.paths).flatMap(([template, methods]) =>
  Object.entries(methods).map(([method, op]) => ({
    method: method.toUpperCase(),
    template,
    op,
    // Literal routes beat parameterised ones.
    weight: (template.match(/\{/g) ?? []).length,
    pattern: new RegExp(
      `^${template.replace(/[.]/g, '\\.').replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}$`,
      'i',
    ),
  })),
).toSorted((a, b) => a.weight - b.weight);

export interface MatchedOperation {
  template: string;
  op: SpecOperation;
  params: Record<string, string>;
}

export function matchOperation(method: string, path: string): MatchedOperation | undefined {
  for (const o of operations) {
    const m = o.method === method ? o.pattern.exec(path) : null;
    if (m) return { template: o.template, op: o.op, params: { ...m.groups } };
  }
  return undefined;
}

const compiled = new WeakMap<object, ValidateFunction>();
function check(schema: object, value: unknown): string[] {
  let validate = compiled.get(schema);
  if (!validate) {
    const local = JSON.stringify(toJsonSchema(schema)).replaceAll('"#/components', '"spec#/components');
    validate = ajv.compile(JSON.parse(local) as object);
    compiled.set(schema, validate);
  }
  if (validate(value)) return [];
  return (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? 'is invalid'}`);
}

const jsonSchema = (content: Record<string, { schema?: object }> | undefined) =>
  Object.entries(content ?? {}).find(([type]) => type.startsWith('application/json'))?.[1].schema;

/** Follow $ref and single allOf wrappers to the named properties. */
function propertyNames(schema: object): Set<string> | undefined {
  const s = schema as { $ref?: string; allOf?: object[]; properties?: object };
  if (s.$ref) {
    const target = spec.components.schemas[s.$ref.split('/').pop() ?? ''];
    return target ? propertyNames(target) : undefined;
  }
  if (s.allOf?.length === 1 && s.allOf[0]) return propertyNames(s.allOf[0]);
  return s.properties ? new Set(Object.keys(s.properties)) : undefined;
}

export function checkRequest(op: SpecOperation, query: URLSearchParams, body: unknown): string[] {
  const problems: string[] = [];
  const declared = (op.parameters ?? []).filter((p) => p.in === 'query');
  const known = new Set(declared.map((p) => p.name.toLowerCase()));
  for (const name of query.keys()) {
    if (!known.has(name.toLowerCase())) problems.push(`unknown query parameter ${name}`);
  }
  for (const p of declared) {
    if (p.required && !query.has(p.name)) problems.push(`missing query parameter ${p.name}`);
  }
  const schema = jsonSchema(op.requestBody?.content);
  if (body === undefined) {
    if (op.requestBody?.required) problems.push('missing request body');
  } else if (!schema) {
    problems.push('this operation takes no JSON body');
  } else {
    problems.push(...check(schema, body));
    // The real server ignores unknown fields, which hides typos. The mock does not.
    const names = propertyNames(schema);
    if (names && typeof body === 'object' && body !== null) {
      for (const k of Object.keys(body)) if (!names.has(k)) problems.push(`unknown body field ${k}`);
    }
  }
  return problems;
}

export function checkResponse(op: SpecOperation, status: number, body: unknown): string[] {
  const response = op.responses[String(status)];
  if (!response) return [`status ${status} is not in the spec`];
  const schema = jsonSchema(response.content);
  if (!schema) return body === undefined ? [] : ['the spec gives this response no JSON body'];
  return check(schema, body);
}
