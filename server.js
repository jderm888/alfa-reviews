const express = require('express');
const Database = require('better-sqlite3');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// --- Database Setup ---
const db = new Database(path.join(__dirname, 'reviews.db'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS review_requests (
    id TEXT PRIMARY KEY,
    token TEXT UNIQUE NOT NULL,
    client_name TEXT NOT NULL,
    client_phone TEXT,
    client_email TEXT,
    policy_type TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    status TEXT DEFAULT 'pending'
  );

  CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id TEXT NOT NULL REFERENCES review_requests(id),
    stars INTEGER NOT NULL CHECK(stars >= 1 AND stars <= 5),
    comment TEXT,
    routed_to TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

// --- Middleware ---
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// --- Google Review URL (Megan can update this) ---
const GOOGLE_REVIEW_URL = process.env.GOOGLE_REVIEW_URL || 'https://g.page/r/CZRjQHqE3YGaEAg/review';

// ============================================================
// API ROUTES
// ============================================================

// Create a new review request (Megan sends this link to a client)
app.post('/api/send-review', (req, res) => {
  const { client_name, client_phone, client_email, policy_type } = req.body;
  if (!client_name) return res.status(400).json({ error: 'Client name is required' });

  const token = uuidv4();
  const id = uuidv4();

  db.prepare(`
    INSERT INTO review_requests (id, token, client_name, client_phone, client_email, policy_type)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, token, client_name, client_phone || null, client_email || null, policy_type || null);

  const reviewLink = `${req.protocol}://${req.get('host')}/review/${token}`;
  res.json({ success: true, link: reviewLink, token });
});

// Get the review page data
app.get('/api/review/:token', (req, res) => {
  const row = db.prepare(`
    SELECT * FROM review_requests WHERE token = ?
  `).get(req.params.token);

  if (!row) return res.status(404).json({ error: 'Review link not found' });
  if (row.status === 'completed') return res.json({ completed: true });

  res.json({ client_name: row.client_name, status: row.status });
});

// Submit a review
app.post('/api/review/:token', (req, res) => {
  const { stars, comment } = req.body;
  const starsNum = parseInt(stars, 10);
  if (!starsNum || starsNum < 1 || starsNum > 5) {
    return res.status(400).json({ error: 'Stars must be 1-5' });
  }

  const request = db.prepare('SELECT * FROM review_requests WHERE token = ?').get(req.params.token);
  if (!request) return res.status(404).json({ error: 'Review link not found' });
  if (request.status === 'completed') return res.status(400).json({ error: 'Review already submitted' });

  const routedTo = starsNum >= 4 ? 'google' : 'internal';

  db.prepare(`INSERT INTO reviews (request_id, stars, comment, routed_to) VALUES (?, ?, ?, ?)`)
    .run(request.id, starsNum, comment || null, routedTo);

  db.prepare(`UPDATE review_requests SET status = 'completed' WHERE id = ?`).run(request.id);

  if (routedTo === 'google') {
    res.json({ redirect: GOOGLE_REVIEW_URL, routed_to: 'google' });
  } else {
    res.json({ routed_to: 'internal', message: 'Thank you for your feedback!' });
  }
});

// Dashboard stats
app.get('/api/dashboard', (req, res) => {
  const total = db.prepare('SELECT COUNT(*) as count FROM review_requests').get().count;
  const pending = db.prepare("SELECT COUNT(*) as count FROM review_requests WHERE status = 'pending'").get().count;
  const completed = db.prepare("SELECT COUNT(*) as count FROM review_requests WHERE status = 'completed'").get().count;
  const avgStars = db.prepare('SELECT AVG(stars) as avg FROM reviews').get().avg || 0;
  const googleCount = db.prepare("SELECT COUNT(*) as count FROM reviews WHERE routed_to = 'google'").get().count;
  const internalCount = db.prepare("SELECT COUNT(*) as count FROM reviews WHERE routed_to = 'internal'").get().count;

  const starBreakdown = db.prepare(`
    SELECT stars, COUNT(*) as count FROM reviews GROUP BY stars ORDER BY stars DESC
  `).all();

  const recentReviews = db.prepare(`
    SELECT rr.client_name, rr.client_phone, rr.client_email, rr.policy_type, rr.created_at as sent_at,
           r.stars, r.comment, r.routed_to, r.created_at as reviewed_at
    FROM reviews r
    JOIN review_requests rr ON r.request_id = rr.id
    ORDER BY r.created_at DESC
    LIMIT 50
  `).all();

  const pendingRequests = db.prepare(`
    SELECT client_name, client_phone, client_email, policy_type, token, created_at
    FROM review_requests WHERE status = 'pending'
    ORDER BY created_at DESC
  `).all();

  // Add full link to pending requests
  pendingRequests.forEach(p => {
    p.link = `/review/${p.token}`;
    delete p.token;
  });

  res.json({
    stats: { total, pending, completed, avgStars: Math.round(avgStars * 10) / 10, googleCount, internalCount, starBreakdown },
    recentReviews,
    pendingRequests
  });
});

// Delete a review request
app.delete('/api/review-request/:id', (req, res) => {
  db.prepare('DELETE FROM reviews WHERE request_id = ?').run(req.params.id);
  db.prepare('DELETE FROM review_requests WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// --- Serve HTML pages ---
app.get('/review/:token', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'review.html'));
});

app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
});

app.get('/', (req, res) => {
  res.redirect('/dashboard');
});

app.listen(PORT, () => {
  console.log(`Alpha Reviews running at http://localhost:${PORT}`);
  console.log(`Dashboard: http://localhost:${PORT}/dashboard`);
});
