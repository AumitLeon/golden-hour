# --- Local preview of the built site -------------------------------------
# Serves the `site` derivation behind nginx: exactly what `nix build`
# produces, exactly as it will deploy.
{ pkgs, site }:
let
  previewConf = pkgs.writeText "nginx-preview.conf" ''
    daemon off;
    error_log stderr info;
    pid /tmp/golden-hour-preview/nginx.pid;
    events {}
    http {
      include ${pkgs.nginx}/conf/mime.types;
      default_type application/octet-stream;
      access_log /dev/stdout;
      client_body_temp_path /tmp/golden-hour-preview/client;
      proxy_temp_path /tmp/golden-hour-preview/proxy;
      fastcgi_temp_path /tmp/golden-hour-preview/fastcgi;
      uwsgi_temp_path /tmp/golden-hour-preview/uwsgi;
      scgi_temp_path /tmp/golden-hour-preview/scgi;
      server {
        listen 8080;
        server_name localhost;
        root ${site};
        location / {
          try_files $uri $uri/index.html /index.html;
        }
      }
    }
  '';
in
pkgs.writeShellScriptBin "preview" ''
  set -e
  mkdir -p /tmp/golden-hour-preview
  echo "🌄 Serving the Nix build at http://127.0.0.1:8080  (Ctrl-C to stop)"
  exec ${pkgs.nginx}/bin/nginx -c ${previewConf} -e /tmp/golden-hour-preview/error.log
''
