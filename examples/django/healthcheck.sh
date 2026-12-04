#!/bin/bash
set -eu

# Starting Python and importing urllib for every probe consumes seconds of
# emulated CPU time. Bash is already in this image and can check the same HTTP
# endpoint with builtins, leaving the VM's CPUs available for application work.
exec 3<>/dev/tcp/127.0.0.1/8000
printf 'GET /health/ HTTP/1.0\r\nHost: localhost\r\n\r\n' >&3
read -r protocol status rest <&3
test "$status" = 200
