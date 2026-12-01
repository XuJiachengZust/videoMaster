# Claude Code 每条 Bash 命令执行前 source 这个文件（CLAUDE_ENV_FILE，见 model.ts 的 proxyEnv）。
# 代理只给 claude 连 Anthropic 用；数字员工跑的命令（npm、pip、curl……）一律直连，下载走国内镜像。
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy NO_PROXY no_proxy VC_CLAUDE_PROXY
