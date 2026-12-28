#!/bin/bash
# Run exactly once in a dedicated Firecracker guest. Never on a shared node.
set -euo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/sbin:/sbin:/usr/local/bin:/usr/bin:/bin
cd /opt/qal
cg=/sys/fs/cgroup
pool=$cg/qal-terminal
if [[ $# == 0 ]]; then
  [[ $EUID == 0 && $(cat /proc/1/comm) == sandbox-init && ! -e $pool && ! -e /workspace ]]
  [[ -f session.json && ! -L session.json && ! -L /opt/qal && -f bridge.py ]]
  /usr/bin/python3 -ISB bridge.py --check
  chmod 0700 /opt/qal
  # Guest-init lives at the top of this VM's private cgroup hierarchy. Move
  # guest services to a sibling so the domain controllers can be enabled.
  [[ -f $cg/cgroup.controllers && -w $cg/cgroup.subtree_control ]]
  mkdir "$cg/qal-services"
  for pass in 1 2 3; do
    for pid in $(cat "$cg/cgroup.procs"); do
      echo "$pid" >"$cg/qal-services/cgroup.procs" 2>/dev/null || :
    done
  done
  echo '+cpu +memory +pids' >"$cg/cgroup.subtree_control"
  mkdir "$pool"
  echo '90000 100000' >"$pool/cpu.max"
  echo 805306368 >"$pool/memory.max"
  if [[ -e $pool/memory.swap.max ]]; then echo 0 >"$pool/memory.swap.max"; fi
  echo 128 >"$pool/pids.max"
  echo '+cpu +memory +pids' >"$pool/cgroup.subtree_control"
  mkdir "$pool"/{terminal,tool,io}
  [[ -w $pool/terminal/cgroup.kill && -w $pool/tool/cgroup.kill && -w $pool/io/cgroup.kill ]]
  groupadd -g 60420 researcher
  useradd -u 60420 -g 60420 -M -d /tmp/researcher -s /bin/bash researcher
  # User-owned package prefix. No maintainer scripts, root dpkg, sudo, user
  # apt hooks or package options. Other apt subcommands run as the shell UID.
  cat >/usr/local/bin/apt <<'APT'
#!/bin/bash
set -euo pipefail
if [[ ${1-} != install ]]; then exec /usr/bin/apt "$@"; fi
shift
names=()
for pkg; do
  [[ $pkg == -y || $pkg == --yes ]] && continue
  [[ $pkg =~ ^[a-z0-9][a-z0-9.+-]*$ ]] || { echo "Use apt install PACKAGE ..." >&2; exit 2; }
  names+=("$pkg")
done
(( ${#names[@]} >= 1 && ${#names[@]} <= 12 )) || exit 2
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
export LC_ALL=C
/usr/bin/apt-get -s --no-install-recommends install "${names[@]}" > plan
mapfile -t dependencies < <(awk '/^Inst /{print $2}' plan)
if (( ${#dependencies[@]} == 0 )); then echo 'Already installed.'; exit; fi
/usr/bin/apt-get download "${dependencies[@]}"
mkdir -p /workspace/.packages
for pkg in ./*.deb; do /usr/bin/dpkg-deb --extract "$pkg" /workspace/.packages; done
echo 'Extracted packages into /workspace/.packages. System services and maintainer scripts are disabled.'
APT
  chmod 0755 /usr/local/bin/apt
  mkdir /workspace
  exec unshare --mount --propagation private --pid --fork --mount-proc --kill-child /bin/bash /opt/qal/launch.sh --guest
fi

[[ ${1-} == --guest && $EUID == 0 && $$ == 1 && -f $pool/pids.max ]]
# No inherited host filesystems or runtime credentials are provided to the
# unprivileged account. The application also installs a VM egress policy.
mount -t tmpfs -o size=256M,nr_inodes=32768,nodev,nosuid,mode=0700,uid=60420,gid=60420 tmpfs /workspace
mount -t tmpfs -o size=64M,nr_inodes=8192,nodev,nosuid,mode=1777 tmpfs /tmp
# HORUS refuses to index a user's home. Keep settings, sessions and package
# caches separate from the /workspace project shared by the PTY and tools.
install -d -m0700 -o 60420 -g 60420 /tmp/researcher
mount -t tmpfs -o size=32M,nr_inodes=4096,nodev,nosuid,mode=1777 tmpfs /dev/shm
for path in /home /vercel /root; do
  if [[ -d $path ]]; then mount -t tmpfs -o size=1M,nodev,nosuid,noexec,mode=000 tmpfs "$path"; fi
done
mount -o remount,bind,ro /
exec env -i PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 /usr/bin/python3 -ISB /opt/qal/bridge.py
