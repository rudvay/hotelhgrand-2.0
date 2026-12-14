"""WSGI entrypoint for HotelHGrand backend.

Single-process production WSGI startup (Windows & Linux, from backend/):
    python -m waitress --host=0.0.0.0 --port=5000 run:app

Deployment notes:
- Built-in rate limiting uses a bounded single-process in-memory sliding window.
  Multi-worker or multi-instance deployments require a shared limiter backend
  (e.g., Redis) so rate-limit counters are enforced consistently across workers.
- When running behind reverse proxies (e.g., Nginx / ALB / Cloudflare), set
  TRUSTED_PROXY_COUNT to the exact proxy hop count (0 by default).
"""

import os

from app import create_app

app = create_app()

if __name__ == "__main__":
    host = os.getenv("HOST", "127.0.0.1")
    port = int(os.getenv("PORT", "5000"))
    app.run(
        host=host,
        port=port,
        debug=bool(app.config.get("DEBUG", False)),
    )
