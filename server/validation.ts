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

function isCalendarDay(day: string): boolean {
  const midnight = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(midnight.getTime()) && midnight.toISOString().startsWith(day);
}

export function parseTimestamp(raw: string, field: string): Date {
  const instant = new Date(raw);
  if (!TIMESTAMP.test(raw) || Number.isNaN(instant.getTime()) || !isCalendarDay(raw.slice(0, 10))) {
    throw invalidField(400, field, 'must be an ISO 8601 date and time with a time zone');
  }
  return instant;
}

export function refuseControlCharacters(value: string | null | undefined, field: string): void {
  if (value && CONTROL_CHARACTERS.test(value)) throw invalidField(422, field, 'must not contain control characters');
}

export function requireText(value: string, field: string): void {
  if (value.trim() === '') throw invalidField(422, field, 'must not be blank');
  refuseControlCharacters(value, field);
}
