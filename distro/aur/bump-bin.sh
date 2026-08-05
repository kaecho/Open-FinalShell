#!/usr/bin/env bash
# Bump open-finalshell-bin PKGBUILD for a released tag (v omitted).
# Usage: ./distro/aur/bump-bin.sh 0.1.3
set -euo pipefail
ver="${1:?usage: $0 <pkgver e.g. 0.1.3>}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
dir="$root/distro/aur/open-finalshell-bin"
url="https://github.com/emptysuns/Open-FinalShell"
deb_url="$url/releases/download/v${ver}/Open-FinalShell_${ver}_amd64.deb"
lic_url="$url/raw/v${ver}/LICENSE"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo "fetch $deb_url"
curl -fsSL -o "$tmp/app.deb" "$deb_url"
curl -fsSL -o "$tmp/LICENSE" "$lic_url"
deb_sum="$(sha256sum "$tmp/app.deb" | awk '{print $1}')"
lic_sum="$(sha256sum "$tmp/LICENSE" | awk '{print $1}')"

pkgbuild="$dir/PKGBUILD"
sed -i "s/^pkgver=.*/pkgver=${ver}/" "$pkgbuild"
# replace sha256sums block (exactly two lines of hashes)
python3 - <<PY
from pathlib import Path
p = Path(${pkgbuild@Q})
text = p.read_text()
import re
new = f"""sha256sums=(
  '{deb_sum}'
  '{lic_sum}'
)"""
text2, n = re.subn(r"sha256sums=\([\s\S]*?\)", new, text, count=1)
if n != 1:
    raise SystemExit("sha256sums block not found")
p.write_text(text2)
print("updated", p)
print("deb", deb_sum)
print("lic", lic_sum)
PY

(cd "$dir" && makepkg --printsrcinfo > .SRCINFO)
echo "OK: $dir/PKGBUILD and .SRCINFO for ${ver}"
echo "Next: copy to AUR clone and git push"
