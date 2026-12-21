const path = require('path');
const dotenv = require('dotenv');

// Load backend/.env if present, then fall back to repo root .env without overriding existing env vars.
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
