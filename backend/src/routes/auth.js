const express = require('express');
const { signup, login } = require('../services/authService');

const router = express.Router();

router.post('/signup', async (req, res, next) => {
  try {
    const { email, password, name } = req.body || {};
    const result = await signup({ email, password, name });
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    const result = await login({ email, password });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
