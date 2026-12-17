#!/bin/bash
# Usage: sudo bash /opt/flowdesk-site/setup-deploy-flowdesk-user.sh
# Makes deploy-flowdesk: the login GitHub uses to put a new Flowdesk release on the Droplet. Its key can do exactly one thing,
# run /opt/flowdesk-site/deploy-flowdesk.sh <commit>. No shell, no password, nothing of R-one, Flowmerce, RidhiHR360 or any other project.
# The new public key must be in /opt/flowdesk-site/deploy-key.pub first (one line, ending in the label flowdesk-ci).
# Safe to run again: it rewrites the same things each time.
set -euo pipefail

user=deploy-flowdesk
base=/opt/flowdesk-site
pub="$(tr -d '\r' < $base/deploy-key.pub)"
[[ "$pub" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+\ flowdesk-ci$ ]] || { echo "deploy-key.pub doesn't look like the flowdesk-ci key"; exit 1; }
[ -f "$base/deploy-flowdesk.sh" ] || { echo "$base/deploy-flowdesk.sh is missing"; exit 1; }

# 1. The user: no password, so it can only log in with the key below.
id "$user" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$user"
passwd -l "$user" >/dev/null

# 2. The key, locked to one command. "restrict" turns off terminals, forwarding and everything else.
#    The site itself comes in on standard input, which "restrict" leaves alone.
opts='restrict,command="sudo -n /opt/flowdesk-site/deploy-flowdesk.sh \"$SSH_ORIGINAL_COMMAND\""'
install -d -m 700 -o "$user" -g "$user" "/home/$user/.ssh"
printf '%s %s\n' "$opts" "$pub" > "/home/$user/.ssh/authorized_keys"
chown "$user:$user" "/home/$user/.ssh/authorized_keys"
chmod 600 "/home/$user/.ssh/authorized_keys"

# 3. The script is owned by root, so the deploy user can run it but never change it. The releases are root's too;
#    the web server only reads them.
chown root:root "$base/deploy-flowdesk.sh"
chmod 755 "$base/deploy-flowdesk.sh"
install -d -m 755 -o root -g root "$base/releases"

rule=/etc/sudoers.d/flowdesk-deploy
echo "$user ALL=(root) NOPASSWD: $base/deploy-flowdesk.sh" > "$rule.new"
chmod 440 "$rule.new"
visudo -cf "$rule.new" >/dev/null
mv "$rule.new" "$rule"

rm -f "$base/deploy-key.pub"
echo "DONE: $user can only run $base/deploy-flowdesk.sh <commit>."
sshd -T 2>/dev/null | grep -iE '^(allowusers|allowgroups|denyusers) ' || echo "ssh: no user allow-list, deploy-flowdesk can log in"
