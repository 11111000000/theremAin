#!/usr/bin/env bash
# bin/deploy.sh — собрать theremAin и развернуть в /var/lib/theremain/dist/.
#
# Что делает:
#   1. npm install (если node_modules отсутствует).
#   2. npm run build → dist/ (tsc --noEmit && vite build).
#   3. sudo cp -r dist/* → /var/lib/theremain/dist/ (caddy:caddy).
#
# Почему dist живёт в /var/lib, а не в репозитории: у сервиса caddy
# ProtectHome=yes, /home/* процессу недоступен. Каталог /var/lib/theremain
# создаётся с правами caddy:caddy — читать должен только веб-сервер.
#
# После deploy:
#   • https://theremain.sibres.tech/     — публичный URL (Caddy, *.sibres.tech)
#   • https://theremain.tail347ae6.ts.net/ — tailnet URL (Tailscale mesh)
#
# Rollback:
#   • git revert <commit> && bin/deploy.sh
#
# Идемпотентно: можно запускать сколько угодно раз.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY_DIR="/var/lib/theremain/dist"
SUDO=/usr/bin/sudo

cd "$REPO_DIR"

# 1. Зависимости.
if [ ! -d node_modules ]; then
  echo "==> npm install"
  npm install
fi

# 2. Сборка: tsc --noEmit (типы) + vite build.
echo "==> npm run build"
npm run build

# 3. Выкладка.
echo "==> sudo cp -r $REPO_DIR/dist/. → $DEPLOY_DIR/"
if ! "$SUDO" -n true 2>/dev/null; then
  echo "ERROR: $SUDO -n rejected (нет passwordless sudo)."
  echo "  Fix: добавить NOPASSWD для cp/mkdir/chown в /etc/sudoers.d/theremain-deploy"
  echo "  или запустить скрипт от root."
  exit 1
fi
"$SUDO" -n mkdir -p "$DEPLOY_DIR"
"$SUDO" -n cp -r "$REPO_DIR/dist/." "$DEPLOY_DIR/"

# Старые хэшированные ассеты: Vite даёт файлам имя по хэшу содержимого, и
# после новой сборки старые index-*.js осиротели. Чистим всё, кроме того,
# на что ссылается свежий index.html — иначе цикл удалил бы только что
# задеплоенный бандл.
ACTIVE_JS=$(grep -oE 'index-[A-Za-z0-9_-]+\.js' "$DEPLOY_DIR/index.html" | sort -u || true)
ACTIVE_CSS=$(grep -oE 'index-[A-Za-z0-9_-]+\.css' "$DEPLOY_DIR/index.html" | sort -u || true)
for f in "$DEPLOY_DIR/assets/"index-*.js "$DEPLOY_DIR/assets/"index-*.js.map \
         "$DEPLOY_DIR/assets/"index-*.css "$DEPLOY_DIR/assets/"index-*.css.map; do
  [ -f "$f" ] || continue
  base=$(basename "$f")
  case "$base" in
    *.js|*.js.map)
      echo "$ACTIVE_JS" | grep -qx "$base" && continue ;;
    *.css|*.css.map)
      echo "$ACTIVE_CSS" | grep -qx "$base" && continue ;;
  esac
  "$SUDO" -n rm -f "$f"
done
"$SUDO" -n chown -R caddy:caddy "$DEPLOY_DIR"

echo
echo "✓ Build + deploy complete: $DEPLOY_DIR/"
echo
echo "Проверка:"
echo "  curl -I https://theremain.sibres.tech/"
echo "  curl -H 'Host: theremain.sibres.tech' http://127.0.0.1:443/"
