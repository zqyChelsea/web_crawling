# PolyU Web Crawler Management System

A Node.js-based web crawling service with a built-in frontend for managing and executing web crawling tasks. Supports single-page crawling, sitemap-based bulk crawling, and multiple output formats (Markdown, HTML, JSON).

## Features

- **Multiple Crawling Modes**: Single-page crawling with optional subpage inclusion, and sitemap-based bulk crawling
- **Flexible Output Formats**: Markdown, raw HTML, and structured JSON outputs
- **Built-in Frontend**: Interactive web interface for submitting and managing crawl tasks
- **File-based Storage**: Automatic organization of crawled content in task-specific directories
- **Fallback Crawling**: Uses axios + cheerio as primary backend, with optional crawl4ai support
- **RESTful API**: Well-documented JSON API for programmatic access
- **Health Monitoring**: Built-in health check endpoint for service monitoring

## Quick Start

### Prerequisites
- Node.js 18 or higher
- npm (comes with Node.js)

### Installation

1. **Navigate to the project directory**:
   ```bash
   cd /path/to/crawl_management
   ```

2. **Install dependencies**:
   ```bash
   npm install
   ```

3. **Start the service**:
   ```bash
   npm start
   ```

   The service will start on `http://0.0.0.0:3000` by default.

## Configuration

### Environment Variables

Create a `.env` file in the project root (optional):
```env
PORT=3000
HOST=0.0.0.0
```

### Port Configuration

If port 3000 is occupied, specify a different port:
```bash
PORT=8080 npm start
```

## API Reference

### Health Check
```bash
GET /health
```
Returns service status.

### Crawl API
```bash
POST /api/crawl
Content-Type: application/json
```

**Request Body**:
```json
{
  "mode": "single" | "sitemap",
  "url": "https://example.com",
  "format": "markdown" | "raw_html" | "json"
}
```

**Single Page Mode**:
```bash
curl -X POST http://127.0.0.1:3000/api/crawl \
  -H "Content-Type: application/json" \
  -d '{"mode":"single","url":"https://example.com","format":"markdown"}'
```

**Sitemap Mode**:
```bash
curl -X POST http://127.0.0.1:3000/api/crawl \
  -H "Content-Type: application/json" \
  -d '{"mode":"sitemap","url":"https://example.com/sitemap.xml","format":"markdown"}'
```

**Response Structure**:
- **Single page success**: Contains `success`, `task_id`, `saved_path`, and `result` with `content` and `metadata`
- **Sitemap success**: Contains `success`, `task_id`, `total_urls_found`, `total_crawled`, `pages` array with per-page results
- **Error responses**: Standard error format with `success: false` and `error` message

## Project Structure

```
crawl_management/
├── server.js                 # Main Express server
├── public/
│   └── index.html           # Frontend interface
├── package.json             # Node.js dependencies
├── README.md                # This documentation
├── data/                    # Crawled content storage
│   ├── tasks.json           # Task history index
│   └── task_*/              # Task-specific directories
└── node_modules/            # Dependencies (generated)
```

## Data Storage

Crawled content is automatically saved to the `data/` directory with the following organization:

```
data/
├── tasks.json               # Task index file
└── task_<timestamp>_<hash>/
    ├── <hash>_<safe_url>.markdown
    ├── <hash>_<safe_url>.json
    └── <hash>_<safe_url>.raw_html
```

Files are named using an MD5 hash prefix and URL-safe filename, preserving the original URL for reference.

## Frontend Usage

1. Start the service as described above
2. Open a browser to `http://localhost:3000`
3. Use the web interface to:
   - Configure crawling parameters
   - Submit crawl jobs
   - View results and saved file paths
   - Preview crawled content

The frontend stores API keys and configuration in browser localStorage.

## Crawler Backend

### axios + cheerio
The application uses axios for HTTP requests and cheerio for HTML parsing. Key features:
- Fast and lightweight
- HTML-to-Markdown conversion
- Basic metadata extraction
- No external API required

## Development

### Setting Up Development Environment

1. Install dependencies:
   ```bash
   npm install
   ```

2. Run the server:
   ```bash
   npm start
   ```

3. For development with auto-restart:
   ```bash
   npm install -g nodemon
   nodemon server.js
   ```

### Architecture Notes
- **Express Framework**: Uses Express.js for routing and middleware
- **Async/Await Pattern**: The crawler functions use modern async/await syntax
- **Error Handling**: Comprehensive error handling with user-friendly messages
- **Sitemap Parsing**: Robust sitemap parsing with XML and regex fallback
- **Security**: Path traversal protection for file access

### Extending the System
- Add new output formats by extending the `format` parameter handling
- Implement additional crawler backends by following the existing async function patterns
- Enhance the frontend by modifying `public/index.html`

## Troubleshooting

### Common Issues

1. **Port already in use**
   - Change port: `PORT=8080 npm start`
   - Find and terminate process using port 5000

2. **File permission errors**
   - Ensure write permissions for the `data/` directory
   - Check disk space availability

3. **Crawler timeout or network errors**
   - Verify network connectivity
   - Check target website accessibility
   - Adjust timeout settings in the server code

4. **Dependencies not found**
   - Run `npm install` to ensure all dependencies are installed

### Debugging Tips
- Check application logs for detailed error information
- Use `curl` commands to test API endpoints directly
- Verify Node.js version compatibility (18+ recommended)

## Performance Considerations

- **Memory Usage**: Large sitemaps or deep crawls may require significant memory
- **Network Limits**: Respect target website `robots.txt` and rate limiting
- **Storage**: Monitor `data/` directory size for long-running deployments
- **Concurrency**: The current implementation processes sitemap URLs sequentially

## Security Considerations

- **Input Validation**: All URLs are validated, but additional sanitization may be required for production use
- **File System Access**: The application writes to the local file system; ensure proper directory permissions
- **Path Traversal Protection**: File access is restricted to the `data/` directory
- **Network Security**: Use HTTPS endpoints for production deployments

## License

This project is part of the PolyU Academic Advising Platform. See the main project repository for license information.

---

*Last Updated: March 2026*
*Compatible with Node.js 18+*
