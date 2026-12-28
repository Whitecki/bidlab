import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { createSecret, digest, hashPassword, verifyPassword } from './credentials.ts';
import { withTransaction } from './database.ts';
import { Problem } from './problem.ts';

const SESSION_SECONDS = 8 * 60 * 60;

interface Admin {
  id: number;
  passwordHash: string;
}

const loginBody = {
  type: 'object',
  required: ['username', 'password'],
  properties: { username: { type: 'string' }, password: { type: 'string' } },
} as const;

const passwordBody = {
  type: 'object',
  required: ['currentPassword', 'newPassword'],
  properties: { currentPassword: { type: 'string' }, newPassword: { type: 'string', minLength: 8 } },
} as const;

export async function ensureAdmin(pool: pg.Pool, username: string, password: string): Promise<void> {
  const { rowCount } = await pool.query('SELECT 1 FROM admins LIMIT 1');
  if (rowCount) return;
  await pool.query('INSERT INTO admins (username, password_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
    username,
    await hashPassword(password),
  ]);
}

function bearerToken(request: FastifyRequest): string {
  const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
  if (!token) throw new Problem(401, 'A valid administrator token is required');
  return token;
}

async function findAdmin(pool: pg.Pool, request: FastifyRequest): Promise<Admin> {
  const { rows } = await pool.query<Admin>(
    `SELECT a.id, a.password_hash AS "passwordHash"
       FROM sessions s JOIN admins a ON a.id = s.admin_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [digest(bearerToken(request))],
  );
  if (!rows[0]) throw new Problem(401, 'A valid administrator token is required');
  return rows[0];
}

export function adminOnly(pool: pg.Pool) {
  return async (request: FastifyRequest): Promise<void> => {
    await findAdmin(pool, request);
  };
}

async function openSession(pool: pg.Pool, adminId: number): Promise<string> {
  const token = createSecret();
  await pool.query('DELETE FROM sessions WHERE expires_at <= now()');
  await pool.query(
    'INSERT INTO sessions (token_hash, admin_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))',
    [digest(token), adminId, SESSION_SECONDS],
  );
  return token;
}

export function authRoutes(app: FastifyInstance, pool: pg.Pool): void {
  app.post<{ Body: { username: string; password: string } }>(
    '/api/auth/login',
    { schema: { body: loginBody } },
    async ({ body }, reply) => {
      const { rows } = await pool.query<Admin>(
        'SELECT id, password_hash AS "passwordHash" FROM admins WHERE username = $1',
        [body.username.replaceAll('\0', '')],
      );
      const passwordMatches = await verifyPassword(rows[0]?.passwordHash, body.password);
      if (!rows[0] || !passwordMatches) throw new Problem(401, 'The username or password is incorrect');
      reply.header('Cache-Control', 'no-store');
      return { accessToken: await openSession(pool, rows[0].id), tokenType: 'Bearer', expiresIn: SESSION_SECONDS };
    },
  );

  app.post('/api/auth/logout', { onRequest: adminOnly(pool) }, async (request, reply) => {
    await pool.query('DELETE FROM sessions WHERE token_hash = $1', [digest(bearerToken(request))]);
    return reply.code(204).send();
  });

  app.put<{ Body: { currentPassword: string; newPassword: string } }>(
    '/api/auth/password',
    { onRequest: adminOnly(pool), schema: { body: passwordBody } },
    async (request, reply) => {
      const admin = await findAdmin(pool, request);
      const { currentPassword, newPassword } = request.body;
      if (!(await verifyPassword(admin.passwordHash, currentPassword))) {
        throw new Problem(403, 'The current password is incorrect');
      }
      const passwordHash = await hashPassword(newPassword);
      await withTransaction(pool, async (client) => {
        await client.query('UPDATE admins SET password_hash = $1 WHERE id = $2', [passwordHash, admin.id]);
        await client.query('DELETE FROM sessions WHERE admin_id = $1 AND token_hash <> $2', [
          admin.id,
          digest(bearerToken(request)),
        ]);
      });
      return reply.code(204).send();
    },
  );
}
