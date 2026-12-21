const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db/pool');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SALT_ROUNDS = 10;

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw createHttpError(500, 'JWT_SECRET is not configured');
  }
  return secret;
}

function signToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    },
    getJwtSecret(),
    { expiresIn: '7d' }
  );
}

function formatUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
  };
}

async function signup({ email, password, name }) {
  const normalizedName = typeof name === 'string' ? name.trim() : '';
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

  if (!normalizedName) {
    throw createHttpError(400, 'Name is required');
  }
  if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
    throw createHttpError(400, 'Valid email is required');
  }
  if (typeof password !== 'string' || password.length < 6) {
    throw createHttpError(400, 'Password must be at least 6 characters');
  }

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  try {
    // Role is hardcoded to 'fan' and never accepted from request input.
    const { rows } = await pool.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, 'fan')
       RETURNING id, email, name, role`,
      [normalizedName, normalizedEmail, passwordHash]
    );

    const user = formatUser(rows[0]);
    const token = signToken(user);
    return { token, user };
  } catch (err) {
    if (err.code === '23505') {
      throw createHttpError(409, 'Email is already registered');
    }
    throw err;
  }
}

async function login({ email, password }) {
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

  if (!normalizedEmail || typeof password !== 'string' || !password) {
    throw createHttpError(400, 'Email and password are required');
  }

  const { rows } = await pool.query(
    `SELECT id, email, name, role, password_hash
     FROM users
     WHERE email = $1`,
    [normalizedEmail]
  );

  if (rows.length === 0) {
    throw createHttpError(401, 'Invalid email or password');
  }

  const row = rows[0];
  const isValid = await bcrypt.compare(password, row.password_hash);
  if (!isValid) {
    throw createHttpError(401, 'Invalid email or password');
  }

  const user = formatUser(row);
  const token = signToken(user);
  return { token, user };
}

module.exports = {
  getJwtSecret,
  signToken,
  signup,
  login,
};
