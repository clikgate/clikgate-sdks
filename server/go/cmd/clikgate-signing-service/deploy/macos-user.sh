#!/bin/sh
# Creates the hidden macOS user the Signing Service runs as (_clikgatesigning), with its own group, no shell and no
# home, so no other daemon shares its account. Run it once with sudo:
#   sudo sh deploy/macos-user.sh [ID]
# ID is a free user and group ID below 500 (455 when left out).
set -eu
NAME=_clikgatesigning
ID=${1:-455}
USERS=/Users
GROUPS_DIR=/Groups
if dscl . -read "$USERS/$NAME" >/dev/null 2>&1; then
  echo "$NAME already exists"; exit 0
fi
if dscl . -list "$USERS" UniqueID | awk '{print $2}' | grep -qx "$ID"; then
  echo "user ID $ID is taken: pass a free one below 500"; exit 1
fi
dscl . -create "$GROUPS_DIR/$NAME"
dscl . -create "$GROUPS_DIR/$NAME" PrimaryGroupID "$ID"
dscl . -create "$USERS/$NAME"
dscl . -create "$USERS/$NAME" UniqueID "$ID"
dscl . -create "$USERS/$NAME" PrimaryGroupID "$ID"
dscl . -create "$USERS/$NAME" UserShell /usr/bin/false
dscl . -create "$USERS/$NAME" NFSHomeDirectory /var/empty
dscl . -create "$USERS/$NAME" IsHidden 1
echo "created $NAME ($ID)"
