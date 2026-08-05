# open-finalshell-bin (AUR)

Prebuilt binary package for Arch Linux. Installs the official GitHub Release `.deb` contents.

## Install (users)

```bash
# yay / paru
yay -S open-finalshell-bin
# or
paru -S open-finalshell-bin
```

After the package is published to AUR.

## Local test

```bash
cd distro/aur/open-finalshell-bin
makepkg -si
```

## Publish / update (maintainer)

Needs an [AUR account](https://aur.archlinux.org) and SSH key registered there.

```bash
# first time
git clone ssh://aur@aur.archlinux.org/open-finalshell-bin.git
cd open-finalshell-bin
cp /path/to/Open-FinalShell/distro/aur/open-finalshell-bin/PKGBUILD .
# generate .SRCINFO
makepkg --printsrcinfo > .SRCINFO
git add PKGBUILD .SRCINFO
git commit -m "open-finalshell-bin 0.1.2-1"
git push

# later releases: bump pkgver + sha256sums in PKGBUILD, then:
makepkg --printsrcinfo > .SRCINFO
git commit -am "open-finalshell-bin X.Y.Z-1"
git push
```

### Bump checklist

1. Tag `vX.Y.Z` and wait for Linux deb on Releases.
2. `sha256sum Open-FinalShell_X.Y.Z_amd64.deb` and LICENSE raw file.
3. Update `pkgver` + `sha256sums` in `PKGBUILD`.
4. `makepkg --printsrcinfo > .SRCINFO`
5. Push to `ssh://aur@aur.archlinux.org/open-finalshell-bin.git`

Helper from repo root:

```bash
./distro/aur/bump-bin.sh 0.1.3
```
