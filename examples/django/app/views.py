import os
import socket
from time import perf_counter
import django
import redis
from django.contrib.sessions.backends.db import SessionStore
from django.db import connection
from django.http import JsonResponse

cache = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)


def benchmark(request, database):
    if request.method != "POST":
        return JsonResponse({"error": "Use POST"}, status=405)
    started = perf_counter()
    if database == "postgres":
        # Autocommit includes the transaction commit in the measured database
        # time. Each runtime writes its own row to avoid artificial cross-path
        # contention while still exercising a real, durable write transaction.
        with connection.cursor() as cursor:
            cursor.execute("INSERT INTO benchmark_counter (name, value) VALUES ('django', 1) "
                           "ON CONFLICT (name) DO UPDATE SET value = benchmark_counter.value + 1 RETURNING value")
            value = cursor.fetchone()[0]
    elif database == "redis":
        value = cache.incr("benchmark:django")
    else:
        return JsonResponse({"error": "Unknown database"}, status=404)
    response = JsonResponse({"runtime": "django", "database": database, "value": value,
                             "databaseMs": (perf_counter() - started) * 1000})
    response["Cache-Control"] = "no-store"
    response["Access-Control-Allow-Origin"] = "*"
    return response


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
