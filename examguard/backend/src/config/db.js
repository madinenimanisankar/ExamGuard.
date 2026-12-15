const mongoose = require('mongoose');
const env = require('./env');

async function connectDB() {
  mongoose.set('strictQuery', true);
  await mongoose.connect(env.mongoUrl, {
    dbName: env.dbName,
    maxPoolSize: parseInt(process.env.MONGO_MAX_POOL || '50', 10),
    minPoolSize: parseInt(process.env.MONGO_MIN_POOL || '5', 10),
    maxIdleTimeMS: 45000,
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 30000,
    family: 4,
    compressors: ['zlib'],
  });
  console.log(`[db] connected to "${mongoose.connection.name}"`);
}

module.exports = connectDB;
