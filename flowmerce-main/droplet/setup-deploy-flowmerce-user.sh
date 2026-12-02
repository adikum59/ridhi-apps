#!/bin/bash
# Usage: sudo bash /opt/flowmerce/setup-deploy-flowmerce-user.sh
# Makes deploy-flowmerce: the login GitHub uses to put a new Flowmerce image on the Droplet. Its key can do exactly one thing,
# run /opt/flowmerce/deploy-flowmerce.sh <image-tag>. No shell, no password, nothing of R-one, RidhiHR360 or any other project.
# The new public key must be in /opt/flowmerce/deploy-key.pub first (one line, ending in the label flowmerce-ci).
# Safe to run again: it rewrites the same things each time.
set -euo pipefail

user=deploy-flowmerce
base=/opt/flowmerce
pub="$(cat $base/deploy-key.pub)"
[[ "$pub" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+\ flowmerce-ci$ ]] || { echo "deploy-key.pub doesn't look like the flowmerce-ci key"; exit 1; }
[ -f "$base/deploy-flowmerce.sh" ] || { echo "$base/deploy-flowmerce.sh is missing"; exit 1; }

# 1. The user: no password, so it can only log in with the key below.
id "$user" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$user"
passwd -l "$user" >/dev/null

# 2. The key, locked to one command. "restrict" turns off terminals, forwarding and everything else.
opts='restrict,command="sudo -n /opt/flowmerce/deploy-flowmerce.sh \"$SSH_ORIGINAL_COMMAND\""'
install -d -m 700 -o "$user" -g "$user" "/home/$user/.ssh"
printf '%s %s\n' "$opts" "$pub" > "/home/$user/.ssh/authorized_keys"
chown "$user:$user" "/home/$user/.ssh/authorized_keys"
chmod 600 "/home/$user/.ssh/authorized_keys"

# 3. Permission to run Flowmerce's deploy script as root, and nothing else. The script is owned by root, so the deploy user
#    can run it but never change it.
chown root:root "$base/deploy-flowmerce.sh"
chmod 755 "$base/deploy-flowmerce.sh"
rule=/etc/sudoers.d/flowmerce-deploy
echo "$user ALL=(root) NOPASSWD: $base/deploy-flowmerce.sh" > "$rule.new"
chmod 440 "$rule.new"
visudo -cf "$rule.new" >/dev/null
mv "$rule.new" "$rule"

rm -f "$base/deploy-key.pub"
echo "DONE: $user can only run $base/deploy-flowmerce.sh <image-tag>."
sshd -T 2>/dev/null | grep -iE '^(allowusers|allowgroups|denyusers) ' || echo "ssh: no user allow-list, deploy-flowmerce can log in"
