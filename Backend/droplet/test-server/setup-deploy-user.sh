#!/bin/bash
# Usage: sudo bash /opt/rone-test/setup-deploy-user.sh
# Makes deploy-rone-test: the login GitHub uses to deploy the R-one TEST server. Its key can do exactly one thing, run
# /opt/rone-test/deploy.sh with a test- image tag. No shell, no password, nothing of the live R-one or any other project.
# The same as /opt/rone/setup-deploy-user.sh, for the test server. Safe to run again.
set -euo pipefail

user=deploy-rone-test
pub="$(cat /opt/rone-test/deploy-key.pub)"
[[ "$pub" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+\ rone-test-ci$ ]] || { echo "deploy-key.pub doesn't look like the rone-test-ci key"; exit 1; }

# 1. The user: no password, so it can only log in with the key below.
id "$user" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$user"
passwd -l "$user" >/dev/null

# 2. The key, locked to one command. "restrict" turns off terminals, forwarding and everything else.
opts='restrict,command="sudo -n /opt/rone-test/deploy.sh \"$SSH_ORIGINAL_COMMAND\""'
install -d -m 700 -o "$user" -g "$user" "/home/$user/.ssh"
printf '%s %s\n' "$opts" "$pub" > "/home/$user/.ssh/authorized_keys"
chown "$user:$user" "/home/$user/.ssh/authorized_keys"
chmod 600 "/home/$user/.ssh/authorized_keys"

# 3. Permission to run the TEST deploy script as admin, and nothing else.
chown root:root /opt/rone-test/deploy.sh
chmod 755 /opt/rone-test/deploy.sh
rule=/etc/sudoers.d/rone-test-deploy
echo "$user ALL=(root) NOPASSWD: /opt/rone-test/deploy.sh" > "$rule.new"
chmod 440 "$rule.new"
visudo -cf "$rule.new" >/dev/null
mv "$rule.new" "$rule"

rm -f /opt/rone-test/deploy-key.pub
echo "DONE: $user can only run /opt/rone-test/deploy.sh <test-tag>."
