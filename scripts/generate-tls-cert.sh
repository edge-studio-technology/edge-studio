#!/usr/bin/env bash
# Generate a self-signed TLS certificate for the edge-studio frontend (nginx).
# Used by install.sh and manually before `docker compose up` when not using the installer.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

DATA_DIR="${DATA_DIR:-./data}"
case "$DATA_DIR" in
  /*) CERT_DIR="$DATA_DIR/certs" ;;
  ./*) CERT_DIR="$REPO_ROOT/${DATA_DIR#./}/certs" ;;
  *) CERT_DIR="$REPO_ROOT/$DATA_DIR/certs" ;;
esac

CERT_DAYS="${INTEGRITAS_TLS_CERT_DAYS:-825}"
# Every LAN IPv4 address, so the certificate holds on Ethernet and Wi-Fi alike. Docker's bridge and veth addresses are
# left out: they are not reachable from the LAN and change as networks come and go.
lan_ipv4_addresses() {
  if command -v ip >/dev/null 2>&1; then
    ip -4 -o addr show scope global 2>/dev/null | awk '$2 !~ /^(docker|br-|veth)/ { sub(/\/.*/, "", $4); print $4 }'
  else
    hostname -I 2>/dev/null | awk '{print $1}'
  fi
}
LAN_IPS="$({ [ -n "${INTEGRITAS_TLS_IP:-}" ] && echo "$INTEGRITAS_TLS_IP"; lan_ipv4_addresses; } | awk 'NF && !seen[$0]++')"

mkdir -p "$CERT_DIR"
chmod 700 "$CERT_DIR"

# An existing certificate is kept while it names every current address; a new address renews it.
if [ -f "$CERT_DIR/server.crt" ] && [ -f "$CERT_DIR/server.key" ] && [ "${INTEGRITAS_TLS_FORCE:-}" != "1" ]; then
  names="$(openssl x509 -noout -ext subjectAltName -in "$CERT_DIR/server.crt" 2>/dev/null | tr -d '\n' || true)"
  missing=""
  for ip in $LAN_IPS; do
    case "$names," in *"IP Address:$ip,"*) ;; *) missing="$missing $ip" ;; esac
  done
  if [ -z "$missing" ]; then
    echo "TLS certificate already exists in $CERT_DIR (set INTEGRITAS_TLS_FORCE=1 to regenerate)"
    exit 0
  fi
  echo "TLS certificate does not name$missing; regenerating"
fi

OPENSSL_CNF="$CERT_DIR/openssl.cnf"
cat > "$OPENSSL_CNF" <<EOF
[req]
default_bits = 2048
prompt = no
default_md = sha256
distinguished_name = dn
req_extensions = req_ext
x509_extensions = req_ext

[dn]
CN = edge-studio

[req_ext]
subjectAltName = @alt_names

[alt_names]
DNS.1 = localhost
DNS.2 = edge-studio
IP.1 = 127.0.0.1
EOF

n=2
for ip in $LAN_IPS; do
  printf 'IP.%d = %s\n' "$n" "$ip" >> "$OPENSSL_CNF"
  n=$((n + 1))
done

openssl req -x509 -nodes -days "$CERT_DAYS" -newkey rsa:2048 \
  -keyout "$CERT_DIR/server.key" \
  -out "$CERT_DIR/server.crt" \
  -config "$OPENSSL_CNF" \
  -extensions req_ext

chmod 600 "$CERT_DIR/server.key"
chmod 644 "$CERT_DIR/server.crt"
rm -f "$OPENSSL_CNF"

echo "TLS certificate written to $CERT_DIR"
