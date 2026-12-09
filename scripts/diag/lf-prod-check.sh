#!/usr/bin/env bash
# Solo lectura, USD 0: identidad del build en producción y rutas públicas (sin credenciales).
set -u
for host in atomicvid.app atomivid.vercel.app; do
  echo "BUILD $host $(curl -s -m 20 https://$host/api/build-info)"
  for path in / /login /dashboard /dashboard/long-form/new /dashboard/podcast /dashboard/audio-studio /dashboard/reel; do
    echo "ROUTE $host$path $(curl -s -o /dev/null -m 20 -w '%{http_code} %{redirect_url}' https://$host$path)"
  done
done
