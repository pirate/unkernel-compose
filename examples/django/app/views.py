import os
import socket
import django
import redis
from django.contrib.sessions.backends.db import SessionStore
from django.db import connection
from django.http import JsonResponse

cache = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)


def index(request):
    # The response proves that both dependencies are reachable from Django:
    # PostgreSQL durably stores each visit and Redis atomically counts requests.
    session = SessionStore()
    session["path"] = request.path
    session.create()
    with connection.cursor() as cursor:
        cursor.execute("SELECT version(), (SELECT count(*) FROM django_session)")
        postgres, visits = cursor.fetchone()
    count = cache.incr("requests")
    return JsonResponse({
        "django": django.get_version(), "hostname": socket.gethostname(),
        "postgres": postgres.split(",")[0], "visits": visits,
        "redis": cache.info("server")["redis_version"], "requests": count,
        "session": session.session_key,
    })
