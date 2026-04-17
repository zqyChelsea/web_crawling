/**
 * MongoDB connection and data access layer.
 * Persists tasks and crawled page content to MongoDB.
 */
const { MongoClient, GridFSBucket, ObjectId } = require('mongodb');
const { Readable } = require('stream');

// MongoDB connection
const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017';
const DB_NAME = process.env.MONGO_DB || 'crawl_management';

let client = null;
let db = null;
let gridFSBucket = null;

async function connect() {
  if (client && db) return db;
  try {
    client = new MongoClient(MONGO_URI, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
    });
    await client.connect();
    db = client.db(DB_NAME);
    gridFSBucket = new GridFSBucket(db, { bucketName: 'crawled_files' });

    // Create indexes
    await db.collection('tasks').createIndex({ task_id: 1 }, { unique: true });
    await db.collection('tasks').createIndex({ created_at: -1 });
    await db.collection('crawled_pages').createIndex({ task_id: 1 });
    await db.collection('crawled_pages').createIndex({ url: 1 });
    await db.collection('crawled_pages').createIndex({ file_id: 1 });
    await db.collection('crawled_pages').createIndex({ task_id: 1, url: 1 }, { unique: true });

    // Users collection indexes
    await db.collection('users').createIndex({ email: 1 }, { unique: true });

    console.log(`MongoDB connected: ${DB_NAME}`);
    return db;
  } catch (e) {
    console.error('MongoDB connection failed:', e.message);
    throw e;
  }
}

async function disconnect() {
  if (client) {
    await client.close();
    client = null;
    db = null;
    gridFSBucket = null;
    console.log('MongoDB disconnected');
  }
}

async function isConnected() {
  if (!client || !db) return false;
  try {
    await db.command({ ping: 1 });
    return true;
  } catch (e) {
    return false;
  }
}

// ----------------- File (GridFS) Operations -----------------

/**
 * Save file content to GridFS. Returns the file ObjectId as string.
 */
async function saveFileToGridFS(url, content, format = 'markdown') {
  if (!db) await connect();

  const safeFilename = `${Date.now()}_${Buffer.from(url).toString('base64').replace(/\//g, '_').substring(0, 50)}.${format}`;
  const metadata = { url, format, uploaded_at: new Date().toISOString() };

  return new Promise((resolve, reject) => {
    const uploadStream = gridFSBucket.openUploadStream(safeFilename, { metadata });
    uploadStream.on('finish', () => resolve(uploadStream.id.toString()));
    uploadStream.on('error', reject);
    const buf = typeof content === 'string'
      ? Buffer.from(content, 'utf-8')
      : Buffer.from(JSON.stringify(content, null, 2), 'utf-8');
    uploadStream.write(buf);
    uploadStream.end();
  });
}

/**
 * Get file content from GridFS as string.
 */
async function getFileContent(fileIdStr) {
  if (!db || !gridFSBucket) return null;
  try {
    const fileId = new ObjectId(fileIdStr);
    const files = await db.collection('crawled_files.files').find({ _id: fileId }).toArray();
    if (!files || files.length === 0) return null;

    const file = files[0];
    const chunks = [];
    return new Promise((resolve, reject) => {
      const downloadStream = gridFSBucket.openDownloadStream(fileId);
      downloadStream.on('data', chunk => chunks.push(chunk));
      downloadStream.on('end', () => resolve({
        content: Buffer.concat(chunks).toString('utf-8'),
        filename: file.filename,
        metadata: file.metadata,
      }));
      downloadStream.on('error', reject);
    });
  } catch (e) {
    return null;
  }
}

// ----------------- Task Operations -----------------

/**
 * Save or update a task and its crawled pages.
 * Each page's content is stored in GridFS, metadata in crawled_pages collection.
 */
async function saveTask(taskMeta, crawledPages = []) {
  if (!db) await connect();

  const taskId = taskMeta.task_id;
  const now = new Date().toISOString();

  // Separate task fields into update and insert sets
  const { created_at, ...taskUpdateFields } = taskMeta;
  const taskUpdateDoc = { ...taskUpdateFields, updated_at: now };
  const taskInsertDoc = { ...taskUpdateDoc, created_at: created_at || now };

  // Upsert task metadata
  await db.collection('tasks').updateOne(
    { task_id: taskId },
    { $set: taskUpdateDoc, $setOnInsert: { created_at: created_at || now } },
    { upsert: true }
  );

  // Save each page: upload content to GridFS, store metadata
  for (const page of crawledPages) {
    try {
      const fileId = page.content != null
        ? await saveFileToGridFS(page.url, page.content, page.format || taskMeta.format || 'markdown')
        : null;

      await db.collection('crawled_pages').updateOne(
        { task_id: taskId, url: page.url },
        {
          $set: {
            task_id: taskId,
            url: page.url,
            file_id: fileId,
            subfolder: page.subfolder || '',
            format: page.format || taskMeta.format || 'markdown',
            title: page.title || '',
            status: page.status || 'success',
            error: page.error || null,
            crawled_at: page.crawled_at || now,
            updated_at: now,
          },
        },
        { upsert: true }
      );
    } catch (e) {
      console.error(`Failed to save page ${page.url}:`, e.message);
    }
  }

  // Reload and return the saved task
  return getTask(taskId);
}

/**
 * Get all tasks (summary list for dashboard).
 * For single-page tasks, also fetches file_id from crawled_pages.
 * For sitemap tasks, fetches page count from crawled_pages.
 */
async function getAllTasks() {
  if (!db) await connect();
  const tasks = await db.collection('tasks')
    .find({}, { projection: { _id: 0 } })
    .sort({ created_at: -1 })
    .limit(100)
    .toArray();

  // Attach file_id (for single) and page count (for sitemap) from crawled_pages
  for (const task of tasks) {
    if (task.mode === 'single') {
      const page = await db.collection('crawled_pages').findOne(
        { task_id: task.task_id },
        { projection: { _id: 0, file_id: 1, saved_path: 1, title: 1 } }
      );
      if (page) {
        task.file_id = page.file_id || null;
        task.saved_path = page.saved_path || null;
        if (page.title) task.title = page.title;
      }
    } else {
      const count = await db.collection('crawled_pages').countDocuments({ task_id: task.task_id });
      task.total_crawled = count;
    }
  }

  return tasks;
}

/**
 * Get a single task with all its page metadata (no content).
 */
async function getTask(taskId) {
  if (!db) await connect();
  const task = await db.collection('tasks').findOne(
    { task_id: taskId },
    { projection: { _id: 0 } }
  );
  if (!task) return null;

  const pages = await db.collection('crawled_pages')
    .find({ task_id: taskId }, { projection: { _id: 0 } })
    .toArray();

  return { ...task, pages };
}

/**
 * Delete a task and all its associated pages.
 */
async function deleteTask(taskId) {
  if (!db) await connect();

  // Find all page file_ids for this task
  const pages = await db.collection('crawled_pages')
    .find({ task_id: taskId }, { projection: { file_id: 1 } })
    .toArray();

  // Delete files from GridFS
  for (const page of pages) {
    if (page.file_id) {
      try {
        await gridFSBucket.delete(new ObjectId(page.file_id));
      } catch (e) {
        // Ignore if already deleted
      }
    }
  }

  // Delete page metadata and task
  await db.collection('crawled_pages').deleteMany({ task_id: taskId });
  await db.collection('tasks').deleteOne({ task_id: taskId });
}

/**
 * Get all task IDs and titles (for frontend dropdown).
 */
async function getTaskSummaries() {
  if (!db) await connect();
  const tasks = await db.collection('tasks')
    .find({}, { projection: { _id: 0, task_id: 1, mode: 1, url: 1, title: 1, format: 1, total_crawled: 1, status: 1, created_at: 1 } })
    .sort({ created_at: -1 })
    .limit(200)
    .toArray();
  return tasks;
}

// ----------------- User Operations -----------------

/**
 * Create a new user (password must be pre-hashed by caller).
 * Returns the user document without password.
 */
async function createUser({ email, passwordHash, firstName, lastName }) {
  if (!db) await connect();
  const now = new Date().toISOString();
  await db.collection('users').insertOne({
    email: email.toLowerCase().trim(),
    passwordHash,
    firstName: firstName.trim(),
    lastName: lastName.trim(),
    created_at: now,
    updated_at: now,
  });
  return { email, firstName, lastName, created_at: now };
}

/**
 * Find a user by email. Returns user document WITHOUT passwordHash.
 */
async function getUserByEmail(email) {
  if (!db) await connect();
  const user = await db.collection('users').findOne(
    { email: email.toLowerCase().trim() },
    { projection: { _id: 0, passwordHash: 0 } }
  );
  return user;
}

/**
 * Find a user by email INCLUDING passwordHash (for login verification).
 */
async function getUserWithPassword(email) {
  if (!db) await connect();
  const user = await db.collection('users').findOne(
    { email: email.toLowerCase().trim() },
    { projection: { _id: 0 } }
  );
  return user;
}

module.exports = {
  connect,
  disconnect,
  isConnected,
  saveTask,
  getAllTasks,
  getTask,
  deleteTask,
  getTaskSummaries,
  saveFileToGridFS,
  getFileContent,
  // Auth
  createUser,
  getUserByEmail,
  getUserWithPassword,
};
