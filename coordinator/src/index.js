require('dotenv').config();
const express = require('express');
const { createPool } = require('mysql2/promise');
const { MongoClient } = require('mongodb');

const app = express();
app.use(express.json());

const cfg = {
  port: Number(process.env.PORT || 3000),
  mysql: {
    host: process.env.MYSQL_HOST || 'mariadb_v3',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'appuser',
    password: process.env.MYSQL_PASSWORD || 'apppass',
    database: process.env.MYSQL_DATABASE || 'appdb_v3',
    waitForConnections: true,
    connectionLimit: 10
  },
  mongoAUri: process.env.MONGO_A_URI || 'mongodb://mongo_a_v3:27017/?replicaSet=rsA_v3',
  mongoBUri: process.env.MONGO_B_URI || 'mongodb://mongo_b_v3:27017/?replicaSet=rsB_v3',
  mongoDb: process.env.MONGO_DB || 'mirror_v3',
  mongoCollection: process.env.MONGO_COLLECTION || 'users'
};

const ORIGINS = {
  API: 'coordinator_v3',
  MARIADB: 'mariadb_v3',
  MONGO_A: 'mongo_a_v3',
  MONGO_B: 'mongo_b_v3'
};

let mariadbPool;
let mongoAClient;
let mongoBClient;
let colA;
let colB;

/* --------- INIT CONNECTIONS --------- */

async function initMaria() {
  mariadbPool = createPool(cfg.mysql);
  await mariadbPool.query('SELECT 1');
  console.log('[MariaDB] connected');
}

async function initMongo() {
  mongoAClient = new MongoClient(cfg.mongoAUri);
  mongoBClient = new MongoClient(cfg.mongoBUri);

  await mongoAClient.connect();
  await mongoBClient.connect();

  const dbA = mongoAClient.db(cfg.mongoDb);
  const dbB = mongoBClient.db(cfg.mongoDb);

  colA = dbA.collection(cfg.mongoCollection);
  colB = dbB.collection(cfg.mongoCollection);

  await Promise.all([
    colA.createIndex({ id: 1 }, { unique: true }).catch(() => {}),
    colB.createIndex({ id: 1 }, { unique: true }).catch(() => {})
  ]);

  console.log('[Mongo] connected to mongo_a_v3 & mongo_b_v3');
}

/* --------- HELPER: APPLY TO BOTH MONGOS --------- */

async function applyToMongo(op) {
  const ops = [];
  if (colA) ops.push(op(colA).catch(err => console.error('[MongoA]', err.message)));
  if (colB) ops.push(op(colB).catch(err => console.error('[MongoB]', err.message)));
  await Promise.all(ops);
}

/* --------- CORE LOGIC (MARIA = ID CANÓNICO) --------- */

async function getAllUsers() {
  const [rows] = await mariadbPool.query(
    'SELECT id, name, email, updated_at, origin_node FROM users ORDER BY id'
  );
  return rows;
}

async function createUserWithOrigin(originNode, { name, email }) {
  // inserta en MariaDB, que genera el id y updated_at
  const [res] = await mariadbPool.query(
    'INSERT INTO users (name, email, origin_node) VALUES (?, ?, ?)',
    [name, email, originNode]
  );

  const id = res.insertId;
  const [rows] = await mariadbPool.query(
    'SELECT id, name, email, updated_at, origin_node FROM users WHERE id = ?',
    [id]
  );
  const user = rows[0];

  // replica a ambos Mongo
  await applyToMongo(col =>
    col.updateOne({ id: user.id }, { $set: user }, { upsert: true })
  );

  return user;
}

async function updateUserWithOrigin(originNode, id, { name, email }) {
  const [res] = await mariadbPool.query(
    `UPDATE users
     SET name = COALESCE(?, name),
         email = COALESCE(?, email),
         origin_node = ?
     WHERE id = ?`,
    [name || null, email || null, originNode, id]
  );

  if (res.affectedRows === 0) return null;

  const [rows] = await mariadbPool.query(
    'SELECT id, name, email, updated_at, origin_node FROM users WHERE id = ?',
    [id]
  );
  const user = rows[0];

  await applyToMongo(col =>
    col.updateOne({ id: user.id }, { $set: user }, { upsert: true })
  );

  return user;
}

async function deleteUserWithOrigin(originNode, id) {
  // originNode solo para tracking si quieres loguear
  const [res] = await mariadbPool.query('DELETE FROM users WHERE id = ?', [id]);
  if (res.affectedRows === 0) return false;

  await applyToMongo(col => col.deleteOne({ id }));
  return true;
}

/* --------- HEALTH --------- */

app.get('/health', async (req, res) => {
  const status = { mariadb: false, mongo_a_v3: false, mongo_b_v3: false };

  try { await mariadbPool.query('SELECT 1'); status.mariadb = true; } catch {}
  try { await mongoAClient.db(cfg.mongoDb).command({ ping: 1 }); status.mongo_a_v3 = true; } catch {}
  try { await mongoBClient.db(cfg.mongoDb).command({ ping: 1 }); status.mongo_b_v3 = true; } catch {}

  res.json({
    ok: status.mariadb && (status.mongo_a_v3 || status.mongo_b_v3),
    nodes: status
  });
});

/* --------- RUTA GLOBAL (ORIGEN: COORDINATOR) --------- */

app.get('/users', async (req, res) => {
  try {
    const users = await getAllUsers();
    res.json({ ok: true, origin: ORIGINS.API, users });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: 'Error reading users' });
  }
});

app.post('/users', async (req, res) => {
  try {
    const { name, email } = req.body || {};
    if (!name || !email) {
      return res.status(400).json({ ok: false, error: 'name and email are required' });
    }
    const user = await createUserWithOrigin(ORIGINS.API, { name, email });
    res.status(201).json({ ok: true, user });
  } catch (err) {
    console.error(err);
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, error: 'email already exists' });
    }
    res.status(500).json({ ok: false, error: 'Error creating user' });
  }
});

app.put('/users/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { name, email } = req.body || {};
    const user = await updateUserWithOrigin(ORIGINS.API, id, { name, email });
    if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
    res.json({ ok: true, user });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: 'Error updating user' });
  }
});

app.delete('/users/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const ok = await deleteUserWithOrigin(ORIGINS.API, id);
    if (!ok) return res.status(404).json({ ok: false, error: 'User not found' });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: 'Error deleting user' });
  }
});

/* --------- RUTAS POR ORIGEN (MULTI-MASTER LÓGICO) --------- */

function registerOriginRoutes(prefix, originNode) {
  // GET: misma vista global, solo etiqueta el origen
  app.get(`${prefix}/users`, async (req, res) => {
    try {
      const users = await getAllUsers();
      res.json({ ok: true, origin: originNode, users });
    } catch (err) {
      console.error(err);
      res.status(500).json({ ok: false, error: 'Error reading users' });
    }
  });

  // POST: creación desde ese origen, replica a todos
  app.post(`${prefix}/users`, async (req, res) => {
    try {
      const { name, email } = req.body || {};
      if (!name || !email) {
        return res.status(400).json({ ok: false, error: 'name and email are required' });
      }
      const user = await createUserWithOrigin(originNode, { name, email });
      res.status(201).json({ ok: true, user });
    } catch (err) {
      console.error(err);
      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ ok: false, error: 'email already exists' });
      }
      res.status(500).json({ ok: false, error: 'Error creating user' });
    }
  });

  // PUT: actualización desde ese origen, replica
  app.put(`${prefix}/users/:id`, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const { name, email } = req.body || {};
      const user = await updateUserWithOrigin(originNode, id, { name, email });
      if (!user) {
        return res.status(404).json({ ok: false, error: 'User not found' });
      }
      res.json({ ok: true, user });
    } catch (err) {
      console.error(err);
      res.status(500).json({ ok: false, error: 'Error updating user' });
    }
  });

  // DELETE: eliminación desde ese origen, replica
  app.delete(`${prefix}/users/:id`, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const ok = await deleteUserWithOrigin(originNode, id);
      if (!ok) {
        return res.status(404).json({ ok: false, error: 'User not found' });
      }
      res.json({ ok: true });
    } catch (err) {
      console.error(err);
      res.status(500).json({ ok: false, error: 'Error deleting user' });
    }
  });
}

// Registra rutas multi-master lógicas
registerOriginRoutes('/mariadb', ORIGINS.MARIADB);
registerOriginRoutes('/mongoA', ORIGINS.MONGO_A);
registerOriginRoutes('/mongoB', ORIGINS.MONGO_B);

/* --------- STARTUP --------- */

async function start() {
  await initMaria();
  await initMongo();
  app.listen(cfg.port, () => {
    console.log(`[Coordinator v3.1] running on port ${cfg.port}`);
  });
}

start().catch(err => {
  console.error('Fatal init error:', err);
  process.exit(1);
});
