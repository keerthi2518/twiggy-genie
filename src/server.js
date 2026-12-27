import { config } from './config.js';
import { openDb } from './db.js';
import { seed, seedDemoUser } from './seed.js';
import { createApp } from './app.js';
import { startSimulator } from './simulator.js';

const { db, kind } = await openDb(config);
await seed(db);
await seedDemoUser(db);
startSimulator(db);
createApp(db, { databaseKind: kind }).listen(config.port, () => console.log(`Twiggy on http://localhost:${config.port}`));
