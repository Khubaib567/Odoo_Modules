import pg from 'pg';
import dotenv from 'dotenv';

dotenv.config({ path: '../../.secrets/.env' });

const { Pool } = pg;

// console.log("DATABASE_URL: " , process.env.DATABASE_URL);
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Uncomment the line below if connecting to a cloud database (Neon, Supabase, etc.)
  // ssl: { rejectUnauthorized: false }
});

const result = await pool.query('SELECT NOW()');
console.log('Connected at:', result.rows[0].now);
