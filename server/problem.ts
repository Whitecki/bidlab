import { STATUS_CODES } from 'node:http';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';

const RULE_KEYWORDS = ['minLength', 'maxLength', 'pattern'];

export interface FieldError {
  field: string;
  message: string;
}

export class Problem extends Error {
  readonly status: number;
  readonly errors: FieldError[] | undefined;

  constructor(status: number, detail: string, errors?: FieldError[]) {
    super(detail);
    this.status = status;
    this.errors = errors;
  }
}

export function invalidField(status: 400 | 422, field: string, message: string): Problem {
  return new Problem(status, `${field} ${message}`, [{ field, message }]);
}

export function sendProblem(error: FastifyError | Problem, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  const problem = toProblem(error);
  if (problem.status >= 500) request.log.error({ err: error }, 'request failed');
  return reply
    .code(problem.status)
    .type('application/problem+json')
    .send({
      type: 'about:blank',
      title: STATUS_CODES[problem.status],
      status: problem.status,
      detail: problem.message,
      instance: request.url,
      errors: problem.errors,
    });
}

function toProblem(error: FastifyError | Problem): Problem {
  if (error instanceof Problem) return error;
  if (error.validation) {
    const errors = error.validation.map((issue) => ({
      field: issue.instancePath.slice(1) || String(issue.params.missingProperty ?? 'body'),
      message: issue.message ?? 'is invalid',
    }));
    const onlyRulesBroken = error.validation.every((issue) => RULE_KEYWORDS.includes(issue.keyword));
    return new Problem(onlyRulesBroken ? 422 : 400, 'The request body is invalid', errors);
  }
  if (error.statusCode && error.statusCode < 500) return new Problem(error.statusCode, error.message);
  return new Problem(500, 'Unexpected server error');
}
