import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, normalize, relative } from 'node:path';
import { DatabaseSync, constants } from 'node:sqlite';

const applicationId = 0x4f455645; // OEVE
const digest = value => createHash('sha256').update(value).digest('hex');

// The launcher owns the user directory. Reject aliases and unsafe SQLite
// sidecars before opening it, including a journal left without its database.
function reserveFile(filename) {
  if (!isAbsolute(filename) || (process.platform === 'win32' && !/^[a-z]:\\[^:]+$/i.test(filename))) {
    throw new Error('Expected a local absolute database path.');
  }
  const parent = dirname(filename);
  if (relative(parent, realpathSync.native(parent))) throw new Error('Linked database directory.');
  const file = lstatSync(filename, { throwIfNoEntry: false });
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const entry = suffix ? lstatSync(filename + suffix, { throwIfNoEntry: false }) : file;
    if (entry && (!file || !entry.isFile() || entry.nlink !== 1)) throw new Error('Unsafe database file.');
  }
  const fd = openSync(filename, file ? 'r' : 'wx', 0o600);
  try {
    if (!file) return fstatSync(fd, { bigint: true });
    // Check the SQLite application_id before SQLite can recover a hot journal.
    const header = Buffer.alloc(72);
    if (readSync(fd, header) !== header.length || header.readUInt32BE(68) !== applicationId) {
      throw new Error('Unrecognized desktop database.');
    }
  } finally { closeSync(fd); }
}

function transaction(db, work) {
  // Synchronous work only. No other request can join a transaction at an await.
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function schemaHash(db) {
  return digest(JSON.stringify(db.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name",
  ).all()));
}

function migrate(db, migrations, fresh, binding) {
  if (fresh) {
    db.exec(`PRAGMA application_id = ${applicationId};
      CREATE TABLE desktop_profile (
        id INTEGER PRIMARY KEY CHECK (id = 1), binding TEXT NOT NULL
      ) STRICT;
      CREATE TABLE desktop_migrations (
        position INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, digest TEXT NOT NULL, schema_hash TEXT NOT NULL
      ) STRICT`);
    db.prepare('INSERT INTO desktop_profile VALUES (1, ?)').run(binding);
  } else if (db.prepare('PRAGMA application_id').get().application_id !== applicationId) {
    throw new Error('Unrecognized desktop database.');
  } else if (db.prepare('SELECT binding FROM desktop_profile WHERE id = 1').get()?.binding !== binding) {
    throw new Error('The saved database and profile key do not match.');
  }
  const applied = db.prepare('SELECT * FROM desktop_migrations ORDER BY position').all();
  if (!fresh && (!applied.length || applied.at(-1).schema_hash !== schemaHash(db))) {
    throw new Error('Unexpected desktop database schema.');
  }
  for (const [index, row] of applied.entries()) {
    const next = migrations[index];
    if (!next || row.position !== index || row.name !== next.name || row.digest !== digest(next.sql)) {
      throw new Error('Desktop migration history does not match this build.');
    }
  }

  // Only trusted, bundled SQL is run here. Keep the whole upgrade in the
  // enclosing transaction even if a future migration includes its own COMMIT.
  const blocked = [constants.SQLITE_TRANSACTION, constants.SQLITE_SAVEPOINT, constants.SQLITE_ATTACH,
    constants.SQLITE_DETACH, constants.SQLITE_PRAGMA];
  for (let index = applied.length; index < migrations.length; index++) {
    const { name, sql } = migrations[index];
    db.setAuthorizer(action => blocked.includes(action) ? constants.SQLITE_DENY : constants.SQLITE_OK);
    try { db.exec(sql); } finally { db.setAuthorizer(null); }
    db.prepare('INSERT INTO desktop_migrations VALUES (?, ?, ?, ?)').run(index, name, digest(sql), schemaHash(db));
  }
  if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Inconsistent desktop database references.');
}

// The D1 subset consumed by the shared connection and wallet services. Batches
// contain only writes prepared by this adapter on this particular connection.
function adapter(db) {
  const writes = new WeakMap();
  function statement(query, args) {
    const write = () => ({ success: true, meta: { changes: query.run(...args).changes } });
    const bound = {
      bind: (...values) => statement(query, values),
      async first() {
        const row = query.get(...args);
        return row ? { ...row } : null;
      },
      async all() { return { success: true, results: query.all(...args).map(row => ({ ...row })) }; },
      async run() { return write(); },
    };
    if (/^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(query.sourceSQL)) writes.set(bound, write);
    return bound;
  }
  return {
    prepare: sql => statement(db.prepare(sql), []),
    // Electron does not wait for promises from the will-quit event.
    clearPendingSignIns(user) {
      db.prepare('DELETE FROM eve_oauth_states WHERE user_id = ?').run(user);
    },
    clearInterruptedRefreshes(user) {
      db.prepare(`UPDATE eve_connections SET refresh_lock = NULL, refresh_until = NULL
        WHERE user_id = ? AND (refresh_lock IS NOT NULL OR refresh_until IS NOT NULL)`).run(user);
    },
    async batch(statements) {
      return transaction(db, () => statements.map(item => {
        const write = writes.get(item);
        if (!write) throw new Error('Invalid desktop batch statement.');
        return write();
      }));
    },
    close() { db.close(); },
  };
}

export function openDatabase(filename, migrations, binding) {
  if (typeof binding !== 'string' || !/^[a-f0-9]{64}$/.test(binding)) {
    throw new Error('Missing desktop profile key binding.');
  }
  if (!Array.isArray(migrations) || !migrations.length ||
      migrations.some(entry => typeof entry?.name !== 'string' || !entry.name.trim() ||
        typeof entry.sql !== 'string' || !entry.sql.trim() || entry.sql.includes('\0')) ||
      new Set(migrations.map(entry => entry.name)).size !== migrations.length) {
    throw new Error('Invalid desktop migrations.');
  }
  const memory = filename === ':memory:';
  const location = memory ? filename : normalize(filename);
  const created = memory ? undefined : reserveFile(location);
  let db;
  try {
    db = new DatabaseSync(location, { enableForeignKeyConstraints: true });
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA secure_delete = ON');
    transaction(db, () => migrate(db, migrations, memory || !!created, binding));
    return adapter(db);
  } catch (error) {
    db?.close();
    // Only undo our own still-empty reservation on a failed first launch.
    if (created) {
      const current = lstatSync(location, { bigint: true, throwIfNoEntry: false });
      if (current?.isFile() && current.size === 0n && current.nlink === 1n &&
          current.dev === created.dev && current.ino === created.ino) unlinkSync(location);
    }
    throw error;
  }
}
