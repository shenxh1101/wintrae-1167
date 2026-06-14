const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

const dbPath = path.join(__dirname, '..', 'db', 'gym.db');

let db = null;
let SQL = null;

async function initDatabase() {
  if (db) return db;
  
  SQL = await initSqlJs();
  
  if (fs.existsSync(dbPath)) {
    const fileBuffer = fs.readFileSync(dbPath);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }
  
  return db;
}

function saveDatabase() {
  if (db) {
    const data = db.export();
    const buffer = Buffer.from(data);
    fs.writeFileSync(dbPath, buffer);
  }
}

function getDb() {
  if (!db) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return db;
}

async function run(sql, params = []) {
  const database = getDb();
  const stmt = database.prepare(sql);
  stmt.bind(params);
  while (stmt.step()) {}
  const changes = database.getRowsModified();
  const lastInsertId = database.exec('SELECT last_insert_rowid() as id')[0]?.values[0]?.[0] || null;
  stmt.free();
  saveDatabase();
  return { changes, lastInsertId };
}

async function get(sql, params = []) {
  const database = getDb();
  const stmt = database.prepare(sql);
  stmt.bind(params);
  let result = null;
  if (stmt.step()) {
    result = stmt.getAsObject();
  }
  stmt.free();
  return result;
}

async function all(sql, params = []) {
  const database = getDb();
  const stmt = database.prepare(sql);
  stmt.bind(params);
  const results = [];
  while (stmt.step()) {
    results.push(stmt.getAsObject());
  }
  stmt.free();
  return results;
}

async function exec(sql) {
  const database = getDb();
  const results = database.exec(sql);
  saveDatabase();
  return results;
}

async function getLastInsertId() {
  const database = getDb();
  const result = database.exec('SELECT last_insert_rowid() as id');
  return result[0]?.values[0]?.[0] || null;
}

module.exports = {
  initDatabase,
  saveDatabase,
  getDb,
  run,
  get,
  all,
  exec,
  getLastInsertId
};
