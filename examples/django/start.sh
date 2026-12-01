#!/bin/sh
set -eu

# Keep dependencies in the named volume. Checking their input hash avoids a
# slow Python/pip dependency scan and network access on every container restart.
stamp=/usr/local/lib/python3.13/site-packages/.unkernel-compose-requirements
if ! sha256sum -c "$stamp" >/dev/null 2>&1; then
    pip install --disable-pip-version-check -r requirements.txt
    sha256sum requirements.txt > "$stamp"
fi
python manage.py migrate --noinput
exec python -m gunicorn app.wsgi:application --bind 0.0.0.0:8000 --workers 1 --threads 4 --timeout 120
