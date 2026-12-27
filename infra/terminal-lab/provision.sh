#!/bin/bash
# Only in a brand new, single-workspace Vercel Firecracker VM.
set -euo pipefail
[[ $EUID == 0 && $(cat /proc/1/comm) == sandbox-init && ! -e /opt/qal ]]
umask 022
cd /vercel
install -d -m700 /opt/qal
install -m600 session.json bridge.py launch.sh /opt/qal
install -d /opt/qal-tools
install -m644 engine.ts prospective.ts prospective-data.json tableau.ts tau-family.ts idle-schedule.ts /opt/qal-tools
install -m755 qal-qasm.mjs /opt/qal-tools/
ln -s /opt/qal-tools/qal-qasm.mjs /usr/local/bin/qal-qasm
rm -f session.json
cat >/etc/apt/sources.list.d/ubuntu.sources <<'APT'
Types: deb
URIs: https://archive.ubuntu.com/ubuntu/
Suites: resolute resolute-updates resolute-security
Components: main universe
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
APT
apt-get -o Acquire::Languages=none -o Acquire::Retries=1 -o APT::Update::Error-Mode=any update &
indexes=$!
cd /opt
mkdir -p qal/vendor qal-tools
fetch(){
  curl --retry 1 --max-time 30 -fsS "$1" -o "$2"
  echo "$3  $2" | sha256sum -c -
}
pin=9c3d6b0835d5cca318c71b5ccd962179d6069649
fetch https://codeload.github.com/quantum-osiris/horus/tar.gz/$pin horus.tar.gz 76ba4eb11c34e291107cd380e172b9a5f3d93c33b8c48e68384414b8f00afdf2
fetch https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz typescript.tar.gz 10e108c9cf7d5f2879053dff18515fb405abf2ccef63eaaf017d9c571687a1d3
fetch https://files.pythonhosted.org/packages/6f/28/258ebab549c2bf3e64d2b0217b973467394a9cea8c42f70418ca2c5d0d2e/websockets-16.0-py3-none-any.whl ws.zip 1637db62fad1dc833276dded54215f2c7fa46912301a24bd94d45d46a011ceec
/usr/bin/python3 -I -m zipfile -e ws.zip qal/vendor
tar xzf horus.tar.gz --no-same-owner -C qal-tools --strip-components=2 horus-$pin/src/horus
tar xzf typescript.tar.gz --no-same-owner -C qal-tools
ln -s /opt/qal-tools/package/bin/tsc /usr/local/bin/tsc
cat > /usr/local/bin/horus <<'HORUS'
#!/usr/bin/python3 -I
import sys
sys.path.insert(0, "/opt/qal-tools")
from horus.cli import main
raise SystemExit(main())
HORUS
chmod 755 /usr/local/bin/horus
rm horus.tar.gz typescript.tar.gz ws.zip
horus --version
tsc --version

wait "$indexes"
node --version
npm --version
git --version
python3 -m pip --version
apt-cache show tree >/dev/null
