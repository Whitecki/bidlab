import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import { parse } from 'yaml';

interface ResponseSpec {
  $ref?: string;
  headers?: Record<string, unknown>;
  content?: Record<string, unknown>;
}

interface Operation {
  method: string;
  template: string;
  matches: RegExp;
  responses: Record<string, ResponseSpec>;
}

export interface Reply {
  status: number;
  headers: Headers;
  text: string;
  body: any;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const STATUSES_OF_EVERY_OPERATION = ['406', '415'];
const PROBLEM = 'application/problem+json';

const contract = parse(await readFile(new URL('../../contract/zai-api-26z.yaml', import.meta.url), 'utf8'));
const ajv = new Ajv2020({ strict: false, allErrors: true });
formats.default(ajv);
ajv.addSchema(contract, 'contract');

const operations: Operation[] = Object.entries<Record<string, any>>(contract.paths).flatMap(([template, path]) =>
  METHODS.filter((method) => path[method]).map((method) => ({
    method: method.toUpperCase(),
    template,
    matches: new RegExp(`^${template.replaceAll(/\{\w+\}/g, '[^/]+')}$`),
    responses: path[method].responses,
  })),
);
const seen = new Set<string>();

const escapePointer = (part: string): string => part.replaceAll('~', '~0').replaceAll('/', '~1');

function assertBody(pointer: string, spec: ResponseSpec, reply: Reply, label: string): void {
  const [mediaType] = Object.keys(spec.content ?? {});
  if (!mediaType) return assert.ok(reply.status !== 204 || reply.text === '', `${label} must have no body`);
  assert.equal(reply.headers.get('content-type')?.split(';')[0], mediaType, `${label} content type`);
  const validate = ajv.compile({ $ref: `contract${pointer}/content/${escapePointer(mediaType)}/schema` });
  const valid: boolean = validate(reply.body);
  assert.ok(valid, `${label} breaks the contract schema: ${ajv.errorsText(validate.errors)} in ${reply.text}`);
  if (mediaType === PROBLEM) assert.equal(reply.body.status, reply.status, `${label} repeats another status in the body`);
}

export function assertFollowsContract(method: string, path: string, reply: Reply): void {
  const label = `${method} ${path} -> ${reply.status}`;
  const operation = operations.find((one) => one.method === method && one.matches.test(path.split('?')[0]!));
  if (!operation) return assert.ok([404, 405].includes(reply.status), `${label}, but the contract has no such operation`);
  const spec = operation.responses[reply.status];
  if (!spec) {
    return assert.ok(STATUSES_OF_EVERY_OPERATION.includes(String(reply.status)), `${label} is not a status from the contract: ${reply.text}`);
  }
  seen.add(`${method} ${operation.template} ${reply.status}`);
  const [, , group, name] = spec.$ref?.split('/') ?? [];
  const own = `#/paths/${escapePointer(operation.template)}/${method.toLowerCase()}/responses/${reply.status}`;
  assertBody(spec.$ref ?? own, name ? contract.components[group!][name] : spec, reply, label);
}

export function statusesNeverSeen(): string[] {
  const documented = operations.flatMap(({ method, template, responses }) =>
    Object.keys(responses).map((status) => `${method} ${template} ${status}`),
  );
  return documented.filter((entry) => !seen.has(entry));
}
