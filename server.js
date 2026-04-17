const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const db = require('./db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

// Auth configuration
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(64).toString('hex');
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const SALT_ROUNDS = 12;

// Allowed school email domains
const ALLOWED_EMAIL_DOMAINS = ['connect.polyu.hk', 'polyu.edu.hk'];

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';

// Middleware
app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Data directory
const DATA_DIR = path.join(__dirname, 'data');
const TASKS_FILE = path.join(DATA_DIR, 'tasks.json');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// ----------------- Helper Functions -----------------

function errorResponse(res, message, statusCode = 400) {
  return res.status(statusCode).json({ success: false, error: message });
}

function md5(str) {
  return crypto.createHash('md5').update(str).digest('hex');
}

function getTaskDir(taskId) {
  const taskDir = path.join(DATA_DIR, taskId);
  if (!fs.existsSync(taskDir)) {
    fs.mkdirSync(taskDir, { recursive: true });
  }
  return taskDir;
}

function urlToTaskFolderName(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '').replace(/\./g, '_');
    let pathPart = u.pathname.replace(/^\/|\/$/g, '').replace(/\//g, '_') || 'sitemap';
    if (pathPart && pathPart !== 'sitemap') {
      return `${host}_${pathPart}`;
    }
    return `${host}_sitemap`;
  } catch (e) {
    return `sitemap_${md5(url).substring(0, 8)}`;
  }
}

/**
 * Convert a URL to a safe filename for saving crawled pages.
 * - hostname becomes the first path segment (folder)
 * - full pathname, with . replaced by _, becomes the filename
 * - trailing / becomes index
 * e.g. https://www.polyu.edu.hk/cus/student/ -> www.polyu.edu.hk_www.polyu.edu.hk_cus_student_index.md
 */
function urlToSafeFilename(pageUrl, format = 'md') {
  try {
    const u = new URL(pageUrl);
    // Host as folder name (dots → underscores)
    const hostDir = u.hostname.replace(/\./g, '_');
    // Path as filename: strip leading/trailing slash, replace / with _, replace . with _, trim
    let pathStr = u.pathname.replace(/^\/|\/$/g, '').replace(/\//g, '_');
    if (!pathStr) pathStr = 'index';
    // Replace dots in path with underscores (the key requirement)
    const filename = pathStr.replace(/\./g, '_') || 'index';
    return `${hostDir}_${filename}.${format}`;
  } catch (e) {
    // Fallback: safe hash-based name
    return `${md5(pageUrl).substring(0, 12)}.${format}`;
  }
}

/**
 * Convert page URL path to a human-readable subfolder path for sitemap organization.
 * Removes language prefixes (tc, sc, en, zh) to produce clean folder names.
 * e.g. /tc/about-polyu/publications -> About Polyu/Publications
 * e.g. /sao/careers/work-integrated-education -> Sao/Careers/Work Integrated Education
 */
function getSubfolderForPage(pageUrl, sitemapUrl) {
  try {
    const page = new URL(pageUrl);
    const sitemap = new URL(sitemapUrl);
    if (page.hostname !== sitemap.hostname) return '';

    const sitemapPath = sitemap.pathname.replace(/^\/|\/$/g, ''); // e.g. "sitemap"
    const pagePath = page.pathname.replace(/^\/|\/$/g, '');       // e.g. "tc/about-polyu/publications"

    // Remove sitemap path prefix if present
    let relPath = pagePath;
    if (sitemapPath && pagePath.startsWith(sitemapPath + '/')) {
      relPath = pagePath.substring(sitemapPath.length + 1);
    }

    if (!relPath) return '';

    const segments = relPath.split('/').filter(Boolean);

    // Strip language/locale prefixes at the start (tc, sc, en, zh, etc.)
    // These are single-segment language codes followed by main content paths
    const LANG_PREFIXES = ['tc', 'sc', 'en', 'zh', 'tc/', 'sc/', 'en/', 'zh/'];
    if (segments.length > 1 && LANG_PREFIXES.includes(segments[0])) {
      segments.shift();
    }

    if (segments.length === 0) return '';

    // Convert to title-cased human-readable path
    return segments
      .map((seg) => seg.replace(/-/g, ' ').replace(/_/g, ' '))
      .map((seg) => seg.replace(/\b\w/g, (c) => c.toUpperCase()))
      .join(path.sep);
  } catch (e) {
    return '';
  }
}

// ----------------- Sitemap Parser -----------------

/**
 * Fetch and parse a sitemap (XML or HTML).
 * Returns { urls, kind } where kind is 'xml_index', 'xml_urlset', or 'html'.
 * Returns empty results on failure instead of throwing.
 */
async function fetchAndParseSitemap(sitemapUrl) {
  try {
    const resp = await axios.get(sitemapUrl, { timeout: 15000, httpsAgent });
    const content = resp.data;
    const text = typeof content === 'string' ? content : content.toString();

    // Try XML sitemap parsing
    const locMatches = text.match(/<loc[^>]*>([^<]*)<\/loc>/gi) || [];
    if (locMatches.length > 0) {
      const urls = locMatches.map(m => m.replace(/<\/?loc[^>]*>/gi, '').trim()).filter(Boolean);
      // Detect sitemap index (contains <sitemap> tags) vs. URL set
      const kind = /<sitemap\s*>/i.test(text) ? 'xml_index' : 'xml_urlset';
      return { urls, kind };
    }

    // HTML sitemap: parse links from page
    const sitemapHost = (() => { try { return new URL(sitemapUrl).hostname.replace(/^www\./, ''); } catch (e) { return ''; } })();
    const baseUrlObj = new URL(sitemapUrl);
    const $ = cheerio.load(text);
    const urls = [];
    const seen = new Set();
    const SKIP_EXTENSIONS = /\.(css|js|png|jpg|jpeg|gif|svg|ico|webp|woff|woff2|ttf|eot|otf|map|xlsx?|pptx?|docx?|pdf|zip|tar|gz|mp3|mp4|avi|mov|webm)(\?|$)/i;

    $('a[href]').each((i, el) => {
      let href = $(el).attr('href') || '';
      if (!href || href.startsWith('javascript:') || href.startsWith('#') ||
          href.startsWith('mailto:') || href.startsWith('tel:')) return;
      if (SKIP_EXTENSIONS.test(href)) return;
      if (!href.startsWith('http')) {
        try { href = new URL(href, baseUrlObj).href; } catch (e) { return; }
      }
      try {
        const u = new URL(href);
        const h = u.hostname.replace(/^www\./, '');
        if (h !== sitemapHost && !h.endsWith('.' + sitemapHost)) return;
      } catch (e) { return; }
      const normalized = href.replace(/\/$/, '');
      if (seen.has(normalized)) return;
      seen.add(normalized);
      urls.push(normalized);
    });

    return { urls, kind: 'html' };
  } catch (e) {
    // Non-fatal: return empty results on failure
    console.warn(`Sitemap fetch failed for ${sitemapUrl}: ${e.message}`);
    return { urls: [], kind: 'unknown' };
  }
}

async function extractPageContentLinks(pageUrl, sitemapHost) {
  try {
    const resp = await axios.get(pageUrl, { timeout: 20000, httpsAgent });
    const $ = cheerio.load(resp.data);
    const baseUrlObj = new URL(pageUrl);
    const links = [];
    const seen = new Set();
    const SKIP_EXTENSIONS = /\.(css|js|png|jpg|jpeg|gif|svg|ico|webp|woff|woff2|ttf|eot|otf|map|xlsx?|pptx?|docx?|pdf|zip|tar|gz|mp3|mp4|avi|mov|webm)(\?|$)/i;

    $('a[href]').each((i, el) => {
      let href = $(el).attr('href') || '';
      if (!href || href.startsWith('javascript:') || href.startsWith('#') ||
          href.startsWith('mailto:') || href.startsWith('tel:')) return;
      if (!href.startsWith('http')) {
        try { href = new URL(href, baseUrlObj).href; } catch (e) { return; }
      }
      try {
        const u = new URL(href);
        const h = u.hostname.replace(/^www\./, '');
        if (h !== sitemapHost && !h.endsWith('.' + sitemapHost)) return;
      } catch (e) { return; }
      if (SKIP_EXTENSIONS.test(href)) return;
      const normalized = href.replace(/\/$/, '');
      if (seen.has(normalized)) return;
      seen.add(normalized);
      links.push(normalized);
    });

    return links;
  } catch (e) {
    return [];
  }
}

/**
 * Collect same-site links from a hub page, then keep only those whose path matches filters.
 * Used for pages like PolyU GUR hub where cohort-specific URLs share a path segment.
 */
async function extractFilteredHubLinks(pageUrl, sitemapHost, filters = {}) {
  const pathMustInclude = (filters.pathMustInclude || '').trim().toLowerCase();
  const pathMustNotInclude = (filters.pathMustNotInclude || '').trim().toLowerCase();
  const links = await extractPageContentLinks(pageUrl, sitemapHost);
  return links.filter((link) => {
    try {
      const p = new URL(link).pathname.toLowerCase();
      if (pathMustInclude && !p.includes(pathMustInclude)) return false;
      if (pathMustNotInclude && p.includes(pathMustNotInclude)) return false;
      return true;
    } catch (e) {
      return false;
    }
  });
}

// ----------------- Crawl Functions -----------------

const https = require('https');
const httpsAgent = new https.Agent({ rejectUnauthorized: false });

// Strip all invisible control chars from a string.
// Only removes C0 control chars (\x00-\x1F) EXCEPT \x09 (\t), \x0A (\n), \x0D (\r).
// The \x0B (vertical tab) is also removed since it's rarely intentional content.
function sanitizeForJson(str) {
  if (typeof str !== 'string') return str;
  return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

async function crawlSinglePage(url, formatType = 'markdown') {
  try {
    const resp = await axios.get(url, {
      timeout: 30000,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PolyU-Crawler/1.0)' },
      httpsAgent
    });
    const html = resp.data;
    const $ = cheerio.load(html);
    const rawTitle = $('title').text().trim() || '';
    const rawDesc = ($('meta[name="description"]').attr('content') || '');
    const metadata = {
      title: sanitizeForJson(rawTitle),
      description: sanitizeForJson(rawDesc),
    };
    let content = htmlToMarkdown(html);
    if (formatType === 'raw_html') {
      content = html;
    } else if (formatType === 'json') {
      content = { url, markdown: content, html, metadata, crawled_at: new Date().toISOString() };
    }
    if (typeof content === 'string') content = sanitizeForJson(content);
    else if (typeof content === 'object') {
      content = JSON.parse(JSON.stringify(content).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ''));
    }
    return { success: true, url, format: formatType, content, metadata };
  } catch (e) {
    throw new Error(`Crawl failed: ${e.message}`);
  }
}

async function crawlMultiplePages(urls, formatType = 'markdown') {
  const results = [];
  for (const url of urls) {
    try {
      const resp = await axios.get(url, {
        timeout: 30000,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PolyU-Crawler/1.0)' },
        httpsAgent
      });
      const html = resp.data;
      const $ = cheerio.load(html);
      const rawTitle = $('title').text().trim() || '';
      const rawDesc = ($('meta[name="description"]').attr('content') || '');
      const metadata = {
        title: sanitizeForJson(rawTitle),
        description: sanitizeForJson(rawDesc),
      };
      let content = html;
      if (formatType === 'markdown') {
        content = htmlToMarkdown(html);
      } else if (formatType === 'json') {
        content = { url, markdown: htmlToMarkdown(html), html, metadata, crawled_at: new Date().toISOString() };
      }
      if (typeof content === 'string') content = sanitizeForJson(content);
      else if (typeof content === 'object') {
        content = JSON.parse(JSON.stringify(content).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ''));
      }
      results.push({ url, status: 'success', content, metadata });
    } catch (e) {
      results.push({ url, status: 'failed', error: e.message, content: '', metadata: {} });
    }
  }
  return results;
}

function htmlToMarkdown(html) {
  if (!html) return '';
  const $ = cheerio.load(html);
  $('script, style, nav, header, footer, aside').remove();
  const title = $('title').text().trim();
  let markdown = `# ${title}\n\n`;
  $('h1, h2, h3, h4, h5, h6').each((i, el) => {
    const text = $(el).text().trim();
    if (text) markdown += `${'#'.repeat(parseInt(el.name[1]))} ${text}\n\n`;
  });
  $('p').each((i, el) => {
    const text = $(el).text().trim();
    if (text) markdown += `${text}\n\n`;
  });
  $('ul, ol').each((i, el) => {
    $(el).find('li').each((j, li) => {
      const text = $(li).text().trim();
      if (text) markdown += `- ${text}\n`;
    });
    markdown += '\n';
  });
  $('a[href]').each((i, el) => {
    const text = $(el).text().trim();
    const href = $(el).attr('href');
    if (text && href && !href.startsWith('#')) {
      markdown += `[${text}](${href})\n`;
    }
  });
  $('table').each((i, el) => {
    $(el).find('tr').each((j, row) => {
      const cells = [];
      $(row).find('td, th').each((k, cell) => {
        cells.push($(cell).text().trim());
      });
      if (cells.length > 0) {
        markdown += `| ${cells.join(' | ')} |\n`;
        if (j === 0) markdown += `| ${cells.map(() => '---').join(' | ')} |\n`;
      }
    });
    markdown += '\n';
  });

  return sanitizeForJson(markdown.trim());
}

// ----------------- Data Migration (tasks.json -> MongoDB) -----------------

async function migrateTasksFromFile() {
  if (!fs.existsSync(TASKS_FILE)) return;
  try {
    const data = fs.readFileSync(TASKS_FILE, 'utf-8');
    const tasks = JSON.parse(data);
    for (const task of tasks) {
      const existing = await db.getTask(task.task_id);
      if (!existing) {
        console.log(`Migrating task: ${task.task_id}`);
        // For migrated tasks, pages are stored as files on disk
        // We load their content and save to MongoDB
        const crawledPages = [];
        for (const page of (task.pages || [])) {
          if (page.saved_path && fs.existsSync(page.saved_path)) {
            try {
              const content = fs.readFileSync(page.saved_path, 'utf-8');
              crawledPages.push({
                url: page.url,
                content,
                format: page.format || task.format || 'markdown',
                title: page.title || '',
                subfolder: page.saved_path ? getSubfolderFromPath(task.task_id, page.saved_path) : '',
                status: page.status || 'success',
                error: page.error || null,
              });
            } catch (e) {
              crawledPages.push({
                url: page.url,
                content: '',
                format: page.format || task.format || 'markdown',
                status: page.status || 'success',
              });
            }
          }
        }
        await db.saveTask(task, crawledPages);
      }
    }
    console.log(`Migration complete. ${tasks.length} tasks processed.`);
  } catch (e) {
    console.error('Migration error:', e.message);
  }
}

function getSubfolderFromPath(taskId, savedPath) {
  try {
    const taskDir = path.join(DATA_DIR, taskId);
    const rel = savedPath.replace(taskDir, '').replace(/^\//, '');
    const lastSlash = rel.lastIndexOf(path.sep);
    if (lastSlash > 0) {
      return rel.substring(0, lastSlash);
    }
    return '';
  } catch (e) {
    return '';
  }
}

// ----------------- API Routes -----------------

app.get('/health', async (req, res) => {
  const mongoOk = await db.isConnected().catch(() => false);
  res.json({ status: 'ok', mongodb: mongoOk ? 'connected' : 'disconnected' });
});

// Crawl API — requires auth
app.post('/api/crawl', requireAuth, async (req, res) => {
  const {
    mode,
    url,
    format,
    max_pages,
    hub_expand,
    link_path_must_include,
    link_path_exclude,
  } = req.body;

  if (!url) return errorResponse(res, 'URL is required.');
  if (!mode || !['single', 'sitemap'].includes(mode)) {
    return errorResponse(res, "Invalid mode. Use 'single' or 'sitemap'.");
  }

  const formatType = format || 'markdown';
  if (!['markdown', 'json', 'raw_html'].includes(formatType)) {
    return errorResponse(res, "Invalid format. Use 'markdown', 'json', or 'raw_html'.");
  }

  // Sitemap uses task-named folders; single pages go flat under data/single_page/
  const taskFolderName = mode === 'sitemap' ? urlToTaskFolderName(url) : `single_${md5(url).substring(0, 8)}`;
  const taskId = taskFolderName;
  const taskDir = getTaskDir(taskId);
  const now = new Date().toISOString();

  try {
    if (mode === 'single') {
      const result = await crawlSinglePage(url, formatType);
      const contentStr = typeof result.content === 'string' ? result.content : JSON.stringify(result.content, null, 2);

      // Save directly to data/single_page/ with URL-based filename
      const ext = formatType === 'markdown' ? 'md' : (formatType === 'raw_html' ? 'html' : 'json');
      const safeFilename = urlToSafeFilename(url, ext);
      const singlePageDir = path.join(DATA_DIR, 'single_page');
      if (!fs.existsSync(singlePageDir)) fs.mkdirSync(singlePageDir, { recursive: true });
      const savedPath = path.join(singlePageDir, safeFilename);
      fs.writeFileSync(savedPath, contentStr, 'utf-8');

      // Also save to GridFS (MongoDB cloud storage)
      const fileId = await db.saveFileToGridFS(url, contentStr, formatType);

      // Save to MongoDB (metadata + GridFS file_id for cloud retrieval)
      await db.saveTask({
        task_id: taskId,
        mode: 'single',
        url,
        title: result.metadata?.title || url,
        format: formatType,
        total_crawled: 1,
        created_at: now,
        status: 'success',
      }, [{
        url,
        file_id: fileId,
        saved_path: savedPath,
        content: contentStr,
        format: formatType,
        title: result.metadata?.title || '',
        subfolder: '',
        status: 'success',
        crawled_at: now,
      }]);

      return res.json({
        success: true,
        mode: 'single',
        url,
        task_id: taskId,
        title: result.metadata?.title || url,
        file_id: fileId,
        saved_path: savedPath,
        result: {
          content: contentStr,
          metadata: result.metadata,
        },
      });
    }

    // Sitemap mode: collect URLs from sitemap XML/HTML
    // Strict check: only treat as sitemap if it literally is a sitemap page/XML file.
    // Do NOT use includes('/sitemap') — it falsely matches /about-polyu/, /photo-gallery/, etc.
    const isSitemapLike = url.toLowerCase().endsWith('.xml') ||
      /\/sitemap\/?$/i.test(url); // matches /sitemap, /sitemap/, /tc/sitemap/, etc.
    const sitemapHost = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return null; } })();
    let pageUrls = [];
    let hubExpand = false;

    if (isSitemapLike) {
      const parsed = await fetchAndParseSitemap(url);
      const { urls: initialUrls, kind } = parsed;

      if (kind === 'xml_index') {
        // For XML sitemap index: fetch each sub-sitemap
        for (const sitemapUrl of initialUrls) {
          const result = await fetchAndParseSitemap(sitemapUrl);
          pageUrls.push(...result.urls);
        }
      } else {
        // For XML urlset or HTML sitemap: use URLs directly
        pageUrls.push(...initialUrls);
      }
    } else if (hub_expand) {
      if (!sitemapHost) {
        return errorResponse(res, 'Invalid hub URL.');
      }
      const mustInclude = (link_path_must_include || '').trim();
      if (!mustInclude) {
        return errorResponse(res, 'hub_expand requires link_path_must_include (substring to match in each link path, e.g. for-students-who-admitted-from-2022-23).');
      }
      const mustNot = (link_path_exclude || '').trim();
      hubExpand = true;
      const filtered = await extractFilteredHubLinks(url, sitemapHost, {
        pathMustInclude: mustInclude,
        pathMustNotInclude: mustNot,
      });
      pageUrls.push(...filtered);
    }

    // Deduplicate and filter to same host
    let cleanUrls = [...new Set(pageUrls.filter(u => {
      if (!u || !u.startsWith('http')) return false;
      try {
        const h = new URL(u).hostname.replace(/^www\./, '');
        return !sitemapHost || h === sitemapHost || h.endsWith('.' + sitemapHost);
      } catch (e) { return false; }
    }))];

    if (cleanUrls.length === 0) {
      const msg = hubExpand
        ? 'No links on this page matched link_path_must_include / link_path_exclude.'
        : 'No URLs found from sitemap.';
      return errorResponse(res, msg, 404);
    }

    const MAX_CRAWL_PAGES = parseInt(max_pages) || 50;
    let urlsToCrawl = [];

    if (isSitemapLike && sitemapHost && !hubExpand) {
      // For HTML/XML sitemaps: discover sub-pages for knowledge-base content
      const SKIP_EXTENSIONS = /\.(css|js|png|jpg|jpeg|gif|svg|ico|webp|woff|woff2|ttf|eot|otf|map|xlsx?|pptx?|docx?|pdf|zip|tar|gz|mp3|mp4|avi|mov|webm)(\?|$)/i;

      for (const sectionUrl of cleanUrls.slice(0, 30)) {
        try {
          const subLinks = await extractPageContentLinks(sectionUrl, sitemapHost);
          const sectionPath = (() => { try { return new URL(sectionUrl).pathname.replace(/^\/|\/$/g, ''); } catch (e) { return ''; } })();
          const sectionDepth = sectionPath.split('/').filter(Boolean).length;
          const deepLinks = [], midLinks = [], sameLevelLinks = [];

          for (const link of subLinks) {
            if (SKIP_EXTENSIONS.test(link)) continue;
            // Skip sitemap files and social media links
            if (link.toLowerCase().includes('/sitemap') ||
                link.includes('facebook.com') || link.includes('twitter.com') ||
                link.includes('linkedin.com') || link.includes('youtube.com') ||
                link.includes('instagram.com') || link.includes('zhihu.com')) continue;
            try {
              const linkPath = new URL(link).pathname.replace(/^\/|\/$/g, '');
              const linkDepth = linkPath.split('/').filter(Boolean).length;
              const diff = linkDepth - sectionDepth;
              if (diff >= 2) deepLinks.push(link);
              else if (diff === 1) midLinks.push(link);
              else if (diff === 0) sameLevelLinks.push(link);
            } catch (e) {}
          }

          // Prefer deep links (real KB content pages), fallback to mid, then same-level
          const candidates = deepLinks.length > 0 ? deepLinks : midLinks.length > 0 ? midLinks : sameLevelLinks;
          if (candidates.length > 0) {
            urlsToCrawl.push(...[...new Set(candidates)]);
          } else {
            urlsToCrawl.push(sectionUrl);
          }
        } catch (e) {
          urlsToCrawl.push(sectionUrl);
        }
      }
    } else {
      urlsToCrawl = cleanUrls.slice(0, MAX_CRAWL_PAGES);
    }

    urlsToCrawl = [...new Set(urlsToCrawl.filter(u => !!u))];
    urlsToCrawl = urlsToCrawl.slice(0, MAX_CRAWL_PAGES);

    // Batch crawl
    const results = await crawlMultiplePages(urlsToCrawl, formatType);

    // Prepare crawled pages for MongoDB (store content + subfolder)
    const crawledPages = [];
    for (const resultItem of results) {
      if (resultItem.status === 'success') {
        const subfolderPath = getSubfolderForPage(resultItem.url, url);
        const safeFilename = urlToSafeFilename(resultItem.url, formatType === 'markdown' ? 'md' : (formatType === 'raw_html' ? 'html' : 'json'));
        const targetDir = subfolderPath ? path.join(taskDir, subfolderPath) : taskDir;
        if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
        const savedPath = path.join(targetDir, safeFilename);
        const contentStr = typeof resultItem.content === 'string' ? resultItem.content : JSON.stringify(resultItem.content, null, 2);
        fs.writeFileSync(savedPath, contentStr, 'utf-8');

        // Also store in GridFS (cloud)
        const fileId = await db.saveFileToGridFS(resultItem.url, contentStr, formatType);

        crawledPages.push({
          url: resultItem.url,
          file_id: fileId,
          saved_path: savedPath,
          content: contentStr,
          format: formatType,
          title: resultItem.metadata?.title || '',
          subfolder: subfolderPath,
          status: 'success',
        });
      } else {
        crawledPages.push({
          url: resultItem.url,
          content: '',
          format: formatType,
          status: 'failed',
          error: resultItem.error || null,
        });
      }
    }

    // Save to MongoDB
    const taskMeta = {
      task_id: taskId,
      mode: 'sitemap',
      url,
      title: url,
      format: formatType,
      total_urls_found: cleanUrls.length,
      total_crawled: results.length,
      created_at: now,
      status: 'success',
    };
    if (hubExpand) {
      taskMeta.hub_expand = true;
      taskMeta.link_path_must_include = (link_path_must_include || '').trim();
      const ex = (link_path_exclude || '').trim();
      if (ex) taskMeta.link_path_exclude = ex;
    }
    await db.saveTask(taskMeta, crawledPages);

    return res.json({
      success: true,
      mode: 'sitemap',
      sitemap_url: url,
      task_id: taskId,
      hub_expand: hubExpand || false,
      link_path_must_include: hubExpand ? (link_path_must_include || '').trim() : undefined,
      link_path_exclude: hubExpand && (link_path_exclude || '').trim() ? (link_path_exclude || '').trim() : undefined,
      total_urls_found: cleanUrls.length,
      total_crawled: results.length,
      successful: results.filter(r => r.status === 'success').length,
      failed: results.filter(r => r.status === 'failed').length,
      pages: crawledPages.map(p => ({ url: p.url, subfolder: p.subfolder, title: p.title, status: p.status })),
    });

  } catch (e) {
    console.error('Crawl error:', e);
    return errorResponse(res, `Failed to crawl: ${e.message}`, 500);
  }
});

// List all tasks (from MongoDB) — requires auth
app.get('/api/tasks', requireAuth, async (req, res) => {
  try {
    const tasks = await db.getAllTasks();
    res.json({ success: true, tasks });
  } catch (e) {
    console.error('Failed to load tasks:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// Get single task details — requires auth
app.get('/api/tasks/:taskId', requireAuth, async (req, res) => {
  try {
    const task = await db.getTask(req.params.taskId);
    if (!task) return errorResponse(res, 'Task not found', 404);
    res.json({ success: true, task });
  } catch (e) {
    console.error('Failed to get task:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// Get page content (from GridFS) — requires auth
app.get('/api/page_content/:fileId', requireAuth, async (req, res) => {
  try {
    const result = await db.getFileContent(req.params.fileId);
    if (!result) return errorResponse(res, 'Content not found', 404);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(result.content);
  } catch (e) {
    console.error('Failed to get content:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// Legacy: serve raw data files from disk (backward compatible) — requires auth
app.get('/api/raw_file', requireAuth, (req, res) => {
  const filePath = req.query.path;
  if (!filePath) return errorResponse(res, 'path query parameter is required');
  try {
    const resolvedPath = path.resolve(filePath);
    const dataRoot = path.resolve(DATA_DIR);
    if (!resolvedPath.startsWith(dataRoot)) return errorResponse(res, 'Forbidden path', 403);
    if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
      return errorResponse(res, 'File not found', 404);
    }
    const content = fs.readFileSync(resolvedPath, 'utf-8');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(content);
  } catch (e) {
    return errorResponse(res, `Failed to read file: ${e.message}`, 500);
  }
});

/**
 * Download a crawled file.
 * Priority: GridFS (file_id) > local disk (path)
 * Sets Content-Disposition header so browser prompts to save as file.
 */
app.get('/api/download', requireAuth, async (req, res) => {
  const { file_id, path: filePath, url, format } = req.query;

  try {
    let content, filename;

    if (file_id) {
      // Serve from GridFS (cloud — primary source)
      const result = await db.getFileContent(file_id);
      if (!result) return errorResponse(res, 'File not found in cloud storage.', 404);
      content = result.content;
      const meta = result.metadata || {};
      filename = urlToSafeFilename(meta.url || url || file_id, meta.format || format || 'md');
    } else if (filePath) {
      // Serve from local disk
      const resolvedPath = path.resolve(filePath);
      const dataRoot = path.resolve(DATA_DIR);
      if (!resolvedPath.startsWith(dataRoot)) return errorResponse(res, 'Forbidden path.', 403);
      if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
        return errorResponse(res, 'File not found.', 404);
      }
      content = fs.readFileSync(resolvedPath, 'utf-8');
      filename = path.basename(resolvedPath);
      if (!filename.includes('.')) {
        filename = urlToSafeFilename(url || file_id || '', format || 'md');
      }
    } else {
      return errorResponse(res, 'file_id or path is required.', 400);
    }

    const ext = filename.includes('.') ? filename.split('.').pop() : 'md';
    const mimeMap = { md: 'text/markdown', markdown: 'text/markdown', html: 'text/html', json: 'application/json' };
    res.setHeader('Content-Type', mimeMap[ext] || 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
    res.setHeader('Content-Length', Buffer.byteLength(content, 'utf-8'));
    res.send(content);
  } catch (e) {
    console.error('Download error:', e.message);
    return errorResponse(res, `Download failed: ${e.message}`, 500);
  }
});

/**
 * Download all pages from a sitemap task as a single combined file.
 * Each page is separated by a markdown horizontal rule and its URL.
 */
app.get('/api/download_sitemap', requireAuth, async (req, res) => {
  const { id } = req.query;
  if (!id) return errorResponse(res, 'id is required.', 400);

  try {
    const task = await db.getTask(id);
    if (!task) return errorResponse(res, 'Task not found.', 404);
    if (!Array.isArray(task.pages) || task.pages.length === 0) {
      return errorResponse(res, 'No pages found for this task.', 404);
    }

    const format = task.format || 'md';
    const ext = format === 'raw_html' ? 'html' : (format === 'json' ? 'json' : 'md');
    const safeHost = (() => {
      try { return new URL(task.url).hostname.replace(/\./g, '_'); }
      catch (e) { return 'sitemap'; }
    })();
    const baseName = urlToSafeFilename(task.url, ext).replace(/\.[^.]+$/, '');
    const filename = `${baseName}_${task.pages.length}_pages.${ext}`;

    const parts = [];
    for (const page of task.pages) {
      let content = '';
      if (page.file_id) {
        const result = await db.getFileContent(page.file_id);
        if (result) content = result.content;
      } else if (page.saved_path) {
        if (fs.existsSync(page.saved_path)) {
          content = fs.readFileSync(page.saved_path, 'utf-8');
        }
      }
      parts.push(`## ${page.title || page.url || 'Untitled'}\n\n**URL:** ${page.url || ''}\n\n---\n\n${content || page.error || ''}`);
    }

    const combined = parts.join('\n\n');
    const mimeMap = { md: 'text/markdown', markdown: 'text/markdown', html: 'text/html', json: 'application/json' };
    res.setHeader('Content-Type', mimeMap[ext] || 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
    res.setHeader('Content-Length', Buffer.byteLength(combined, 'utf-8'));
    res.send(combined);
  } catch (e) {
    console.error('Sitemap download error:', e.message);
    return errorResponse(res, `Download failed: ${e.message}`, 500);
  }
});

// ----------------- Auth Middleware -----------------

/**
 * Middleware: require a valid JWT in Authorization: Bearer <token> header.
 * Returns 401 if missing or invalid.
 */
function requireAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) {
    return res.status(401).json({ success: false, error: 'Authentication required.' });
  }
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload; // { email, firstName, lastName, iat, exp }
    next();
  } catch (e) {
    if (e.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, error: 'Session expired. Please log in again.' });
    }
    return res.status(401).json({ success: false, error: 'Invalid token.' });
  }
}

/**
 * Middleware: optional auth — sets req.user if token present and valid, else null.
 */
function optionalAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (token) {
    try {
      req.user = jwt.verify(token, JWT_SECRET);
    } catch (e) {
      req.user = null;
    }
  } else {
    req.user = null;
  }
  next();
}

// ----------------- Auth Routes -----------------

/**
 * POST /api/auth/register
 * Body: { firstName, lastName, email, password }
 */
app.post('/api/auth/register', async (req, res) => {
  const { firstName, lastName, email, password } = req.body || {};

  if (!firstName || !lastName || !email || !password) {
    return errorResponse(res, 'All fields are required.', 400);
  }
  if (typeof firstName !== 'string' || typeof lastName !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
    return errorResponse(res, 'Invalid field types.', 400);
  }

  const emailTrimmed = email.toLowerCase().trim();

  // Check email domain
  const domain = emailTrimmed.split('@')[1];
  if (!domain || !ALLOWED_EMAIL_DOMAINS.includes(domain)) {
    return errorResponse(res, `Only @connect.polyu.hk or @polyu.edu.hk email addresses are allowed.`, 400);
  }

  // Password strength
  if (password.length < 8) {
    return errorResponse(res, 'Password must be at least 8 characters.', 400);
  }

  // Check existing user
  const existing = await db.getUserByEmail(emailTrimmed);
  if (existing) {
    return errorResponse(res, 'An account with this email already exists.', 409);
  }

  // Hash password and create user
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  try {
    await db.createUser({
      email: emailTrimmed,
      passwordHash,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
    });
  } catch (e) {
    if (e.code === 11000) {
      return errorResponse(res, 'An account with this email already exists.', 409);
    }
    console.error('createUser error:', e);
    return errorResponse(res, 'Failed to create account. Please try again.', 500);
  }

  // Issue JWT
  const token = jwt.sign(
    { email: emailTrimmed, firstName: firstName.trim(), lastName: lastName.trim() },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );

  return res.status(201).json({
    success: true,
    token,
    user: { email: emailTrimmed, firstName: firstName.trim(), lastName: lastName.trim() },
  });
});

/**
 * POST /api/auth/login
 * Body: { email, password }
 */
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {};

  if (!email || !password) {
    return errorResponse(res, 'Email and password are required.', 400);
  }

  const emailTrimmed = email.toLowerCase().trim();
  const user = await db.getUserWithPassword(emailTrimmed);
  if (!user) {
    // Generic error to avoid user enumeration
    return errorResponse(res, 'Invalid email or password.', 401);
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    return errorResponse(res, 'Invalid email or password.', 401);
  }

  const token = jwt.sign(
    { email: user.email, firstName: user.firstName, lastName: user.lastName },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );

  return res.json({
    success: true,
    token,
    user: { email: user.email, firstName: user.firstName, lastName: user.lastName },
  });
});

/**
 * GET /api/auth/me — Get current user profile (requires auth)
 */
app.get('/api/auth/me', requireAuth, async (req, res) => {
  const user = await db.getUserByEmail(req.user.email);
  if (!user) {
    return res.status(404).json({ success: false, error: 'User not found.' });
  }
  return res.json({ success: true, user });
});

/**
 * POST /api/auth/logout — Client-side action; we just acknowledge.
 * Real logout is handled by client clearing the token.
 */
app.post('/api/auth/logout', requireAuth, (req, res) => {
  return res.json({ success: true, message: 'Logged out.' });
});

// Serve frontend for all other routes (SPA support)
app.get('*', (req, res) => {
  const indexPath = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.status(404).send('index.html not found');
  }
});

// ----------------- Start Server -----------------

async function start() {
  try {
    // Connect to MongoDB
    await db.connect();
    console.log('MongoDB connected');

    // Migrate existing tasks.json to MongoDB
    await migrateTasksFromFile();

    app.listen(PORT, HOST, () => {
      console.log(`PolyU Crawler Server running on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
      console.log(`Data directory: ${DATA_DIR}`);
    });
  } catch (e) {
    console.error('Failed to start server:', e.message);
    process.exit(1);
  }
}

start();
