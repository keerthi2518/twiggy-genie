import { config } from './config.js';
import { createDb } from './db.js';
import { seed, seedDemoUser } from './seed.js';
import { createApp } from './app.js';
import { startSimulator } from './simulator.js';

const db = await createDb(config);
await seed(db);
await seedDemoUser(db);
startSimulator(db);
createApp(db).listen(config.port, () => console.log(`Twiggy on http://localhost:${config.port}`));
