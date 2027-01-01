#!/bin/sh
# Run by the nginx image before Nginx starts.
set -eu

divhelp-use-certificate

# Certbot renews in its own container; Nginx picks the new files up at its next reload.
(
  while :; do
    sleep 21600
    divhelp-use-certificate --reload || true
  done
) &
