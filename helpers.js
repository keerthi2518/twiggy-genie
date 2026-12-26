import { createDb } from '../src/db.js';
import { seed } from '../src/seed.js';
import { createApp } from '../src/app.js';
import { createServer } from 'node:http';

// A real server on a random port with an in-memory database. llm is scripted by each test.
export async function startTestServer(llm) {
  const db = await createDb({ databaseUrl: '', pgliteDir: '' });
  await seed(db);
  const server = createServer();
  await new Promise((r) => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}`;
  server.on('request', createApp(db, { llm, selfUrl: url }));
  return { db, url, close: async () => { server.closeAllConnections(); server.close(); await db.close(); } };
}

export async function newUser(url, profile) {
  const res = await fetch(`${url}/api/eval/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profile),
  });
  return (await res.json()).token;
}
