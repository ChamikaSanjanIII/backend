import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { generateSitemaps } from './generate_sitemap.js';
import { localizeDocumentImages, rewriteDocumentLinksFromLocal, listHostedImages, deleteHostedImages } from './imageHost.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 5000;

// Allowed Origins list
const ALLOWED_ORIGINS = [
  'https://cmoviez.com',
  'https://www.cmoviez.com',
  'http://cmoviez.com',
  'https://cmoviez.com',
  'https://www.cmoviez.com',
  'http://cmoviez.com',
  'https://dashboard.cmoviez.com',
  'http://dashboard.cmoviez.com',
  'http://localhost:3000',
  'http://localhost:3005',
  'http://localhost:5173',
  'http://localhost:5000'
];

// Middleware
app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps, server-to-server or cURL)
    if (!origin) return callback(null, true);

    const isExplicitAllowed = ALLOWED_ORIGINS.includes(origin) ||
      (process.env.CORS_ORIGIN && process.env.CORS_ORIGIN.split(',').includes(origin));

    // Allow specific testing IP (192.168.1.73) and localhost
    const isSpecificLocalIP = /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.1\.73)(:\d+)?$/.test(origin);

    if (isExplicitAllowed || isSpecificLocalIP) {
      callback(null, true);
    } else {
      callback(new Error('Blocked by CORS policy: Origin not allowed'));
    }
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// MongoDB Connection
mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/cmoviez')
  .then(() => {
    console.log('MongoDB connected successfully');
    // Generate sitemaps on startup to include all existing films
    generateSitemaps().catch(err => console.error('[Sitemap] Startup generation error:', err.message));
    // Ensure pre-computed catalog stats exist in DB on startup
    ensureCatalogStatsOnStartup().catch(err => console.error('[CatalogStats] Startup sync error:', err.message));
  })
  .catch(err => console.error('MongoDB connection error:', err));

// Database Schemas
const documentSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  title: String,
  slug: String,
  year: String,
  rating: String,
  type: { type: String, default: 'movie' },
  genres: mongoose.Schema.Types.Mixed,
  cast: mongoose.Schema.Types.Mixed,
  castWithPhotos: mongoose.Schema.Types.Mixed,
  directorsWithPhotos: mongoose.Schema.Types.Mixed,
  directorPhotos: mongoose.Schema.Types.Mixed,
  studios: mongoose.Schema.Types.Mixed,
  studioLogos: mongoose.Schema.Types.Mixed,
  description: String,
  poster: String,
  backdrop: String,
  logo: String,
  mobileHero: String,
  country: String,
  director: mongoose.Schema.Types.Mixed,
  watchOffline: String,
  audio: mongoose.Schema.Types.Mixed,
  subtitles: mongoose.Schema.Types.Mixed,
  thisShowIs: mongoose.Schema.Types.Mixed,
  downloadUrl: String,
  download_links: { type: mongoose.Schema.Types.Mixed, default: {} },
  burned_subtitle_links: { type: mongoose.Schema.Types.Mixed, default: {} },
  softcode_subtitle_links: { type: mongoose.Schema.Types.Mixed, default: {} },
  downloadUrl540p: String,
  downloadUrl720p: String,
  downloadUrl1080p: String,
  tmdbId: String,
  releaseDate: String,
  episodes: mongoose.Schema.Types.Mixed,
  seasons: mongoose.Schema.Types.Mixed,
  isFeaturedHome: { type: Boolean, default: false },
  isFeaturedMovies: { type: Boolean, default: false },
  isFeaturedTV: { type: Boolean, default: false },
  isFeaturedAnime: { type: Boolean, default: false },
  isTrending: { type: Boolean, default: false },
  trendingRank: { type: Number, default: 0 },
  isCompleted: { type: Boolean, default: false }
}, {
  timestamps: true,
  minimize: false,
  strict: false
});

// Create models for each collection
const Movie = mongoose.model('Movie', documentSchema, 'movies');
const TVShow = mongoose.model('TVShow', documentSchema, 'tvshows');
const Anime = mongoose.model('Anime', documentSchema, 'anime');
const Upcoming = mongoose.model('Upcoming', documentSchema, 'upcoming');

const modelsMap = {
  movies: Movie,
  tvshows: TVShow,
  anime: Anime,
  upcoming: Upcoming
};

// ── Movie Request Schema ───────────────────────────────────────────────────────
const movieRequestSchema = new mongoose.Schema({
  userId: { type: String, default: '', index: true },
  requesterName: { type: String, required: true },
  movieName: { type: String, required: true },
  type: { type: String, enum: ['movie', 'series', 'anime'], default: 'movie' },
  moreDetails: { type: String, default: '' },
  status: { type: String, enum: ['pending', 'complete', 'rejected'], default: 'pending' },
  adminNote: { type: String, default: '' }
}, {
  timestamps: true
});

const MovieRequest = mongoose.model('MovieRequest', movieRequestSchema, 'movie_requests');

// ── Contact Message Schema ─────────────────────────────────────────────────────
const contactMessageSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, trim: true },
  topic: { type: String, default: 'General Inquiry', trim: true },
  message: { type: String, required: true, trim: true },
  status: { type: String, enum: ['unread', 'read', 'replied'], default: 'unread' },
  adminNote: { type: String, default: '' }
}, {
  timestamps: true
});

const ContactMessage = mongoose.model('ContactMessage', contactMessageSchema, 'contact_messages');

// ── Site User Schema (Google Sign-In / Sign-Up) ────────────────────────────────
const userSchema = new mongoose.Schema({
  googleId: { type: String, required: true, unique: true, index: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  name: { type: String, default: '' },
  picture: { type: String, default: '' },
  watchlist: { type: [mongoose.Schema.Types.Mixed], default: [] },
  likedItems: { type: [mongoose.Schema.Types.Mixed], default: [] },
  watchHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  watchedEpisodes: { type: mongoose.Schema.Types.Mixed, default: {} },
  customLists: { type: [mongoose.Schema.Types.Mixed], default: [] },
  downloadHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  followedPeople: { type: [mongoose.Schema.Types.Mixed], default: [] },
  reminders: { type: [mongoose.Schema.Types.Mixed], default: [] },
  topFavorites: { type: [mongoose.Schema.Types.Mixed], default: [] },
  preferences: {
    type: mongoose.Schema.Types.Mixed,
    default: { defaultQuality: '1080p', subtitleType: 'softcoded' }
  },
  xp: { type: Number, default: 0 },
  lastLoginAt: { type: Date, default: Date.now }
}, {
  timestamps: true
});

const User = mongoose.model('User', userSchema, 'users');

// ── User Reviews (Comments & Ratings) Schema ───────────────────────────────────
const reviewSchema = new mongoose.Schema({
  mediaId: { type: String, required: true, index: true },
  userId: { type: String, required: true, index: true },
  userName: { type: String, default: 'User' },
  userPicture: { type: String, default: '' },
  rating: { type: Number, min: 1, max: 5, default: null },
  comment: { type: String, default: '', trim: true, maxlength: 1000 },
  helpfulBy: { type: [String], default: [] },
  adminReply: { type: String, default: '', trim: true, maxlength: 1000 },
  adminRepliedAt: { type: Date, default: null }
}, {
  timestamps: true
});
reviewSchema.index({ mediaId: 1, userId: 1 }, { unique: true });

const Review = mongoose.model('Review', reviewSchema, 'reviews');

const USER_TOKEN_SECRET = process.env.USER_JWT_SECRET || process.env.ADMIN_TOKEN || 'cmoviez-user-secret-key';

function signUserToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30; // 30 days
  const body = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = crypto
    .createHmac('sha256', USER_TOKEN_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyUserToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', USER_TOKEN_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  if (sig !== expected) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (parsed.exp && parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

// ── Pre-computed Catalog Stats Schema (saved in MongoDB to avoid full-DB reads for counts) ──
const catalogStatsSchema = new mongoose.Schema({
  _id: { type: String, default: 'global' },
  totalTitles: { type: Number, default: 0 },
  categories: { type: mongoose.Schema.Types.Mixed, default: {} },
  languages: { type: mongoose.Schema.Types.Mixed, default: {} },
  genres: { type: mongoose.Schema.Types.Mixed, default: {} },
  years: { type: mongoose.Schema.Types.Mixed, default: {} },
  updatedAt: { type: Date, default: Date.now }
}, {
  minimize: false,
  strict: false
});

const CatalogStats = mongoose.model('CatalogStats', catalogStatsSchema, 'catalog_stats');

function parseGenresForStats(rawGenres, rawGenre) {
  const val = rawGenres ?? rawGenre;
  if (!val) return [];
  let arr = [];
  if (Array.isArray(val)) {
    arr = val.map(String);
  } else if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try { arr = JSON.parse(trimmed).map(String); } catch { arr = trimmed.split(','); }
    } else {
      arr = trimmed.split(',');
    }
  } else {
    arr = [String(val)];
  }
  return arr
    .map(g => g.trim())
    .filter(Boolean)
    .map(g => {
      const lower = g.toLowerCase();
      if (lower === 'sci-fi' || lower === 'sci fi') return 'Science Fiction';
      return g;
    });
}

function getItemTypeForStats(doc, sourceCol, parsedGenres) {
  if (
    sourceCol === 'anime' ||
    doc.type === 'anime' ||
    doc.isAnime ||
    parsedGenres.some(g => g.toLowerCase() === 'animation')
  ) {
    return 'anime';
  }
  if (
    sourceCol === 'tvshows' ||
    doc.type === 'tv' ||
    doc.type === 'tvshow' ||
    (Array.isArray(doc.seasons) && doc.seasons.length > 0)
  ) {
    return 'tv';
  }
  return 'movie';
}

let catalogStatsRebuildTimer = null;
let catalogStatsRebuilding = false;

async function rebuildCatalogStats() {
  if (catalogStatsRebuilding) return null;
  catalogStatsRebuilding = true;
  try {
    const projection = {
      id: 1, slug: 1, title: 1, genres: 1, genre: 1, year: 1,
      rating: 1, poster: 1, posterUrl: 1, image: 1, type: 1,
      isAnime: 1, seasons: 1, language: 1, audio: 1
    };

    const [moviesDocs, tvDocs, animeDocs, upcomingCount] = await Promise.all([
      Movie.find({}, projection).lean(),
      TVShow.find({}, projection).lean(),
      Anime.find({}, projection).lean(),
      Upcoming.countDocuments({})
    ]);

    // Deduplicate across movies, tvshows, anime by id (matching frontend allMovies)
    const uniqueMap = new Map();
    const tagAndAdd = (docs, source) => {
      for (const d of docs) {
        const key = String(d.id || d._id || '');
        if (!key) continue;
        uniqueMap.set(key, { ...d, _source: source });
      }
    };
    tagAndAdd(moviesDocs, 'movies');
    tagAndAdd(tvDocs, 'tvshows');
    tagAndAdd(animeDocs, 'anime');

    const allDocs = Array.from(uniqueMap.values());

    const categories = {
      'recently-added': Math.min(allDocs.length, 20),
      movies: moviesDocs.length,
      'tv-shows': tvDocs.length,
      anime: animeDocs.length,
      upcoming: upcomingCount
    };

    const languages = {};
    const genreBuckets = {};
    const years = {};

    for (const doc of allDocs) {
      const parsedGenres = parseGenresForStats(doc.genres, doc.genre);
      const itemType = getItemTypeForStats(doc, doc._source, parsedGenres);
      const poster = doc.poster || doc.posterUrl || doc.image || '';
      const numericRating = parseFloat(doc.rating);
      const hasValidRating = !Number.isNaN(numericRating) && numericRating > 0;

      // Language counts
      const langParts = new Set();
      if (doc.language) {
        String(doc.language).toLowerCase().split(/[,/|]+/).forEach(p => {
          const t = p.trim();
          if (t) langParts.add(t);
        });
      }
      if (doc.audio) {
        const audioStr = Array.isArray(doc.audio) ? doc.audio.join(',') : String(doc.audio);
        audioStr.toLowerCase().split(/[,/|]+/).forEach(p => {
          const t = p.trim();
          if (t) langParts.add(t);
        });
      }
      for (const lp of langParts) {
        languages[lp] = (languages[lp] || 0) + 1;
      }

      // Genre counts + rating + poster candidates
      const seenDocGenres = new Set();
      for (const g of parsedGenres) {
        const key = g.toLowerCase();
        if (seenDocGenres.has(key)) continue;
        seenDocGenres.add(key);

        if (!genreBuckets[key]) {
          genreBuckets[key] = {
            name: g,
            count: 0,
            movie: 0,
            tv: 0,
            anime: 0,
            ratingSum: 0,
            ratingCount: 0,
            posterCandidates: []
          };
        }
        const b = genreBuckets[key];
        b.count += 1;
        b[itemType] = (b[itemType] || 0) + 1;
        if (hasValidRating) {
          b.ratingSum += numericRating;
          b.ratingCount += 1;
        }
        if (poster) {
          b.posterCandidates.push({
            id: doc.id || doc.slug || String(doc._id || ''),
            title: doc.title || g,
            poster,
            rating: hasValidRating ? numericRating : 0
          });
        }
      }

      // Year counts
      if (doc.year) {
        const yKey = String(doc.year).trim();
        if (yKey) {
          if (!years[yKey]) {
            years[yKey] = { count: 0, movie: 0, tv: 0, anime: 0 };
          }
          years[yKey].count += 1;
          years[yKey][itemType] = (years[yKey][itemType] || 0) + 1;
        }
      }
    }

    // Finalize genres with avgRating and top 4 distinct posters
    const genres = {};
    for (const [key, b] of Object.entries(genreBuckets)) {
      b.posterCandidates.sort((a, c) => c.rating - a.rating);
      const posters = [];
      const seenPosters = new Set();
      for (const cand of b.posterCandidates) {
        if (posters.length >= 4) break;
        if (!seenPosters.has(cand.poster)) {
          seenPosters.add(cand.poster);
          posters.push({ id: cand.id, title: cand.title, poster: cand.poster });
        }
      }
      genres[key] = {
        name: b.name,
        count: b.count,
        movie: b.movie,
        tv: b.tv,
        anime: b.anime,
        avgRating: b.ratingCount > 0 ? (b.ratingSum / b.ratingCount).toFixed(1) : null,
        posters
      };
    }

    const payload = {
      _id: 'global',
      totalTitles: allDocs.length,
      categories,
      languages,
      genres,
      years,
      updatedAt: new Date()
    };

    await CatalogStats.findByIdAndUpdate('global', payload, { upsert: true, new: true });
    console.log(`[CatalogStats] Rebuilt stats: ${allDocs.length} titles, ${Object.keys(genres).length} genres, ${Object.keys(years).length} years`);
    return payload;
  } catch (err) {
    console.error('[CatalogStats] Rebuild error:', err.message);
    return null;
  } finally {
    catalogStatsRebuilding = false;
  }
}

function scheduleCatalogStatsRebuild(delayMs = 1500) {
  if (catalogStatsRebuildTimer) clearTimeout(catalogStatsRebuildTimer);
  catalogStatsRebuildTimer = setTimeout(() => {
    catalogStatsRebuildTimer = null;
    rebuildCatalogStats();
  }, delayMs);
}

async function ensureCatalogStatsOnStartup() {
  const existing = await CatalogStats.findById('global').lean();
  if (!existing) {
    await rebuildCatalogStats();
  }
}

// Formatting helper to match the exact schema expected by client apps
function formatDocument(doc) {
  if (!doc) return null;
  const obj = doc.toObject ? doc.toObject() : doc;

  // Access the custom 'id' field directly from the Mongoose document to bypass the virtual 'id' getter conflict
  let id = '';
  if (doc.get && typeof doc.get === 'function') {
    id = doc.get('id');
  }
  if (!id) {
    id = obj.id || (obj._id ? obj._id.toString() : '');
  }

  const createdAt = obj.createdAt ? obj.createdAt.toISOString() : new Date().toISOString();
  const updatedAt = obj.updatedAt ? obj.updatedAt.toISOString() : new Date().toISOString();

  return {
    ...obj,
    _id: undefined,
    __v: undefined,
    id,
    $id: id,
    createdAt,
    updatedAt,
    $createdAt: createdAt,
    $updatedAt: updatedAt
  };
}

// ── Auth Helpers ───────────────────────────────────────────────────────────────

function verifyAuth(req) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.replace('Bearer ', '');
  return token === (process.env.ADMIN_TOKEN || 'secret-admin-token-123');
}

// ── OG Bot Helpers ─────────────────────────────────────────────────────────────

const BOT_USER_AGENTS = [
  'facebookexternalhit', 'Facebot', 'Twitterbot', 'WhatsApp',
  'TelegramBot', 'LinkedInBot', 'Slackbot', 'Discordbot',
  'Pinterest', 'Viber', 'Googlebot', 'Google-Inspection-Tool', 'Google', 'bingbot', 'Applebot',
];

function isBot(userAgent) {
  if (!userAgent) return false;
  const ua = userAgent.toLowerCase();
  return BOT_USER_AGENTS.some(bot => ua.includes(bot.toLowerCase()));
}

async function findMovieBySlug(slug) {
  const cleanSlug = slug
    .split('/')[0]
    .split('?')[0]
    .replace('-with-sinhala-subtitles', '')
    .replace('-sinhala-subtitles', '')
    .replace('-sinhala-sub', '');

  const collections = [Movie, TVShow, Anime, Upcoming];
  for (const Model of collections) {
    const doc = await Model.findOne({
      $or: [
        { slug: slug },
        { slug: cleanSlug },
        { id: slug },
        { id: cleanSlug }
      ]
    });
    if (doc) return doc;
  }
  return null;
}

function getRequestUrl(req) {
  const host = req.get('host') || 'cmoviez.com';
  return `https://${host}${req.originalUrl}`;
}

function generateBotHTML(movie, requestUrl) {
  const isTV = movie.type === 'tv' || movie.type === 'tvshow';
  const schemaType = isTV ? 'TVSeries' : 'Movie';
  const title = `${movie.title} with Sinhala Subtitles | ${movie.title} සිංහල උපසිරැසි සමඟ | CMoviez`;
  const description = movie.description
    ? movie.description.substring(0, 160)
    : `Download ${movie.title} with Sinhala Subtitles for free on CMoviez. High quality movie downloads.`;
  const poster = movie.poster || movie.backdrop || '';
  const year = movie.year || '';

  const schema = {
    "@context": "https://schema.org",
    "@type": schemaType,
    "name": `${movie.title} with Sinhala Subtitles`,
    "alternateName": movie.title,
    "description": description,
    "image": poster,
    "url": requestUrl,
    ...(year ? { "datePublished": String(year) } : {})
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="${requestUrl}">

  <meta property="og:type" content="${isTV ? 'video.tv_show' : 'video.movie'}">
  <meta property="og:url" content="${requestUrl}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:image" content="${poster}">
  <meta property="og:site_name" content="CMoviez">

  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">
  <meta name="twitter:image" content="${poster}">

  <script type="application/ld+json">${JSON.stringify(schema)}</script>
</head>
<body>
  <h1>${movie.title} (${year}) with Sinhala Subtitles</h1>
  <p>${description}</p>
  <img src="${poster}" alt="${movie.title}">
  <a href="${requestUrl}">Watch on CMoviez</a>
</body>
</html>`;
}

function generateEpisodeBotHTML(movie, seasonNum, episodeNum, requestUrl) {
  const title = `${movie.title} Season ${seasonNum} Episode ${episodeNum} with Sinhala Subtitles | CMoviez`;
  const description = `Download ${movie.title} Season ${seasonNum} Episode ${episodeNum} with Sinhala Subtitles for free on CMoviez. High quality episode downloads.`;
  const poster = movie.backdrop || movie.poster || '';

  const schema = {
    "@context": "https://schema.org",
    "@type": "TVEpisode",
    "name": `${movie.title} S${seasonNum}E${episodeNum}`,
    "description": description,
    "image": poster,
    "url": requestUrl
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="${requestUrl}">

  <meta property="og:type" content="video.episode">
  <meta property="og:url" content="${requestUrl}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:image" content="${poster}">
  <meta property="og:site_name" content="CMoviez">

  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">
  <meta name="twitter:image" content="${poster}">

  <script type="application/ld+json">${JSON.stringify(schema)}</script>
</head>
<body>
  <h1>${movie.title} Season ${seasonNum} Episode ${episodeNum}</h1>
  <p>${description}</p>
  <img src="${poster}" alt="${movie.title}">
  <a href="${requestUrl}">Watch on CMoviez</a>
</body>
</html>`;
}

// ── REST API Routes ────────────────────────────────────────────────────────────

// Robots.txt — Serve real robots.txt with allowed media & sitemap index
app.get('/robots.txt', (req, res) => {
  const distRobots = path.join(__dirname, '../film/dist/robots.txt');
  const publicRobots = path.join(__dirname, '../film/public/robots.txt');
  res.sendFile(distRobots, (err) => {
    if (err) {
      res.sendFile(publicRobots, (err2) => {
        if (err2) {
          res.type('text/plain').send("User-agent: *\nAllow: /\n\nSitemap: https://cmoviez.com/sitemap.xml");
        }
      });
    }
  });
});

// Root API path health check & status
app.get('/api', (req, res) => {
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.json({
    status: 'online',
    message: 'CMovieZ API Server is running',
    version: '1.0.0'
  });
});

// Public Pre-computed Catalog Stats (single lightweight DB read — avoids scanning all collections)
app.get('/api/catalog-stats', async (req, res) => {
  try {
    let stats = await CatalogStats.findById('global').lean();
    if (!stats) {
      stats = await rebuildCatalogStats();
    }
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    return res.json(stats || {
      totalTitles: 0,
      categories: {},
      languages: {},
      genres: {},
      years: {}
    });
  } catch (error) {
    console.error('[CatalogStats] Fetch error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Admin-triggered manual rebuild of catalog stats
app.post('/api/catalog-stats/rebuild', async (req, res) => {
  if (!verifyAuth(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const stats = await rebuildCatalogStats();
    return res.json({ success: true, stats });
  } catch (error) {
    console.error('[CatalogStats] Manual rebuild error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Public Google Sign-In / Sign-Up (verifies Google ID token, auto-registers or logs in)
app.post('/api/auth/google', async (req, res) => {
  try {
    const { credential } = req.body || {};
    if (!credential || typeof credential !== 'string') {
      return res.status(400).json({ error: 'Missing Google credential token.' });
    }

    const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    if (!verifyRes.ok) {
      return res.status(401).json({ error: 'Invalid or expired Google token.' });
    }
    const payload = await verifyRes.json();

    const expectedClientId = process.env.GOOGLE_CLIENT_ID;
    if (expectedClientId && payload.aud !== expectedClientId) {
      return res.status(401).json({ error: 'Google token audience mismatch.' });
    }

    if (payload.email_verified !== 'true' && payload.email_verified !== true) {
      return res.status(401).json({ error: 'Google email is not verified.' });
    }

    const googleId = String(payload.sub || '');
    const email = String(payload.email || '').toLowerCase().trim();
    const name = String(payload.name || email.split('@')[0] || 'User').trim();
    const picture = String(payload.picture || '').trim();

    if (!googleId || !email) {
      return res.status(400).json({ error: 'Incomplete Google profile data.' });
    }

    let user = await User.findOne({ $or: [{ googleId }, { email }] });
    let isNewUser = false;

    if (!user) {
      isNewUser = true;
      user = await User.create({
        googleId,
        email,
        name,
        picture,
        lastLoginAt: new Date()
      });
    } else {
      user.googleId = googleId;
      user.name = name || user.name;
      user.picture = picture || user.picture;
      user.lastLoginAt = new Date();
      await user.save();
    }

    const token = signUserToken({
      uid: user._id.toString(),
      email: user.email
    });

    return res.json({
      success: true,
      isNewUser,
      token,
      user: {
        id: user._id.toString(),
        email: user.email,
        name: user.name,
        picture: user.picture,
        createdAt: user.createdAt
      }
    });
  } catch (error) {
    console.error('[GoogleAuth] Error:', error);
    return res.status(500).json({ error: 'Authentication failed. Please try again.' });
  }
});

// Get currently signed-in site user
app.get('/api/auth/me', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const decoded = verifyUserToken(token);
    if (!decoded?.uid) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const user = await User.findById(decoded.uid).lean();
    if (!user) {
      return res.status(401).json({ error: 'User not found' });
    }
    return res.json({
      user: {
        id: user._id.toString(),
        email: user.email,
        name: user.name,
        picture: user.picture,
        createdAt: user.createdAt
      }
    });
  } catch (error) {
    console.error('[AuthMe] Error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Get currently signed-in site user's activity (ratings & comments with media metadata)
app.get('/api/auth/me/activity', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const decoded = verifyUserToken(token);
    if (!decoded?.uid) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const reviews = await Review.find({ userId: decoded.uid }).sort({ updatedAt: -1 }).limit(200).lean();
    const mediaIds = Array.from(new Set(reviews.map(r => r.mediaId).filter(Boolean)));

    const mediaMap = {};
    if (mediaIds.length > 0) {
      const projection = { id: 1, slug: 1, title: 1, poster: 1, posterUrl: 1, year: 1, type: 1 };
      const query = { $or: [{ slug: { $in: mediaIds } }, { id: { $in: mediaIds } }] };
      const [movies, tvshows, anime] = await Promise.all([
        Movie.find(query, projection).lean(),
        TVShow.find(query, projection).lean(),
        Anime.find(query, projection).lean()
      ]);
      for (const doc of [...movies, ...tvshows, ...anime]) {
        const info = {
          id: doc.id || String(doc._id || ''),
          slug: doc.slug || doc.id || String(doc._id || ''),
          title: doc.title || 'Untitled',
          poster: doc.poster || doc.posterUrl || '',
          year: doc.year || '',
          type: doc.type || 'movie'
        };
        if (doc.slug) mediaMap[doc.slug] = info;
        if (doc.id) mediaMap[doc.id] = info;
      }
    }

    const enriched = reviews.map(r => ({
      ...r,
      media: mediaMap[r.mediaId] || { slug: r.mediaId, title: r.mediaId, poster: '', year: '' }
    }));

    const ratings = enriched.filter(r => typeof r.rating === 'number' && r.rating >= 1 && r.rating <= 5);
    const comments = enriched.filter(r => r.comment && r.comment.trim().length > 0);
    const userDoc = await User.findById(decoded.uid, { watchlist: 1, likedItems: 1 }).lean();

    return res.json({
      ratings,
      comments,
      allReviews: enriched,
      watchlist: Array.isArray(userDoc?.watchlist) ? userDoc.watchlist : [],
      likedItems: Array.isArray(userDoc?.likedItems) ? userDoc.likedItems : []
    });
  } catch (error) {
    console.error('[AuthMeActivity] Error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Toggle item in authenticated user's Watchlist (saved in MongoDB)
app.post('/api/auth/me/watchlist', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const decoded = verifyUserToken(token);
    if (!decoded?.uid) {
      return res.status(401).json({ error: 'Please sign in to manage your watchlist.' });
    }

    const item = req.body?.item;
    const itemId = String(item?.id || item?.slug || '').trim();
    if (!itemId) return res.status(400).json({ error: 'Invalid item' });

    const user = await User.findById(decoded.uid);
    if (!user) return res.status(401).json({ error: 'User not found' });

    const list = Array.isArray(user.watchlist) ? user.watchlist : [];
    const existsIdx = list.findIndex(x => String(x?.id || x?.slug) === itemId);
    let added = false;

    if (existsIdx >= 0) {
      list.splice(existsIdx, 1);
      added = false;
    } else {
      list.unshift({
        id: itemId,
        slug: item.slug || itemId,
        title: item.title || 'Untitled',
        poster: item.poster || '',
        year: item.year || '',
        type: item.type || 'movie',
        addedAt: Date.now()
      });
      added = true;
    }

    user.watchlist = list.slice(0, 300);
    user.markModified('watchlist');
    await user.save();

    return res.json({ success: true, added, watchlist: user.watchlist });
  } catch (error) {
    console.error('[WatchlistToggle] Error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Toggle item in authenticated user's Liked list (saved in MongoDB)
app.post('/api/auth/me/likes', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const decoded = verifyUserToken(token);
    if (!decoded?.uid) {
      return res.status(401).json({ error: 'Please sign in to like titles.' });
    }

    const item = req.body?.item;
    const itemId = String(item?.id || item?.slug || '').trim();
    if (!itemId) return res.status(400).json({ error: 'Invalid item' });

    const user = await User.findById(decoded.uid);
    if (!user) return res.status(401).json({ error: 'User not found' });

    const list = Array.isArray(user.likedItems) ? user.likedItems : [];
    const existsIdx = list.findIndex(x => String(x?.id || x?.slug) === itemId);
    let liked = false;

    if (existsIdx >= 0) {
      list.splice(existsIdx, 1);
      liked = false;
    } else {
      list.unshift({
        id: itemId,
        slug: item.slug || itemId,
        title: item.title || 'Untitled',
        poster: item.poster || '',
        year: item.year || '',
        type: item.type || 'movie',
        likedAt: Date.now()
      });
      liked = true;
    }

    user.likedItems = list.slice(0, 300);
    user.markModified('likedItems');
    await user.save();

    // Atomically update the movie/series/anime document's likes count (100% server-enforced 1 like per user)
    let updatedLikes = null;
    const table = req.body?.table;
    const Model = modelsMap[table];
    if (Model) {
      let targetDoc = await Model.findOne({ id: itemId }, { _id: 1, likes: 1 });
      if (!targetDoc && mongoose.Types.ObjectId.isValid(itemId)) {
        targetDoc = await Model.findOne({ _id: itemId }, { _id: 1, likes: 1 });
      }
      if (targetDoc) {
        const currentLikes = Math.max(0, Number(targetDoc.likes) || 0);
        updatedLikes = Math.max(0, currentLikes + (liked ? 1 : -1));
        await Model.collection.updateOne({ _id: targetDoc._id }, { $set: { likes: updatedLikes } });
      }
    }

    return res.json({ success: true, liked, likes: updatedLikes, likedItems: user.likedItems });
  } catch (error) {
    console.error('[LikesToggle] Error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Helper: compute XP & Level info from user data + reviews
function computeUserXpAndLevel(userDoc, reviewsCount = 0, helpfulReceived = 0) {
  const watchedCount = Array.isArray(userDoc?.watchHistory) ? userDoc.watchHistory.length : 0;
  const epMap = userDoc?.watchedEpisodes && typeof userDoc.watchedEpisodes === 'object' ? userDoc.watchedEpisodes : {};
  const epCount = Object.values(epMap).reduce((sum, arr) => sum + (Array.isArray(arr) ? arr.length : 0), 0);
  const likesCount = Array.isArray(userDoc?.likedItems) ? userDoc.likedItems.length : 0;
  const watchlistCount = Array.isArray(userDoc?.watchlist) ? userDoc.watchlist.length : 0;

  const xp = Math.max(
    Number(userDoc?.xp) || 0,
    watchedCount * 15 + epCount * 10 + reviewsCount * 25 + likesCount * 5 + watchlistCount * 5 + helpfulReceived * 10
  );

  const levels = [
    { name: 'Bronze Viewer', min: 0, max: 100, color: '#cd7f32' },
    { name: 'Silver Fan', min: 100, max: 300, color: '#cbd5e1' },
    { name: 'Gold Cinephile', min: 300, max: 700, color: '#C5A059' },
    { name: 'Platinum Critic', min: 700, max: 1500, color: '#38bdf8' },
    { name: 'VIP Cinephile', min: 1500, max: 5000, color: '#f43f5e' }
  ];

  let current = levels[0];
  for (const lvl of levels) {
    if (xp >= lvl.min) current = lvl;
  }
  const span = Math.max(1, current.max - current.min);
  const progressPct = Math.min(100, Math.round(((xp - current.min) / span) * 100));

  return { xp, level: current.name, levelColor: current.color, nextLevelXp: current.max, progressPct };
}

// Helper: auth user from Bearer token
function getAuthUid(req) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const decoded = verifyUserToken(token);
  return decoded?.uid || null;
}

// Full Profile Bundle (1 lightweight call for all 15 profile features)
app.get('/api/auth/me/profile-full', async (req, res) => {
  try {
    const uid = getAuthUid(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });

    const [userDoc, reviews, userRequests, topReviewsAgg] = await Promise.all([
      User.findById(uid).lean(),
      Review.find({ userId: uid }).sort({ updatedAt: -1 }).limit(200).lean(),
      MovieRequest.find({ userId: uid }).sort({ createdAt: -1 }).limit(50).lean(),
      Review.aggregate([
        {
          $group: {
            _id: '$userId',
            userName: { $first: '$userName' },
            userPicture: { $first: '$userPicture' },
            reviewCount: { $sum: 1 },
            helpfulCount: { $sum: { $size: { $ifNull: ['$helpfulBy', []] } } }
          }
        },
        { $sort: { helpfulCount: -1, reviewCount: -1 } },
        { $limit: 10 }
      ])
    ]);

    if (!userDoc) return res.status(401).json({ error: 'User not found' });

    const mediaIds = Array.from(new Set(reviews.map(r => r.mediaId).filter(Boolean)));
    const mediaMap = {};
    if (mediaIds.length > 0) {
      const projection = { id: 1, slug: 1, title: 1, poster: 1, posterUrl: 1, year: 1, type: 1, genres: 1 };
      const query = { $or: [{ slug: { $in: mediaIds } }, { id: { $in: mediaIds } }] };
      const [movies, tvshows, anime] = await Promise.all([
        Movie.find(query, projection).lean(),
        TVShow.find(query, projection).lean(),
        Anime.find(query, projection).lean()
      ]);
      for (const doc of [...movies, ...tvshows, ...anime]) {
        const info = {
          id: doc.id || String(doc._id || ''),
          slug: doc.slug || doc.id || String(doc._id || ''),
          title: doc.title || 'Untitled',
          poster: doc.poster || doc.posterUrl || '',
          year: doc.year || '',
          type: doc.type || 'movie',
          genres: doc.genres || []
        };
        if (doc.slug) mediaMap[doc.slug] = info;
        if (doc.id) mediaMap[doc.id] = info;
      }
    }

    const enrichedReviews = reviews.map(r => ({
      ...r,
      media: mediaMap[r.mediaId] || { slug: r.mediaId, title: r.mediaId, poster: '', year: '' }
    }));

    const helpfulReceived = reviews.reduce((sum, r) => sum + (Array.isArray(r.helpfulBy) ? r.helpfulBy.length : 0), 0);
    const gamification = computeUserXpAndLevel(userDoc, reviews.length, helpfulReceived);

    // Personal notifications: admin replies to user's comments + completed requests
    const notifications = [];
    for (const r of enrichedReviews) {
      if (r.adminReply && r.adminReply.trim()) {
        notifications.push({
          id: `reply-${r._id}`,
          type: 'reply',
          title: `CMovieZ Team replied to your comment on ${r.media?.title || r.mediaId}`,
          message: r.adminReply,
          href: `/watch/${r.media?.slug || r.mediaId}`,
          createdAt: r.adminRepliedAt || r.updatedAt
        });
      }
    }
    for (const reqItem of userRequests) {
      if (reqItem.status === 'complete' || reqItem.status === 'rejected') {
        notifications.push({
          id: `req-${reqItem._id}`,
          type: 'request',
          title: `Request "${reqItem.movieName}" is ${reqItem.status}`,
          message: reqItem.adminNote || (reqItem.status === 'complete' ? 'Your requested title is now available!' : 'Request was declined.'),
          href: '/request',
          createdAt: reqItem.updatedAt || reqItem.createdAt
        });
      }
    }
    notifications.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    return res.json({
      watchlist: Array.isArray(userDoc.watchlist) ? userDoc.watchlist : [],
      likedItems: Array.isArray(userDoc.likedItems) ? userDoc.likedItems : [],
      watchHistory: Array.isArray(userDoc.watchHistory) ? userDoc.watchHistory : [],
      watchedEpisodes: userDoc.watchedEpisodes && typeof userDoc.watchedEpisodes === 'object' ? userDoc.watchedEpisodes : {},
      customLists: Array.isArray(userDoc.customLists) ? userDoc.customLists : [],
      downloadHistory: Array.isArray(userDoc.downloadHistory) ? userDoc.downloadHistory : [],
      followedPeople: Array.isArray(userDoc.followedPeople) ? userDoc.followedPeople : [],
      reminders: Array.isArray(userDoc.reminders) ? userDoc.reminders : [],
      topFavorites: Array.isArray(userDoc.topFavorites) ? userDoc.topFavorites : [],
      preferences: userDoc.preferences || { defaultQuality: '1080p', subtitleType: 'softcoded' },
      allReviews: enrichedReviews,
      requests: userRequests,
      notifications,
      gamification,
      leaderboard: topReviewsAgg || []
    });
  } catch (error) {
    console.error('[ProfileFull] Error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// #1 & #13: Log Watch History / Continue Watching
app.post('/api/auth/me/watch-history', async (req, res) => {
  try {
    const uid = getAuthUid(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });
    const item = req.body?.item;
    const itemId = String(item?.id || item?.slug || '').trim();
    if (!itemId) return res.status(400).json({ error: 'Invalid item' });

    const user = await User.findById(uid);
    if (!user) return res.status(401).json({ error: 'User not found' });

    const list = Array.isArray(user.watchHistory) ? user.watchHistory : [];
    const filtered = list.filter(x => String(x?.id || x?.slug) !== itemId);
    filtered.unshift({
      id: itemId,
      slug: item.slug || itemId,
      title: item.title || 'Untitled',
      poster: item.poster || '',
      year: item.year || '',
      type: item.type || 'movie',
      genres: item.genres || [],
      progress: Math.min(100, Math.max(0, Number(item.progress) || 25)),
      season: item.season || null,
      episode: item.episode || null,
      watchedAt: Date.now()
    });
    user.watchHistory = filtered.slice(0, 150);
    user.markModified('watchHistory');
    await user.save();
    return res.json({ success: true, watchHistory: user.watchHistory });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// #2: Toggle Watched Episode
app.post('/api/auth/me/watched-episodes', async (req, res) => {
  try {
    const uid = getAuthUid(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });
    const { seriesId, episodeKey, seriesTitle, poster, slug } = req.body || {};
    if (!seriesId || !episodeKey) return res.status(400).json({ error: 'seriesId and episodeKey required' });

    const user = await User.findById(uid);
    if (!user) return res.status(401).json({ error: 'User not found' });

    const map = user.watchedEpisodes && typeof user.watchedEpisodes === 'object' ? { ...user.watchedEpisodes } : {};
    const entry = Array.isArray(map[seriesId]) ? { title: seriesTitle || seriesId, poster: poster || '', slug: slug || seriesId, episodes: map[seriesId] }
      : (map[seriesId] && Array.isArray(map[seriesId].episodes) ? { ...map[seriesId] } : { title: seriesTitle || seriesId, poster: poster || '', slug: slug || seriesId, episodes: [] });

    const idx = entry.episodes.indexOf(episodeKey);
    let watched = false;
    if (idx >= 0) {
      entry.episodes.splice(idx, 1);
      watched = false;
    } else {
      entry.episodes.push(episodeKey);
      watched = true;
    }
    entry.updatedAt = Date.now();
    if (seriesTitle) entry.title = seriesTitle;
    if (poster) entry.poster = poster;
    if (slug) entry.slug = slug;

    map[seriesId] = entry;
    user.watchedEpisodes = map;
    user.markModified('watchedEpisodes');
    await user.save();
    return res.json({ success: true, watched, watchedEpisodes: user.watchedEpisodes });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// #3: Custom Lists (Create / Delete / Toggle Item)
app.post('/api/auth/me/custom-lists', async (req, res) => {
  try {
    const uid = getAuthUid(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });
    const name = String(req.body?.name || '').trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: 'List name is required' });

    const user = await User.findById(uid);
    if (!user) return res.status(401).json({ error: 'User not found' });

    const lists = Array.isArray(user.customLists) ? user.customLists : [];
    const newList = {
      id: `list_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      description: String(req.body?.description || '').trim().slice(0, 200),
      items: [],
      createdAt: Date.now()
    };
    lists.unshift(newList);
    user.customLists = lists.slice(0, 30);
    user.markModified('customLists');
    await user.save();
    return res.json({ success: true, list: newList, customLists: user.customLists });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.post('/api/auth/me/custom-lists/:listId/items', async (req, res) => {
  try {
    const uid = getAuthUid(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });
    const item = req.body?.item;
    const itemId = String(item?.id || item?.slug || '').trim();
    if (!itemId) return res.status(400).json({ error: 'Invalid item' });

    const user = await User.findById(uid);
    if (!user) return res.status(401).json({ error: 'User not found' });

    const lists = Array.isArray(user.customLists) ? user.customLists : [];
    const target = lists.find(l => l.id === req.params.listId);
    if (!target) return res.status(404).json({ error: 'List not found' });

    target.items = Array.isArray(target.items) ? target.items : [];
    const idx = target.items.findIndex(x => String(x?.id || x?.slug) === itemId);
    let added = false;
    if (idx >= 0) {
      target.items.splice(idx, 1);
      added = false;
    } else {
      target.items.unshift({
        id: itemId,
        slug: item.slug || itemId,
        title: item.title || 'Untitled',
        poster: item.poster || '',
        year: item.year || '',
        addedAt: Date.now()
      });
      added = true;
    }
    user.markModified('customLists');
    await user.save();
    return res.json({ success: true, added, customLists: user.customLists });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.delete('/api/auth/me/custom-lists/:listId', async (req, res) => {
  try {
    const uid = getAuthUid(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });
    const user = await User.findById(uid);
    if (!user) return res.status(401).json({ error: 'User not found' });

    user.customLists = (Array.isArray(user.customLists) ? user.customLists : []).filter(l => l.id !== req.params.listId);
    user.markModified('customLists');
    await user.save();
    return res.json({ success: true, customLists: user.customLists });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// #7: Log Download History
app.post('/api/auth/me/download-history', async (req, res) => {
  try {
    const uid = getAuthUid(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });
    const item = req.body?.item;
    const itemId = String(item?.id || item?.slug || '').trim();
    if (!itemId) return res.status(400).json({ error: 'Invalid item' });

    const user = await User.findById(uid);
    if (!user) return res.status(401).json({ error: 'User not found' });

    const list = Array.isArray(user.downloadHistory) ? user.downloadHistory : [];
    const filtered = list.filter(x => String(x?.id || x?.slug) !== itemId);
    filtered.unshift({
      id: itemId,
      slug: item.slug || itemId,
      title: item.title || 'Untitled',
      poster: item.poster || '',
      quality: item.quality || '',
      downloadedAt: Date.now()
    });
    user.downloadHistory = filtered.slice(0, 150);
    user.markModified('downloadHistory');
    await user.save();
    return res.json({ success: true, downloadHistory: user.downloadHistory });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// #9: Follow Actor / Director / Studio
app.post('/api/auth/me/follow', async (req, res) => {
  try {
    const uid = getAuthUid(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });
    const { name, role, photo } = req.body || {};
    if (!name) return res.status(400).json({ error: 'Name required' });

    const user = await User.findById(uid);
    if (!user) return res.status(401).json({ error: 'User not found' });

    const list = Array.isArray(user.followedPeople) ? user.followedPeople : [];
    const key = `${String(role || 'actor').toLowerCase()}:${String(name).toLowerCase().trim()}`;
    const idx = list.findIndex(p => `${String(p.role || 'actor').toLowerCase()}:${String(p.name || '').toLowerCase().trim()}` === key);
    let following = false;
    if (idx >= 0) {
      list.splice(idx, 1);
      following = false;
    } else {
      list.unshift({ name: String(name).trim(), role: role || 'actor', photo: photo || '', followedAt: Date.now() });
      following = true;
    }
    user.followedPeople = list.slice(0, 100);
    user.markModified('followedPeople');
    await user.save();
    return res.json({ success: true, following, followedPeople: user.followedPeople });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// #11: Upcoming Release Reminders
app.post('/api/auth/me/reminders', async (req, res) => {
  try {
    const uid = getAuthUid(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });
    const item = req.body?.item;
    const itemId = String(item?.id || item?.slug || '').trim();
    if (!itemId) return res.status(400).json({ error: 'Invalid item' });

    const user = await User.findById(uid);
    if (!user) return res.status(401).json({ error: 'User not found' });

    const list = Array.isArray(user.reminders) ? user.reminders : [];
    const idx = list.findIndex(x => String(x?.id || x?.slug) === itemId);
    let reminded = false;
    if (idx >= 0) {
      list.splice(idx, 1);
      reminded = false;
    } else {
      list.unshift({
        id: itemId,
        slug: item.slug || itemId,
        title: item.title || 'Untitled',
        poster: item.poster || '',
        releaseDate: item.releaseDate || item.year || '',
        createdAt: Date.now()
      });
      reminded = true;
    }
    user.reminders = list.slice(0, 100);
    user.markModified('reminders');
    await user.save();
    return res.json({ success: true, reminded, reminders: user.reminders });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// #12: Pin / Unpin Top 4 Favorite Movies
app.post('/api/auth/me/top-favorites', async (req, res) => {
  try {
    const uid = getAuthUid(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });
    const item = req.body?.item;
    const itemId = String(item?.id || item?.slug || '').trim();
    if (!itemId) return res.status(400).json({ error: 'Invalid item' });

    const user = await User.findById(uid);
    if (!user) return res.status(401).json({ error: 'User not found' });

    const list = Array.isArray(user.topFavorites) ? user.topFavorites : [];
    const idx = list.findIndex(x => String(x?.id || x?.slug) === itemId);
    let pinned = false;
    if (idx >= 0) {
      list.splice(idx, 1);
      pinned = false;
    } else {
      list.unshift({
        id: itemId,
        slug: item.slug || itemId,
        title: item.title || 'Untitled',
        poster: item.poster || '',
        year: item.year || ''
      });
      pinned = true;
    }
    user.topFavorites = list.slice(0, 4);
    user.markModified('topFavorites');
    await user.save();
    return res.json({ success: true, pinned, topFavorites: user.topFavorites });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// #15: Save Subtitle & Quality Preferences
app.put('/api/auth/me/preferences', async (req, res) => {
  try {
    const uid = getAuthUid(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });
    const { defaultQuality, subtitleType } = req.body || {};

    const user = await User.findById(uid);
    if (!user) return res.status(401).json({ error: 'User not found' });

    user.preferences = {
      defaultQuality: defaultQuality || user.preferences?.defaultQuality || '1080p',
      subtitleType: subtitleType || user.preferences?.subtitleType || 'softcoded'
    };
    user.markModified('preferences');
    await user.save();
    return res.json({ success: true, preferences: user.preferences });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// #14: Toggle Helpful Vote on a Review
app.post('/api/reviews/:mediaId/:reviewId/helpful', async (req, res) => {
  try {
    const uid = getAuthUid(req);
    if (!uid) return res.status(401).json({ error: 'Please sign in to vote.' });

    const review = await Review.findById(req.params.reviewId);
    if (!review) return res.status(404).json({ error: 'Review not found' });

    const arr = Array.isArray(review.helpfulBy) ? review.helpfulBy : [];
    const idx = arr.indexOf(uid);
    let helpful = false;
    if (idx >= 0) {
      arr.splice(idx, 1);
      helpful = false;
    } else {
      arr.push(uid);
      helpful = true;
    }
    review.helpfulBy = arr;
    await review.save();
    return res.json({ success: true, helpful, helpfulCount: arr.length });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// List registered site users (admin)
app.get('/api/users', async (req, res) => {
  if (!verifyAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const users = await User.find({}).sort({ createdAt: -1 }).limit(500).lean();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [total, today] = await Promise.all([
      User.countDocuments(),
      User.countDocuments({ createdAt: { $gte: startOfToday } })
    ]);

    return res.json({ users, stats: { total, today } });
  } catch (error) {
    console.error('[Users] List error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Delete a registered user (admin)
app.delete('/api/users/:id', async (req, res) => {
  if (!verifyAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const result = await User.findByIdAndDelete(req.params.id);
    if (!result) return res.status(404).json({ error: 'User not found' });
    return res.json({ success: true });
  } catch (error) {
    console.error('[Users] Delete error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Login
app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body;
  const adminEmail = process.env.ADMIN_EMAIL || 'admin@cmoviez.com';
  const adminPassword = process.env.ADMIN_PASSWORD || 'admin';
  const adminToken = process.env.ADMIN_TOKEN || 'secret-admin-token-123';

  if (email === adminEmail && password === adminPassword) {
    return res.json({
      success: true,
      user: { email, name: 'Admin' },
      token: adminToken,
    });
  }
  return res.status(401).json({ success: false, message: 'Invalid credentials' });
});

// Session check
app.get('/api/auth/session', (req, res) => {
  if (!verifyAuth(req)) {
    return res.status(401).json({ success: false });
  }
  return res.json({
    success: true,
    user: { email: process.env.ADMIN_EMAIL || 'admin@cmoviez.com', name: 'Admin' }
  });
});

// List Documents
app.get('/api/collections/:table/documents', async (req, res) => {
  const { table } = req.params;
  const Model = modelsMap[table];
  if (!Model) {
    return res.status(400).json({ error: 'Invalid collection name' });
  }

  try {
    const limit = parseInt(req.query.limit) || 100;
    const offset = parseInt(req.query.offset) || 0;
    const orderBy = req.query.orderBy || 'createdAt';
    const orderDir = req.query.orderDir === 'ASC' ? 1 : -1;
    const search = req.query.search || '';
    const searchField = req.query.searchField || 'title';

    const query = {};
    if (search) {
      const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query[searchField] = { $regex: escapedSearch, $options: 'i' };
    }

    const sortQuery = {};
    if (orderBy === 'id' || orderBy === '$id') {
      sortQuery['id'] = orderDir;
    } else {
      sortQuery[orderBy] = orderDir;
    }

    const docs = await Model.find(query)
      .sort(sortQuery)
      .skip(offset)
      .limit(limit);

    const total = await Model.countDocuments(query);

    return res.json({
      documents: docs.map(formatDocument),
      total
    });
  } catch (error) {
    console.error('List documents error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Get single document
app.get('/api/collections/:table/documents/:id', async (req, res) => {
  const { table, id } = req.params;
  const Model = modelsMap[table];
  if (!Model) {
    return res.status(400).json({ error: 'Invalid collection name' });
  }

  try {
    let doc = await Model.findOne({ id });
    if (!doc && mongoose.Types.ObjectId.isValid(id)) {
      doc = await Model.findById(id);
    }
    if (!doc) {
      return res.status(404).json({ error: 'Not found' });
    }
    return res.json(formatDocument(doc));
  } catch (error) {
    console.error('Get document error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Get single movie/series by slug across all collections (for fast SSR & SEO)
app.get('/api/movie-by-slug/:slug', async (req, res) => {
  try {
    const movie = await findMovieBySlug(req.params.slug);
    if (!movie) {
      return res.status(404).json({ error: 'Movie not found' });
    }
    return res.json(formatDocument(movie));
  } catch (error) {
    console.error('movie-by-slug error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Create Document
app.post('/api/collections/:table/documents', async (req, res) => {
  if (!verifyAuth(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const { table } = req.params;
  const Model = modelsMap[table];
  if (!Model) {
    return res.status(400).json({ error: 'Invalid collection name' });
  }

  try {
    const body = req.body;
    const id = body.id || new mongoose.Types.ObjectId().toString();
    delete body.id;

    // Auto-download & convert external images to WebP on VPS (image.cmoviez.com)
    await localizeDocumentImages(table, body);

    if (!body.lastUpdateNote) {
      if (table === 'tvshows') {
        body.lastUpdateNote = 'New TV series has been added with Sinhala subtitles.';
      } else if (table === 'anime') {
        body.lastUpdateNote = 'New anime has been added with Sinhala subtitles.';
      } else {
        body.lastUpdateNote = 'New movie has been added with Sinhala subtitles.';
      }
    }

    const newDoc = new Model({ ...body, id });
    await newDoc.save();

    // Auto-regenerate sitemap in background
    generateSitemaps().catch(err => console.error('[Sitemap] Auto-gen error:', err.message));
    scheduleCatalogStatsRebuild();

    return res.status(201).json(formatDocument(newDoc));
  } catch (error) {
    console.error('Create document error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Helper: normalize episodes to detect ONLY episode add/delete or episode download link changes
function normalizeEpisodeDownloadLinks(val) {
  if (!val) return {};
  let parsed = val;
  if (typeof parsed === 'string') {
    const trimmed = parsed.trim();
    if (!trimmed) return {};
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  if (Array.isArray(parsed)) {
    return parsed
      .map(item => normalizeEpisodeDownloadLinks(item))
      .filter(item => item !== '' && item !== null && item !== undefined);
  }
  if (typeof parsed === 'object' && parsed !== null) {
    const out = {};
    for (const key of Object.keys(parsed).sort()) {
      const v = parsed[key];
      if (v === null || v === undefined) continue;
      if (typeof v === 'string') {
        const t = v.trim();
        if (t) out[key] = t;
      } else {
        const norm = normalizeEpisodeDownloadLinks(v);
        if (
          (Array.isArray(norm) && norm.length > 0) ||
          (typeof norm === 'object' && norm !== null && Object.keys(norm).length > 0) ||
          (typeof norm === 'string' && norm.length > 0)
        ) {
          out[key] = norm;
        }
      }
    }
    return out;
  }
  return String(parsed).trim();
}

function parseNormalizedEpisodes(raw) {
  if (!raw) return [];
  let arr = raw;
  if (typeof arr === 'string') {
    const trimmed = arr.trim();
    if (!trimmed) return [];
    try {
      arr = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];

  // Flatten nested seasons structure if present
  const flat = [];
  if (arr.length > 0 && (arr[0]?.episodes || arr[0]?.Episodes || arr[0]?.eps)) {
    arr.forEach((s, idx) => {
      const sNum = Number(s.season ?? s.seasonNumber ?? idx + 1) || 1;
      const eps = s.episodes || s.Episodes || s.eps || [];
      if (Array.isArray(eps)) {
        eps.forEach(ep => flat.push({ ...ep, season: Number(ep.season) || sNum }));
      }
    });
  } else {
    arr.forEach(ep => {
      if (ep && typeof ep === 'object') flat.push(ep);
    });
  }

  const normalized = flat.map(ep => {
    const dl = String(
      ep.downloadUrl || ep.videoUrl || ep.url || ep.link || ep.src ||
      ep.streamUrl || ep.VideoUrl || ep.download || ep.dl || ''
    ).trim();
    return {
      s: Number(ep.season) || 1,
      e: Number(ep.episode) || 0,
      dl,
      links: normalizeEpisodeDownloadLinks(ep.download_links),
      burned: normalizeEpisodeDownloadLinks(ep.burned_subtitle_links),
      soft: normalizeEpisodeDownloadLinks(ep.softcode_subtitle_links)
    };
  });

  normalized.sort((a, b) => (a.s - b.s) || (a.e - b.e));
  return normalized;
}

function hasNormalizedLinks(obj) {
  if (!obj) return false;
  if (typeof obj === 'string') return obj.length > 0;
  if (Array.isArray(obj)) return obj.length > 0;
  if (typeof obj === 'object') return Object.keys(obj).length > 0;
  return false;
}

function episodeHasDownloadLink(ep) {
  if (!ep) return false;
  if (ep.dl && ep.dl.length > 0) return true;
  if (hasNormalizedLinks(ep.links)) return true;
  if (hasNormalizedLinks(ep.burned)) return true;
  if (hasNormalizedLinks(ep.soft)) return true;
  return false;
}

function formatAddedEpisodesNote(addedEps) {
  if (!Array.isArray(addedEps) || addedEps.length === 0) return null;
  const bySeason = new Map();
  for (const ep of addedEps) {
    const s = ep.s || 1;
    if (!bySeason.has(s)) bySeason.set(s, []);
    if (ep.e > 0 && !bySeason.get(s).includes(ep.e)) {
      bySeason.get(s).push(ep.e);
    }
  }
  const seasons = Array.from(bySeason.keys()).sort((a, b) => a - b);
  if (seasons.length === 1) {
    const s = seasons[0];
    const eps = bySeason.get(s).sort((a, b) => a - b);
    if (eps.length === 0) return `Season ${s} episodes have been updated with Sinhala subtitles.`;
    if (eps.length === 1) return `Season ${s} Episode ${eps[0]} has been added with Sinhala subtitles.`;
    return `Season ${s} Episodes ${eps.join(', ')} have been added with Sinhala subtitles.`;
  }
  const parts = seasons.map(s => {
    const eps = bySeason.get(s).sort((a, b) => a - b);
    return eps.length > 0 ? `Season ${s} (Ep ${eps.join(', ')})` : `Season ${s}`;
  });
  return `${parts.join(' & ')} have been added with Sinhala subtitles.`;
}

// Update Document
app.put('/api/collections/:table/documents/:id', async (req, res) => {
  if (!verifyAuth(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const { table, id } = req.params;
  const Model = modelsMap[table];
  if (!Model) {
    return res.status(400).json({ error: 'Invalid collection name' });
  }

  try {
    const body = req.body;

    // Clean up incoming object properties to prevent overriding system attributes directly
    delete body.id;
    delete body._id;
    delete body.createdAt;
    delete body.updatedAt;
    delete body.$id;
    delete body.$createdAt;
    delete body.$updatedAt;

    let existing = await Model.findOne({ id }).lean();
    if (!existing && mongoose.Types.ObjectId.isValid(id)) {
      existing = await Model.findOne({ _id: id }).lean();
    }
    if (!existing) {
      return res.status(404).json({ error: 'Not found' });
    }

    // ONLY bump updatedAt if an episode was added/deleted OR an episode's download link changed.
    // All other edits (title, poster, cast, trending/featured, movie links, etc.) preserve updatedAt.
    let shouldBumpUpdatedAt = false;
    let computedUpdateNote = null;

    if (Object.prototype.hasOwnProperty.call(body, 'episodes')) {
      const oldEps = parseNormalizedEpisodes(existing.episodes);
      const newEps = parseNormalizedEpisodes(body.episodes);
      const oldSig = JSON.stringify(oldEps);
      const newSig = JSON.stringify(newEps);

      if (oldSig !== newSig) {
        shouldBumpUpdatedAt = true;

        // Detect which episodes were added or had download links added/updated in this save
        const oldMap = new Map(oldEps.map(ep => [`${ep.s}-${ep.e}`, ep]));
        const addedOrLinked = [];
        for (const ep of newEps) {
          const prev = oldMap.get(`${ep.s}-${ep.e}`);
          if (!prev) {
            addedOrLinked.push(ep);
          } else if (
            episodeHasDownloadLink(ep) &&
            (
              prev.dl !== ep.dl ||
              JSON.stringify(prev.links) !== JSON.stringify(ep.links) ||
              JSON.stringify(prev.burned) !== JSON.stringify(ep.burned) ||
              JSON.stringify(prev.soft) !== JSON.stringify(ep.soft)
            )
          ) {
            addedOrLinked.push(ep);
          }
        }

        if (addedOrLinked.length > 0) {
          computedUpdateNote = formatAddedEpisodesNote(addedOrLinked);
        } else {
          // Episode was deleted or its download link was removed:
          // Revert lastUpdateNote to the latest remaining episode that still has a download link
          const remainingLinked = newEps.filter(ep => episodeHasDownloadLink(ep));
          if (remainingLinked.length > 0) {
            const latestRemaining = remainingLinked[remainingLinked.length - 1];
            computedUpdateNote = formatAddedEpisodesNote([latestRemaining]);
          } else {
            computedUpdateNote = table === 'anime'
              ? 'New anime has been added with Sinhala subtitles.'
              : 'New TV series has been added with Sinhala subtitles.';
          }
        }
      }
    }

    // Auto-download & convert any new external images to WebP on VPS (image.cmoviez.com)
    await localizeDocumentImages(table, body);

    const updatePayload = { ...body };
    if (shouldBumpUpdatedAt) {
      updatePayload.updatedAt = new Date();
      if (computedUpdateNote) {
        updatePayload.lastUpdateNote = computedUpdateNote;
      }
    }

    // Use native MongoDB collection driver so Mongoose NEVER touches updatedAt unless explicitly set above
    await Model.collection.updateOne({ _id: existing._id }, { $set: updatePayload });
    const doc = await Model.findById(existing._id);

    // Auto-regenerate sitemap in background
    generateSitemaps().catch(err => console.error('[Sitemap] Auto-gen error:', err.message));
    scheduleCatalogStatsRebuild();

    return res.json(formatDocument(doc));
  } catch (error) {
    console.error('Update document error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Public Get Like Count
app.get('/api/collections/:table/documents/:id/like', async (req, res) => {
  const { table, id } = req.params;
  const Model = modelsMap[table];
  if (!Model) {
    return res.status(400).json({ error: 'Invalid collection name' });
  }
  try {
    let doc = await Model.findOne({ id }, { likes: 1 });
    if (!doc && mongoose.Types.ObjectId.isValid(id)) {
      doc = await Model.findOne({ _id: id }, { likes: 1 });
    }
    if (!doc) {
      return res.status(404).json({ error: 'Not found' });
    }
    let liked = false;
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const decoded = verifyUserToken(token);
    if (decoded?.uid) {
      const userDoc = await User.findById(decoded.uid, { likedItems: 1 }).lean();
      if (Array.isArray(userDoc?.likedItems)) {
        const docIdStr = String(id);
        liked = userDoc.likedItems.some(x => String(x?.id) === docIdStr || String(x?.slug) === docIdStr);
      }
    }
    return res.json({ likes: Math.max(0, Number(doc.likes) || 0), liked });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// Public Like / Unlike Document (Atomic Counter)
app.post('/api/collections/:table/documents/:id/like', async (req, res) => {
  const { table, id } = req.params;
  const Model = modelsMap[table];
  if (!Model) {
    return res.status(400).json({ error: 'Invalid collection name' });
  }

  try {
    const action = req.body?.action === 'unlike' ? 'unlike' : 'like';
    const delta = action === 'unlike' ? -1 : 1;

    // Use native MongoDB collection driver so Mongoose NEVER touches updatedAt
    let doc = await Model.findOne({ id }, { _id: 1, likes: 1 }).lean();
    if (!doc && mongoose.Types.ObjectId.isValid(id)) {
      doc = await Model.findOne({ _id: id }, { _id: 1, likes: 1 }).lean();
    }
    if (!doc) {
      return res.status(404).json({ error: 'Not found' });
    }

    const currentLikes = Number(doc.likes) || 0;
    const finalLikes = Math.max(0, currentLikes + delta);
    await Model.collection.updateOne({ _id: doc._id }, { $set: { likes: finalLikes } });

    return res.json({ likes: finalLikes });
  } catch (error) {
    console.error('Like document error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Public Track Download Count (Per-Link + Total Atomic Counter)
app.post('/api/collections/:table/documents/:id/track-download', async (req, res) => {
  const { table, id } = req.params;
  const Model = modelsMap[table];
  if (!Model) {
    return res.status(400).json({ error: 'Invalid collection name' });
  }

  try {
    const rawKey = String(req.body?.key || 'general').trim();
    const safeKey = rawKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'general';
    const isSubtitle = Boolean(req.body?.isSubtitle);

    const incObj = {
      downloads: 1,
      [`linkDownloads.${safeKey}`]: 1
    };
    if (isSubtitle) {
      incObj.subtitleDownloads = 1;
    }

    // Use native MongoDB collection driver so Mongoose NEVER touches updatedAt
    let doc = await Model.findOne({ id }, { _id: 1, downloads: 1, subtitleDownloads: 1, linkDownloads: 1 }).lean();
    if (!doc && mongoose.Types.ObjectId.isValid(id)) {
      doc = await Model.findOne({ _id: id }, { _id: 1, downloads: 1, subtitleDownloads: 1, linkDownloads: 1 }).lean();
    }
    if (!doc) {
      return res.status(404).json({ error: 'Not found' });
    }

    await Model.collection.updateOne({ _id: doc._id }, { $inc: incObj });

    return res.json({
      downloads: (Number(doc.downloads) || 0) + 1,
      subtitleDownloads: (Number(doc.subtitleDownloads) || 0) + (isSubtitle ? 1 : 0)
    });
  } catch (error) {
    console.error('Track download error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// ── Hosted Images Management (VPS / image.cmoviez.com) ───────────────
app.get('/api/images', async (req, res) => {
  if (!verifyAuth(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const data = listHostedImages();

    // Map flat filenames back to their Movie / TV Series / Anime title for clean Dashboard grouping
    const ownerMap = new Map();
    for (const [colName, Model] of Object.entries(modelsMap)) {
      const docs = await Model.find({}, { title: 1, name: 1, poster: 1, backdrop: 1, episodes: 1 }).lean();
      for (const doc of docs) {
        const title = doc.title || doc.name || 'Untitled';
        const register = (url, role) => {
          if (!url || typeof url !== 'string') return;
          try {
            const fname = new URL(url).pathname.split('/').pop();
            if (fname) ownerMap.set(fname, { collection: colName, folder: title, role });
          } catch { }
        };
        register(doc.poster, 'poster');
        register(doc.backdrop, 'backdrop');
        if (doc.episodes) {
          let eps = doc.episodes;
          if (typeof eps === 'string') { try { eps = JSON.parse(eps); } catch { eps = []; } }
          if (Array.isArray(eps)) {
            for (const ep of eps) register(ep?.thumbnail, 'episode');
          }
        }
      }
    }

    data.images = data.images.map(img => {
      const owner = ownerMap.get(img.filename);
      if (owner) {
        return { ...img, collection: owner.collection, folder: owner.folder, role: owner.role };
      }
      return img;
    });

    return res.json(data);
  } catch (error) {
    console.error('List images error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Background migration state (prevents Cloudflare 100s HTTP timeout when converting hundreds of images)
let imageMigrationState = {
  running: false,
  scannedDocs: 0,
  updatedDocs: 0,
  totalDocs: 0,
  error: null,
  finishedAt: null
};

app.get('/api/images/migrate-status', (req, res) => {
  if (!verifyAuth(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  return res.json(imageMigrationState);
});

// Auto-migrate ALL existing Movies, TV Shows, and Anime image URLs to image.cmoviez.com (Background job)
app.post('/api/images/migrate-all', async (req, res) => {
  if (!verifyAuth(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (imageMigrationState.running) {
    return res.json({ ok: true, alreadyRunning: true, ...imageMigrationState });
  }

  imageMigrationState = {
    running: true,
    scannedDocs: 0,
    updatedDocs: 0,
    totalDocs: 0,
    error: null,
    finishedAt: null
  };

  // Respond immediately so Cloudflare/Nginx NEVER times out
  res.json({ ok: true, started: true, message: 'Migration started in background. Click Refresh in a moment to see progress.' });

  // Run migration in background
  (async () => {
    try {
      const entries = Object.entries(modelsMap);
      let total = 0;
      for (const [, Model] of entries) {
        total += await Model.countDocuments({});
      }
      imageMigrationState.totalDocs = total;

      for (const [colName, Model] of entries) {
        const docs = await Model.find({}).lean();
        for (const doc of docs) {
          const payload = {
            poster: doc.poster,
            backdrop: doc.backdrop,
            logo: doc.logo,
            mobileHero: doc.mobileHero,
            episodes: doc.episodes,
            castWithPhotos: doc.castWithPhotos,
            directorsWithPhotos: doc.directorsWithPhotos,
            directorPhotos: doc.directorPhotos,
            studioLogos: doc.studioLogos
          };
          const before = JSON.stringify(payload);
          await localizeDocumentImages(colName, payload);
          const after = JSON.stringify(payload);

          if (before !== after) {
            await Model.collection.updateOne(
              { _id: doc._id },
              {
                $set: {
                  poster: payload.poster,
                  backdrop: payload.backdrop,
                  logo: payload.logo,
                  mobileHero: payload.mobileHero,
                  episodes: payload.episodes,
                  castWithPhotos: payload.castWithPhotos,
                  directorsWithPhotos: payload.directorsWithPhotos,
                  directorPhotos: payload.directorPhotos,
                  studioLogos: payload.studioLogos
                }
              }
            );
            imageMigrationState.updatedDocs++;
          }
          imageMigrationState.scannedDocs++;
        }
      }
      imageMigrationState.finishedAt = new Date().toISOString();
    } catch (error) {
      console.error('Migrate images error:', error);
      imageMigrationState.error = error.message;
    } finally {
      imageMigrationState.running = false;
    }
  })();
});

app.delete('/api/images', (req, res) => {
  if (!verifyAuth(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const paths = Array.isArray(req.body?.paths)
      ? req.body.paths
      : (req.body?.path ? [req.body.path] : []);
    if (paths.length === 0) {
      return res.status(400).json({ error: 'No image paths provided' });
    }
    const result = deleteHostedImages(paths);
    return res.json(result);
  } catch (error) {
    console.error('Delete images error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Instant Update Links: rewrites all DB image URLs to image.cmoviez.com/<name>.webp for files already on VPS (preserves updatedAt)
app.post('/api/images/update-links', async (req, res) => {
  if (!verifyAuth(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    let scannedDocs = 0;
    let updatedDocs = 0;

    for (const [, Model] of Object.entries(modelsMap)) {
      const docs = await Model.find({}).lean();
      for (const doc of docs) {
        scannedDocs++;
        const payload = {
          poster: doc.poster,
          backdrop: doc.backdrop,
          logo: doc.logo,
          mobileHero: doc.mobileHero,
          episodes: doc.episodes,
          castWithPhotos: doc.castWithPhotos,
          directorsWithPhotos: doc.directorsWithPhotos,
          directorPhotos: doc.directorPhotos,
          studioLogos: doc.studioLogos
        };

        const changed = rewriteDocumentLinksFromLocal(payload);
        if (changed) {
          await Model.collection.updateOne({ _id: doc._id }, { $set: payload });
          updatedDocs++;
        }
      }
    }

    return res.json({ ok: true, scannedDocs, updatedDocs });
  } catch (error) {
    console.error('Update links error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Delete Document
app.delete('/api/collections/:table/documents/:id', async (req, res) => {
  if (!verifyAuth(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const { table, id } = req.params;
  const Model = modelsMap[table];
  if (!Model) {
    return res.status(400).json({ error: 'Invalid collection name' });
  }

  try {
    let result = await Model.deleteOne({ id });
    if (result.deletedCount === 0 && mongoose.Types.ObjectId.isValid(id)) {
      result = await Model.deleteOne({ _id: id });
    }
    if (result.deletedCount === 0) {
      return res.status(404).json({ error: 'Not found' });
    }

    // Auto-regenerate sitemap in background
    generateSitemaps().catch(err => console.error('[Sitemap] Auto-gen error:', err.message));
    scheduleCatalogStatsRebuild();

    return res.json({ success: true, id });
  } catch (error) {
    console.error('Delete document error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// ── Movie Request Routes ───────────────────────────────────────────────────────

// Submit a request (public)
app.post('/api/requests', async (req, res) => {
  try {
    const { requesterName, movieName, type, moreDetails } = req.body;
    if (!requesterName || !movieName) {
      return res.status(400).json({ error: 'requesterName and movieName are required' });
    }
    const newRequest = new MovieRequest({
      userId: getAuthUid(req) || '',
      requesterName,
      movieName,
      type: type || 'movie',
      moreDetails: moreDetails || ''
    });
    await newRequest.save();
    return res.status(201).json(newRequest);
  } catch (error) {
    console.error('Submit request error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Public stats — no auth required (counts only, no private data)
app.get('/api/requests/stats', async (req, res) => {
  try {
    const total = await MovieRequest.countDocuments();
    const pending = await MovieRequest.countDocuments({ status: 'pending' });
    const complete = await MovieRequest.countDocuments({ status: 'complete' });
    const rejected = await MovieRequest.countDocuments({ status: 'rejected' });
    return res.json({ total, pending, complete, rejected });
  } catch (error) {
    console.error('Stats error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Public list of recent requests for user status view
app.get('/api/requests/public', async (req, res) => {
  try {
    const requests = await MovieRequest.find({})
      .sort({ createdAt: -1 })
      .limit(100)
      .select('requesterName movieName type status adminNote createdAt');
    return res.json(requests);
  } catch (error) {
    console.error('Public requests error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// List all requests (Public for all users & Admin)
app.get('/api/requests', async (req, res) => {
  try {
    const status = req.query.status || '';
    const query = status ? { status } : {};
    const requests = await MovieRequest.find(query).sort({ createdAt: -1 }).limit(100);

    // Stats
    const total = await MovieRequest.countDocuments();
    const pending = await MovieRequest.countDocuments({ status: 'pending' });
    const complete = await MovieRequest.countDocuments({ status: 'complete' });
    const rejected = await MovieRequest.countDocuments({ status: 'rejected' });

    return res.json({ requests, stats: { total, pending, complete, rejected } });
  } catch (error) {
    console.error('List requests error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Update request status (admin)
app.put('/api/requests/:id', async (req, res) => {
  if (!verifyAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { status, adminNote } = req.body;
    const request = await MovieRequest.findByIdAndUpdate(
      req.params.id,
      { ...(status && { status }), ...(adminNote !== undefined && { adminNote }) },
      { new: true }
    );
    if (!request) return res.status(404).json({ error: 'Not found' });
    return res.json(request);
  } catch (error) {
    console.error('Update request error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Delete request (admin)
app.delete('/api/requests/:id', async (req, res) => {
  if (!verifyAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const result = await MovieRequest.findByIdAndDelete(req.params.id);
    if (!result) return res.status(404).json({ error: 'Not found' });
    return res.json({ success: true });
  } catch (error) {
    console.error('Delete request error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// ── Contact Message Routes ─────────────────────────────────────────────────────

// Submit a contact message (public)
app.post('/api/contacts', async (req, res) => {
  try {
    const { name, email, topic, message } = req.body || {};
    if (!name || !String(name).trim() || !email || !String(email).trim() || !message || !String(message).trim()) {
      return res.status(400).json({ error: 'Name, email, and message are required.' });
    }
    const newMsg = new ContactMessage({
      name: String(name).trim(),
      email: String(email).trim(),
      topic: topic ? String(topic).trim() : 'General Inquiry',
      message: String(message).trim(),
      status: 'unread'
    });
    await newMsg.save();
    return res.status(201).json({ success: true, contact: newMsg });
  } catch (error) {
    console.error('Submit contact error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// List contact messages (admin)
app.get('/api/contacts', async (req, res) => {
  if (!verifyAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const status = req.query.status || '';
    const query = status ? { status } : {};
    const contacts = await ContactMessage.find(query).sort({ createdAt: -1 }).limit(200);

    const [total, unread, read, replied] = await Promise.all([
      ContactMessage.countDocuments(),
      ContactMessage.countDocuments({ status: 'unread' }),
      ContactMessage.countDocuments({ status: 'read' }),
      ContactMessage.countDocuments({ status: 'replied' })
    ]);

    return res.json({ contacts, stats: { total, unread, read, replied } });
  } catch (error) {
    console.error('List contacts error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Update contact message status / admin note (admin)
app.put('/api/contacts/:id', async (req, res) => {
  if (!verifyAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { status, adminNote } = req.body || {};
    const contact = await ContactMessage.findByIdAndUpdate(
      req.params.id,
      { ...(status && { status }), ...(adminNote !== undefined && { adminNote }) },
      { new: true }
    );
    if (!contact) return res.status(404).json({ error: 'Not found' });
    return res.json(contact);
  } catch (error) {
    console.error('Update contact error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Delete contact message (admin)
app.delete('/api/contacts/:id', async (req, res) => {
  if (!verifyAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const result = await ContactMessage.findByIdAndDelete(req.params.id);
    if (!result) return res.status(404).json({ error: 'Not found' });
    return res.json({ success: true });
  } catch (error) {
    console.error('Delete contact error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// ── User Reviews (Comments & Ratings) Routes ───────────────────────────────────

async function getMediaReviewStats(mediaId) {
  const reviews = await Review.find({ mediaId }).sort({ updatedAt: -1 }).limit(100).lean();
  const rated = reviews.filter(r => typeof r.rating === 'number' && r.rating >= 1 && r.rating <= 5);
  const averageRating = rated.length > 0
    ? Number((rated.reduce((sum, r) => sum + r.rating, 0) / rated.length).toFixed(1))
    : 0;
  return {
    reviews,
    stats: {
      averageRating,
      totalRatings: rated.length,
      totalReviews: reviews.length
    }
  };
}

// Get reviews & ratings for a movie/series/anime (public)
app.get('/api/reviews/:mediaId', async (req, res) => {
  try {
    const mediaId = String(req.params.mediaId || '').trim();
    if (!mediaId) return res.status(400).json({ error: 'Invalid media ID' });
    const data = await getMediaReviewStats(mediaId);
    return res.json(data);
  } catch (error) {
    console.error('[Reviews] List error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Add or update a user's rating & comment (registered users only)
app.post('/api/reviews/:mediaId', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const decoded = verifyUserToken(token);
    if (!decoded?.uid) {
      return res.status(401).json({ error: 'Please sign in with Google to rate or comment.' });
    }

    const user = await User.findById(decoded.uid).lean();
    if (!user) {
      return res.status(401).json({ error: 'User account not found.' });
    }

    const mediaId = String(req.params.mediaId || '').trim();
    const rawRating = req.body?.rating;
    const comment = String(req.body?.comment || '').trim().slice(0, 1000);
    const parsedRating = rawRating !== undefined && rawRating !== null && rawRating !== ''
      ? Number(rawRating)
      : null;

    if (parsedRating !== null && (Number.isNaN(parsedRating) || parsedRating < 1 || parsedRating > 5)) {
      return res.status(400).json({ error: 'Rating must be between 1 and 5.' });
    }
    if (parsedRating === null && !comment) {
      return res.status(400).json({ error: 'Please select a star rating or write a comment.' });
    }

    const review = await Review.findOneAndUpdate(
      { mediaId, userId: user._id.toString() },
      {
        mediaId,
        userId: user._id.toString(),
        userName: user.name || user.email.split('@')[0],
        userPicture: user.picture || '',
        rating: parsedRating,
        comment
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    const data = await getMediaReviewStats(mediaId);
    return res.json({ success: true, review, ...data });
  } catch (error) {
    console.error('[Reviews] Save error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Delete a user's own review (or admin)
app.delete('/api/reviews/:mediaId/:reviewId', async (req, res) => {
  try {
    const isAdmin = verifyAuth(req);
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const decoded = verifyUserToken(token);

    if (!isAdmin && !decoded?.uid) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const review = await Review.findById(req.params.reviewId);
    if (!review) return res.status(404).json({ error: 'Review not found' });

    if (!isAdmin && review.userId !== decoded.uid) {
      return res.status(403).json({ error: 'You can only delete your own review.' });
    }

    await Review.findByIdAndDelete(req.params.reviewId);
    const data = await getMediaReviewStats(req.params.mediaId);
    return res.json({ success: true, ...data });
  } catch (error) {
    console.error('[Reviews] Delete error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// List all reviews & comments (admin dashboard)
app.get('/api/admin/reviews', async (req, res) => {
  if (!verifyAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const reviews = await Review.find({}).sort({ createdAt: -1 }).limit(300).lean();
    const mediaIds = Array.from(new Set(reviews.map(r => r.mediaId).filter(Boolean)));

    const mediaMap = {};
    if (mediaIds.length > 0) {
      const projection = { id: 1, slug: 1, title: 1, poster: 1, posterUrl: 1 };
      const query = { $or: [{ slug: { $in: mediaIds } }, { id: { $in: mediaIds } }] };
      const [movies, tvshows, anime] = await Promise.all([
        Movie.find(query, projection).lean(),
        TVShow.find(query, projection).lean(),
        Anime.find(query, projection).lean()
      ]);
      for (const doc of [...movies, ...tvshows, ...anime]) {
        const info = {
          slug: doc.slug || doc.id || String(doc._id || ''),
          title: doc.title || 'Untitled',
          poster: doc.poster || doc.posterUrl || ''
        };
        if (doc.slug) mediaMap[doc.slug] = info;
        if (doc.id) mediaMap[doc.id] = info;
      }
    }

    const enriched = reviews.map(r => ({
      ...r,
      media: mediaMap[r.mediaId] || { slug: r.mediaId, title: r.mediaId, poster: '' }
    }));

    const total = enriched.length;
    const replied = enriched.filter(r => r.adminReply && r.adminReply.trim().length > 0).length;
    const unreplied = total - replied;

    return res.json({ reviews: enriched, stats: { total, replied, unreplied } });
  } catch (error) {
    console.error('[AdminReviews] List error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Admin reply to a user's review/comment
app.put('/api/admin/reviews/:id/reply', async (req, res) => {
  if (!verifyAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const replyText = String(req.body?.adminReply || '').trim().slice(0, 1000);
    const updated = await Review.findByIdAndUpdate(
      req.params.id,
      {
        adminReply: replyText,
        adminRepliedAt: replyText ? new Date() : null
      },
      { new: true }
    );
    if (!updated) return res.status(404).json({ error: 'Review not found' });
    return res.json({ success: true, review: updated });
  } catch (error) {
    console.error('[AdminReviews] Reply error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Admin delete a review/comment
app.delete('/api/admin/reviews/:id', async (req, res) => {
  if (!verifyAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const deleted = await Review.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ error: 'Review not found' });
    return res.json({ success: true });
  } catch (error) {
    console.error('[AdminReviews] Delete error:', error);
    return res.status(500).json({ error: error.message });
  }
});

// ── OG Bot Routes (Watch paths) ────────────────────────────────────────────────

app.get('/watch/:slug', async (req, res) => {
  // 1. If static pre-rendered HTML exists in dist/watch/:slug/index.html, serve it directly!
  const prerenderedPath = path.join(__dirname, '../film/dist/watch', req.params.slug, 'index.html');
  if (fs.existsSync(prerenderedPath)) {
    return res.sendFile(prerenderedPath);
  }

  // 2. Dynamic fallback for bots if not pre-rendered yet
  const userAgent = req.headers['user-agent'] || '';
  if (isBot(userAgent)) {
    try {
      const movie = await findMovieBySlug(req.params.slug);
      if (movie) {
        const requestUrl = getRequestUrl(req);
        const html = generateBotHTML(formatDocument(movie), requestUrl);
        return res.send(html);
      }
    } catch (err) {
      console.error('Bot route error:', err);
    }
  }

  // 3. Fallback to standard SPA index
  const frontendIndex = path.join(__dirname, '../film/dist/index.html');
  res.sendFile(frontendIndex, (err) => {
    if (err) {
      res.status(404).send('Web app is loading, please try again later or check server configuration.');
    }
  });
});

app.get('/watch/:slug/season/:season/episode/:episode', async (req, res) => {
  const userAgent = req.headers['user-agent'] || '';
  if (isBot(userAgent)) {
    try {
      const movie = await findMovieBySlug(req.params.slug);
      if (movie) {
        const requestUrl = getRequestUrl(req);
        const html = generateEpisodeBotHTML(formatDocument(movie), req.params.season, req.params.episode, requestUrl);
        return res.send(html);
      }
    } catch (err) {
      console.error('Bot route error:', err);
    }
  }

  const frontendIndex = path.join(__dirname, '../film/dist/index.html');
  res.sendFile(frontendIndex, (err) => {
    if (err) {
      res.status(404).send('Web app is loading, please try again later or check server configuration.');
    }
  });
});

// ── Sitemap Routes ─────────────────────────────────────────────────────────────

// Serve sitemap files with correct Content-Type to ensure Google can fetch them
app.get('/sitemap*.xml', (req, res) => {
  const distFilePath = path.join(__dirname, '../film/dist', req.path);
  const publicFilePath = path.join(__dirname, '../film/public', req.path);

  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');

  res.sendFile(distFilePath, (err) => {
    if (err) {
      res.sendFile(publicFilePath, (err2) => {
        if (err2) {
          console.error('Sitemap serve error:', err2.message);
          res.status(404).send('Sitemap not found');
        }
      });
    }
  });
});

// ── SPA Serving Fallback ───────────────────────────────────────────────────────

// Static files of the main website
app.use(express.static(path.join(__dirname, '../film/dist')));

// Known SPA routes that should serve index.html with 200 OK
// This prevents spam/unknown URLs from being indexed by Google
const VALID_SPA_ROUTES = [
  '/',
  '/movies',
  '/tv-shows',
  '/anime',
  '/upcoming',
  '/genres',
  '/search',
  '/notifications',
  '/my-list',
  '/about',
  '/contact',
  '/blog',
  '/help',
  '/privacy-policy',
  '/terms-of-use',
  '/dmca',
  '/download-selection',
  '/download',
  '/final-download',
  '/years',
  '/actors',
  '/request',
];
// Patterns that match dynamic SPA routes (with parameters)
const VALID_SPA_PATTERNS = [
  /^\/watch\/[\w-]+$/,                                    // /watch/:slug
  /^\/watch\/[\w-]+\/season\/\d+\/episode\/\d+$/,         // /watch/:slug/season/:n/episode/:n
  /^\/category\/[\w-]+$/,                                 // /category/:categoryId
  /^\/genre\/[\w-]+\/[\w%-]+$/,                           // /genre/:type/:genreName
  /^\/year\/\d{4}$/,                                      // /year/:year
  /^\/blog\/[\w-]+$/,                                     // /blog/:postSlug
];

function isValidSPARoute(urlPath) {
  // Remove query string and trailing slash for comparison
  const cleanPath = urlPath.split('?')[0].replace(/\/+$/, '') || '/';

  // Check exact match routes
  if (VALID_SPA_ROUTES.includes(cleanPath)) return true;

  // Check pattern match routes
  return VALID_SPA_PATTERNS.some(pattern => pattern.test(cleanPath));
}

// Serve index.html ONLY for valid SPA routes
app.get('*', (req, res) => {
  if (isValidSPARoute(req.path)) {
    // Valid SPA route — serve the React app
    res.sendFile(path.join(__dirname, '../film/dist/index.html'), (err) => {
      if (err) {
        res.status(404).send('Not Found');
      }
    });
  } else {
    // Unknown route — return 404 so Google doesn't index spam URLs
    res.status(404).sendFile(path.join(__dirname, '../film/dist/index.html'), (err) => {
      if (err) {
        res.status(404).send('Not Found');
      }
    });
  }
});

app.listen(PORT, () => {
  console.log(`CMoviez API server running on port ${PORT}`);
});
