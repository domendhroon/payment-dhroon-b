import { getDb } from './database.js';

function main() {
  const db = getDb();
  const applied = db
    .prepare('SELECT version, applied_at FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: string; applied_at: string }>;
  console.log('PayLedger migrations applied:', applied);
}

main();
