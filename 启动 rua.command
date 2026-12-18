#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
node site.js
url="http://127.0.0.1:8741/"
is_rua_running() {
  /usr/bin/curl -q --noproxy '*' --max-time 1 -fs "$url" | /usr/bin/grep -q 'name="application-name" content="rua-public"'
}
if is_rua_running; then
  # A running SSH session always keeps its port, including during login.
  if [[ "$(/usr/bin/curl -q --noproxy '*' --max-time 2 -fs -H 'X-Rua: local-launcher' -d '' "${url}api/release-offline" || true)" != "rua-offline-released" ]]; then
    /usr/bin/open "$url"
    exit 0
  fi
fi
npm run build:web
(
  for attempt in {1..20}; do
    if is_rua_running; then /usr/bin/open "$url"; exit 0; fi
    sleep 0.25
  done
) &
echo "rua 仅使用有线连接。按提示输入 SSH 密码（不回显），仅在本次运行的内存中保留，断线自动重连。"
echo "重连不会恢复单步或重发操作。保持终端开启，用 Control+C 结束本次会话。"
exec node server.js
