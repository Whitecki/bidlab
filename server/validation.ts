import { invalidField, Problem } from './problem.ts';

const ID = /^[1-9]\d{0,14}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i;
const CONTROL_CHARACTERS = /\p{Cc}/u;

export function parseResourceId(raw: string): number {
  if (!ID.test(raw)) throw new Problem(404, 'The resource does not exist');
  return Number(raw);
}

export function parseIdList(raw: string, field: string): number[] {
  const ids = raw.split(',');
  if (!ids.every((id) => ID.test(id))) throw invalidField(400, field, 'must be a comma-separated list of ids');
  return ids.map(Number);
}

export function parseTimestamp(raw: string, field: string): Date {
  const instant = new Date(raw);
  if (!TIMESTAMP.test(raw) || Number.isNaN(instant.getTime())) {
    throw invalidField(400, field, 'must be an ISO 8601 date and time with a time zone');
  }
  return instant;
}

export function requireText(value: string | null | undefined, field: string): void {
  if (value == null) return;
  if (value.trim() === '') throw invalidField(422, field, 'must not be blank');
  if (CONTROL_CHARACTERS.test(value)) throw invalidField(422, field, 'must not contain control characters');
}
