'use strict';
const router = require('express').Router();
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { Errors } = require('../lib/errors');

function cleanIsbn(raw) {
  return String(raw || '').replace(/[^0-9Xx]/g, '').toUpperCase();
}

async function fetchJson(url, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function firstYear(dateStr) {
  const m = String(dateStr || '').match(/\d{4}/);
  return m ? m[0] : '';
}

/** Optional ISBN-based auto-fill for "Add Item" — looks up Open Library first, then Google Books,
 *  and returns whatever bibliographic fields were found. Never required: the admin can always skip
 *  this and type details in manually (e.g. for items with no ISBN, or ones these sources don't have). */
router.get('/isbn/:isbn', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const isbn = cleanIsbn(req.params.isbn);
    if (isbn.length !== 10 && isbn.length !== 13) {
      throw Errors.badRequest('Please enter a valid 10 or 13-character ISBN.');
    }

    let details = null;

    const olData = await fetchJson(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&jscmd=data&format=json`);
    const olRec = olData && olData[`ISBN:${isbn}`];
    if (olRec) {
      details = {
        title: olRec.title || '',
        author: (olRec.authors || []).map((a) => a.name).filter(Boolean).join(', '),
        publisher: (olRec.publishers || [])[0]?.name || '',
        publicationYear: firstYear(olRec.publish_date),
        description: typeof olRec.notes === 'string' ? olRec.notes : (olRec.excerpts && olRec.excerpts[0] && olRec.excerpts[0].text) || '',
      };
    }

    if (!details || !details.title) {
      const gData = await fetchJson(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`);
      const info = gData && gData.items && gData.items[0] && gData.items[0].volumeInfo;
      if (info) {
        details = {
          title: info.title || (details && details.title) || '',
          author: (info.authors || []).join(', ') || (details && details.author) || '',
          publisher: info.publisher || (details && details.publisher) || '',
          publicationYear: firstYear(info.publishedDate) || (details && details.publicationYear) || '',
          description: info.description || (details && details.description) || '',
        };
      }
    }

    if (!details || !details.title) {
      throw Errors.notFound('No bibliographic details were found for that ISBN. Please enter the details manually.');
    }
    res.json({ isbn, details });
  } catch (err) { next(err); }
});

module.exports = router;
