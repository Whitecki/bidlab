export interface Mutant {
  fault: string;
  file: string;
  from: string;
  to: string;
}

const inFile = (file: string, ...faults: [string, string, string][]): Mutant[] =>
  faults.map(([fault, from, to]) => ({ fault, file, from, to }));

export const mutants: Mutant[] = [
  ...inFile(
    'server/measurements.ts',
    ['min is refused', 'value < range.minValue', 'value <= range.minValue'],
    ['max is refused', 'value > range.maxValue', 'value >= range.maxValue'],
    ['max is not checked', ' || value > range.maxValue', ''],
    ['any key is accepted', 'WHERE s.key_hash = $1', 'WHERE $1::bytea IS NOT NULL ORDER BY s.id LIMIT 1'],
    ['values are rounded', 'range.sensorId, value, timestamp', 'range.sensorId, Math.fround(value), timestamp'],
    ['missing time becomes 1970', 'return new Date();', 'return new Date(0);'],
    ['clock may be 10 minutes ahead', '5 * 60_000', '10 * 60_000'],
    ['clock may not be ahead', '5 * 60_000', '0'],
    ['from leaves out its own instant', 'measured_at >= $2', 'measured_at > $2'],
    ['to leaves out its own instant', 'measured_at <= $3', 'measured_at < $3'],
    ['series filter is ignored', 'series_id = ANY($1)', 'TRUE'],
    ['order is always ascending', "? 'ASC' : 'DESC'", "? 'ASC' : 'ASC'"],
    ['default limit is 100', 'DEFAULT_LIMIT = 1000', 'DEFAULT_LIMIT = 100'],
    ['highest limit is 5000', 'MAX_LIMIT = 10_000', 'MAX_LIMIT = 5_000'],
    ['limit 0 is allowed', 'Number(limit) < 1', 'Number(limit) < 0'],
    ['null sensorId is shown', 'return sensorId === null ? measurement :', 'return'],
    ['Location points to another path', '`/api/measurements/${measurement.id}`', '`/api/measurement/${measurement.id}`'],
    ['a new measurement answers 200', "reply.code(201).header('Location', `/api/measurements/", "reply.code(200).header('Location', `/api/measurements/"],
  ),
  ...inFile(
    'server/series.ts',
    ['min equal to max is allowed', 'input.minValue >= input.maxValue', 'input.minValue > input.maxValue'],
    ['a new range ignores high values', '(value < $2 OR value > $3)', '(value < $2 AND $3::float8 IS NOT NULL)'],
    ['a new range may not touch a value', 'OR value > $3', 'OR value >= $3'],
    ['PUT keeps the old unit', 'unit = $7', 'unit = COALESCE($7, unit)'],
    ['anybody creates a series', "'/api/series', { onRequest, schema", "'/api/series', { schema"],
    ['anybody deletes a series', "app.delete<SeriesPath>('/api/series/:id', { onRequest }", "app.delete<SeriesPath>('/api/series/:id', {}"],
    ['deleting nothing answers 204', "if (!rowCount) throw new Problem(404, 'The series does not exist');", ''],
  ),
  ...inFile(
    'server/sensors.ts',
    ['key hash is shown', '`\n  SELECT s.id, s.name,', '`\n  SELECT encode(s.key_hash, \'hex\') AS "keyHash", s.id, s.name,'],
    ['anybody lists sensors', "app.get('/api/sensors', { onRequest }", "app.get('/api/sensors', {}"],
    ['unregistering does nothing', 'DELETE FROM sensors WHERE id = $1', 'UPDATE sensors SET name = name WHERE id = $1'],
    ['a sensor without a series gets 404', "throw invalidField(422, 'seriesId', 'does not point to an existing series')", "throw new Problem(404, 'The series does not exist')"],
  ),
  ...inFile(
    'server/auth.ts',
    ['any password logs in', 'if (!rows[0] || !passwordMatches)', 'if (!rows[0])'],
    ['logout keeps the token', "'DELETE FROM sessions WHERE token_hash = $1'", "'DELETE FROM sessions WHERE token_hash = $1 AND false'"],
    ['logout closes every session', "'DELETE FROM sessions WHERE token_hash = $1'", "'DELETE FROM sessions WHERE $1::bytea IS NOT NULL'"],
    ['the current password is not checked', 'if (!(await verifyPassword(admin.passwordHash, currentPassword)))', 'if (currentPassword === newPassword)'],
    ['a password of 7 characters is allowed', 'minLength: 8', 'minLength: 7'],
    ['a password of 8 characters is refused', 'minLength: 8', 'minLength: 9'],
    ['token type is in lower case', "tokenType: 'Bearer'", "tokenType: 'bearer'"],
  ),
  ...inFile(
    'server/problem.ts',
    ['errors are plain JSON', ".type('application/problem+json')", ".type('application/json')"],
    ['the body repeats another status', 'status: problem.status,', 'status: 500,'],
    ['a broken rule answers 400', 'onlyRulesBroken ? 422 : 400', '400'],
  ),
  ...inFile(
    'server/validation.ts',
    ['30 February becomes 2 March', ' || !isCalendarDay(raw.slice(0, 10))', ''],
    ['a time zone is optional', '(Z|[+-]\\d{2}:\\d{2})$/i', '(Z|[+-]\\d{2}:\\d{2})?$/i'],
  ),
  ...inFile(
    'server/app.ts',
    ['Accept is ignored', '!request.accepts().type(JSON_TYPES)', 'false'],
    ['text/plain is accepted', "  app.removeContentTypeParser('text/plain');\n", ''],
    ['measurements can be deleted', '  authRoutes(app, pool);', "  app.delete('/api/measurements/:id', async (_request, reply) => reply.code(204).send());\n  authRoutes(app, pool);"],
  ),
  ...inFile('server/credentials.ts', ['keys are short', 'SECRET_BYTES = 32', 'SECRET_BYTES = 16']),
  ...inFile('migrations/001_init.sql', ['unregistering deletes the measurements', 'REFERENCES sensors ON DELETE SET NULL', 'REFERENCES sensors ON DELETE CASCADE']),
  ...inFile('generator/demo.ts', ['example series have 14 points', 'POINTS = 48', 'POINTS = 14']),
];
