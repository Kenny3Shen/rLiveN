#!/usr/bin/env bash
fetch() {
  local file=$1 url=$2 digest=$3
  if [[ ! -s "$file" ]]; then
    curl --fail --location --retry 3 "$url" -o "$file.part"
    printf '%s  %s\n' "$digest" "$file.part" | sha256sum --check
    mv "$file.part" "$file"
  else
    printf '%s  %s\n' "$digest" "$file" | sha256sum --check
  fi
}
