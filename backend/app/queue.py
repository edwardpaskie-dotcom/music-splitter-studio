"""Queue: RQ + Redis when REDIS_URL is reachable, else FastAPI
BackgroundTasks in-process. The job-status API is identical either way.
"""
import logging

from . import config

log = logging.getLogger(__name__)

_redis_conn = None
_rq_queue = None
_checked = False


def _probe_redis():
    """Return (redis_conn, rq_queue) or (None, None). Probed once."""
    global _redis_conn, _rq_queue, _checked
    if _checked:
        return _redis_conn, _rq_queue
    _checked = True
    try:
        import redis
        from rq import Queue
        conn = redis.Redis.from_url(config.REDIS_URL,
                                    socket_connect_timeout=2,
                                    socket_timeout=5)
        conn.ping()
        _redis_conn = conn
        _rq_queue = Queue(config.QUEUE_NAME, connection=conn)
        log.info("Redis reachable at %s — using RQ queue '%s'",
                 config.REDIS_URL, config.QUEUE_NAME)
    except Exception as exc:
        log.info("Redis not reachable (%s) — using in-process queue", exc)
        _redis_conn = None
        _rq_queue = None
    return _redis_conn, _rq_queue


def queue_kind() -> str:
    conn, _ = _probe_redis()
    return "rq" if conn is not None else "local"


def redis_available() -> bool:
    conn, _ = _probe_redis()
    return conn is not None


def enqueue(job_id: str, background_tasks=None) -> str:
    """Enqueue the separation job. Returns 'rq' or 'local'."""
    _, queue = _probe_redis()
    if queue is not None:
        from .separator import run_job
        queue.enqueue(run_job, job_id, job_timeout=1800,
                      result_ttl=86400)
        return "rq"
    # In-process fallback — needs the caller's BackgroundTasks.
    if background_tasks is None:
        raise RuntimeError("No Redis and no BackgroundTasks available")
    from .separator import run_job
    background_tasks.add_task(run_job, job_id)
    return "local"
