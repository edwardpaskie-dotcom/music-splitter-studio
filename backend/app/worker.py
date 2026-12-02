"""RQ worker entrypoint: listens on the "splits" queue.

Run (from backend/):  python -m app.worker
or with the api image in docker-compose: the worker service runs this module.
"""
import logging

import redis
from rq import Connection, Queue, Worker

from app import config

logging.basicConfig(level=logging.INFO)


def main():
    conn = redis.Redis.from_url(config.REDIS_URL)
    conn.ping()
    queue = Queue(config.QUEUE_NAME, connection=conn)
    with Connection(conn):
        worker = Worker([queue], connection=conn)
        worker.work()


if __name__ == "__main__":
    main()
